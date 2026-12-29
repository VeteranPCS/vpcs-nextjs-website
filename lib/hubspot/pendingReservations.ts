import 'server-only';
import { z } from 'zod';
import { createHubSpotSubmissionReader, type HubSpotSubmissionSource } from './hubspotSubmissionReader';
import { exactObservation } from './intakeReadback';
import { createReservedSubmissionReader } from './reservedSubmissionAdapter';
import { recoverAgentSubmission } from './submissionHandoff';

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/);
const instant = z.number().int().positive();
const scope = z.strictObject({
    target: z.strictObject({ environment: z.literal('dev-test'), account: id, form: id, revision: id }),
    version: id, fromMs: instant, throughMs: instant, maxPages: z.number().int().min(1).max(20),
}).refine(value => value.fromMs <= value.throughMs);
const pending = z.strictObject({ requestId: id, reservedAtMs: instant });
const marker = pending.extend({
    scope, coverage: z.literal('complete'), status: z.literal('pending'), records: z.tuple([z.string()]),
});
const cursor = z.string().regex(/^[A-Za-z0-9_+=.~-]{1,512}$/).nullable();
const page = z.strictObject({
    scope, coverage: z.literal('complete'), after: cursor, next: cursor, rows: z.array(pending).max(100),
});

type Scope = z.infer<typeof scope>;
type Recovery = Parameters<typeof recoverAgentSubmission>;

type ReservedReader = Parameters<typeof createReservedSubmissionReader>;
type SyntheticRecovery = Readonly<{
    mode: 'synthetic';
    version: string;
    field: string;
    retained: ReservedReader[1];
    coverage: ReservedReader[2]['coverage'];
}>;

// The store pins a complete, immutable pending snapshot at version and independently
// rechecks pending status and reservation time before releasing the original marker.
export interface PendingReservations {
    readPage(window: Scope, after: string | null): Promise<unknown>;
    readPending(window: Scope, requestId: string): Promise<unknown>;
    // One strongly consistent current read against the pinned version. Return
    // { scope, coverage: 'complete', rows } in request order, never a cached page.
    readCurrentPending(window: Scope, requestIds: readonly string[]): Promise<unknown>;
}

/** One bounded pass. Finish discovery before entering existing claim custody.
 * No checkpoint, resubmission, scheduling, or acknowledgment of completion. */
export async function recoverPendingAgents(
    trusted: Scope, store: PendingReservations, source: Recovery[2], resolve: Recovery[3],
    config: Recovery[4], transport: Recovery[5], timeoutMs: number, native: HubSpotSubmissionSource,
    synthetic?: SyntheticRecovery,
) {
    const rows = new Map<string, number>();
    let window: Scope;
    let pinned: SyntheticRecovery | undefined;
    const optionIntact = () => exactObservation(synthetic, pinned);
    try {
        if (typeof store.readCurrentPending !== 'function' || !exactObservation(trusted, trusted)) return 'hold';
        window = scope.parse(trusted);
        if (synthetic !== undefined) {
            if (!synthetic || !exactObservation(synthetic, synthetic)) return 'hold';
            pinned = structuredClone(synthetic);
            const { field, retained, coverage } = pinned;
            if (!retained || !coverage || !exactObservation(synthetic, {
                mode: 'synthetic', version: window.version, field, retained, coverage,
            })) return 'hold';
        }
        const cursors = new Set<string>();
        let after: string | null = null;
        for (let i = 0; i < window.maxPages; i++) {
            const raw = await store.readPage(structuredClone(window), after);
            if (!optionIntact() || !exactObservation(raw, raw)) return 'hold';
            const found: z.infer<typeof page> = page.parse(raw);
            if (!exactObservation(raw, found) || !exactObservation(trusted, window) ||
                !exactObservation(found.scope, window) || found.after !== after) return 'hold';
            for (const { requestId, reservedAtMs } of found.rows) {
                if (rows.has(requestId) || reservedAtMs < window.fromMs || reservedAtMs > window.throughMs) return 'hold';
                rows.set(requestId, reservedAtMs);
            }
            after = found.next;
            if (after === null) break;
            if (cursors.has(after)) return 'hold';
            cursors.add(after);
        }
        if (after !== null) return 'hold';
    } catch {
        return 'hold';
    }

    const { target, throughMs, maxPages } = window;
    const outcomes: Awaited<ReturnType<typeof recoverAgentSubmission>>[] = [];
    const proposals = new Map<number, { expected: z.infer<typeof marker>; unchanged: () => boolean }>();
    let scopeIntact = true;
    // A later row can invalidate an earlier provisional result, even when the
    // later read fails. Discard invalid proposals permanently for this pass.
    const recheck = () => {
        scopeIntact &&= exactObservation(trusted, window) && optionIntact();
        for (const [index, { unchanged }] of proposals) {
            if (!scopeIntact || !unchanged()) {
                outcomes[index] = 'hold';
                proposals.delete(index);
            }
        }
        return scopeIntact;
    };
    for (const [requestId, reservedAtMs] of rows) {
        // A synthetic pass is scoped to one independent reservation. Never
        // reinterpret missing evidence or a sibling row as ordinary intake.
        if (pinned && pinned.retained.requestId !== requestId) {
            outcomes.push('hold');
            continue;
        }
        // Keep the store's live evidence distinct from the parsed marker. A mismatch
        // stays observed even if a later read restores the original values.
        let proof: unknown;
        let expected: z.infer<typeof marker> | undefined;
        let intact = true;
        const unchanged = () => !!expected && exactObservation(proof, expected);
        const valid = () => {
            const inScope = recheck();
            intact &&= inScope && unchanged();
            return intact;
        };
        async function guarded<T>(operation: () => Promise<T>, reconcile = false): Promise<T> {
            if (!valid() && !reconcile) throw new Error('Pending evidence changed');
            try {
                return await operation();
            } finally {
                valid();
            }
        }
        const readMarker = async () => {
            if (!recheck()) throw new Error();
            try {
                proof = await store.readPending(structuredClone(window), requestId);
            } finally {
                recheck();
            }
            if (!exactObservation(proof, proof)) throw new Error();
            expected = marker.parse(proof);
            if (!valid() || !exactObservation(expected.scope, window) || expected.requestId !== requestId ||
                expected.reservedAtMs !== reservedAtMs) throw new Error();
            const { reviewed } = JSON.parse(expected.records[0]);
            const { originalSelection } = JSON.parse(reviewed);
            if (!exactObservation(JSON.parse(originalSelection).identity, target)) throw new Error();
            return { coverage: expected.coverage, records: expected.records };
        };
        const readerScope = { target, requestId, fromMs: reservedAtMs, throughMs, maxPages };
        const guardedSource: HubSpotSubmissionSource = {
            get isolated() { return native.isolated; },
            get boundTarget() { return native.boundTarget; },
            readAdmission: key => guarded(() => native.readAdmission(key)),
            readPage: after => guarded(() => native.readPage(after)),
        };
        const reader = pinned
            ? createReservedSubmissionReader({ ...readerScope, field: pinned.field }, pinned.retained, {
                get isolated() { return guardedSource.isolated; },
                get boundTarget() { return guardedSource.boundTarget; },
                readAdmission: guardedSource.readAdmission, readPage: guardedSource.readPage,
                coverage: pinned.coverage,
            })
            : createHubSpotSubmissionReader(readerScope, guardedSource);
        const boundTransport: Recovery[5] = {
            inspect: () => guarded(() => transport.inspect()),
            custody: {
                createOnce: (key, value) => guarded(() => transport.custody.createOnce(key, value)),
                // An insert may already have spent custody. Allow read-only reconciliation.
                readMarker: key => guarded(() => transport.custody.readMarker(key), true),
            },
            create: (key, value) => guarded(() => transport.create(key, value)),
            read: key => guarded(() => transport.read(key), true),
        };
        const outcome = await recoverAgentSubmission({ readMarker }, requestId, {
            lookup: key => guarded(() => source.lookup(key)),
        }, resolve, config, boundTransport, timeoutMs, reader);
        if (valid() && expected && outcome !== 'hold') {
            proposals.set(outcomes.length, { expected, unchanged });
            outcomes.push(outcome);
        } else {
            outcomes.push('hold');
        }
    }
    recheck();
    if (proposals.size) {
        // Detached markers cannot reveal changes made by another worker. Recheck
        // the exact group once (bounded by discovery), without granting a commit.
        const expected = Array.from(proposals.values(), item => item.expected);
        try {
            const current = await store.readCurrentPending(structuredClone(window), expected.map(row => row.requestId));
            if (recheck() && exactObservation(current, { scope: window, coverage: 'complete', rows: expected })) {
                return outcomes;
            }
        } catch {
            // An unavailable group read cannot release or reset spent custody.
        }
        return outcomes.fill('hold');
    }
    return outcomes;
}
