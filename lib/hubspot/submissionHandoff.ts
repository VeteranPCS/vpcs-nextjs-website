import 'server-only';
import { z } from 'zod';
import { attestConfirmedAgentCard, bindConfirmedSelection, matchesDirectory } from './bindConfirmedSelection';
import { mapAgentCallback } from './customerCallback';
import type { AttemptCustody } from './durableClaim';
import { exactObservation } from './intakeReadback';
import { planSelectedAgentForm } from './selectedAgentForm';

type Card = Parameters<typeof attestConfirmedAgentCard>;
type Claim = Parameters<typeof bindConfirmedSelection>;
type Reservation = Readonly<{
    requestId: string;
    attempt: string;
    reviewed: string;
    retainedBinding: string;
}>;

// Separate namespace from downstream claim custody. Atomically enforce both unique
// request and unique attempt, with immutable, strongly consistent readback by request.
// Private evidence contains answers. Never expose the record to the browser or logs.
export interface SubmissionReservations extends Pick<AttemptCustody, 'readMarker'> {
    createOnce(requestId: string, attempt: string, record: string): Promise<string | null>;
}

const attemptId = z.uuidv4().lowercase();

/** Only already-admitted inputs. The server supplies the retained attempt, review,
 * form and current evidence. A positive result is a one-time local decision only. */
export async function reserveAgentSubmission(
    store: SubmissionReservations, callback: readonly (readonly [string, unknown])[],
    retainedAttempt: string, ...card: Card
): Promise<'reserved' | 'hold'> {
    try {
        const [, , confirmed, reviewed, form, current] = card;
        const context = { confirmed, form, current };
        if (!exactObservation(context, context)) return 'hold';
        const snapshot = structuredClone(context);
        const readCallback = () => {
            if (!exactObservation(callback, callback) || !Array.isArray(callback) ||
                Reflect.ownKeys(callback).length !== callback.length + 1 ||
                !Array.from(callback).every(pair => Array.isArray(pair) && pair.length === 2 &&
                    Reflect.ownKeys(pair).length === 3 && typeof pair[0] === 'string')) return null;
            return mapAgentCallback(callback, retainedAttempt);
        };
        const mapped = readCallback();
        if (!mapped || !attestConfirmedAgentCard(...card)) return 'hold';
        const selection = JSON.parse(JSON.parse(reviewed).originalSelection);
        const plan = planSelectedAgentForm(mapped.business, selection, form, current, { outcome: 'new' });
        if (plan.kind !== 'plan' || plan.referral.route !== 'selected-agent') return 'hold';
        const { requestId } = plan.binding;
        const record = JSON.stringify({
            requestId, attempt: retainedAttempt, reviewed, retainedBinding: JSON.stringify(plan.binding),
        } satisfies Reservation);
        const valid = () => {
            try {
                const fresh = readCallback();
                return !!fresh && exactObservation(fresh.business, mapped.business) &&
                    exactObservation(context, snapshot) && !!attestConfirmedAgentCard(...card);
            } catch {
                return false;
            }
        };
        if (await store.createOnce(requestId, retainedAttempt, record) !== record) return 'hold';
        // Always reconcile a spent reservation. Restoration cannot erase an observed mismatch.
        const intact = valid();
        const read = await store.readMarker(requestId);
        return intact && valid() && exactObservation(read, { coverage: 'complete', records: [record] })
            ? 'reserved' : 'hold';
    } catch {
        return 'hold';
    }
}

// Independently correlate a pending attempt to exactly one accepted conversion.
// No lookup by email, field similarity, analytics, or browser callback.
export interface SubmissionRecovery {
    lookup(requestId: string): Promise<{
        coverage: 'complete';
        matches: readonly {
            attempt: string; reviewed: string; pin: Claim[7]; customer: Claim[8]; current: Claim[11];
        }[];
    }>;
}

/** A server can resume by request ID alone. Never grant another submission. */
export async function recoverAgentSubmission(
    store: Pick<SubmissionReservations, 'readMarker'>, requestId: string, source: SubmissionRecovery,
    resolve: Claim[2], config: Claim[3], transport: Claim[4], timeoutMs: number, reader: Claim[6],
) {
    try {
        if (typeof requestId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(requestId)) return 'hold';
        const result = await store.readMarker(requestId);
        if (!exactObservation(result, result)) return 'hold';
        const record = result.records[0];
        if (typeof record !== 'string' || !exactObservation(result, { coverage: 'complete', records: [record] })) return 'hold';
        const saved: Reservation = JSON.parse(record);
        const { attempt, reviewed, retainedBinding } = saved;
        if (!attemptId.safeParse(attempt).success ||
            record !== JSON.stringify({ requestId, attempt, reviewed, retainedBinding })) return 'hold';
        const { choice, originalSelection } = JSON.parse(reviewed);
        const selection = JSON.parse(originalSelection);
        const binding = JSON.parse(retainedBinding);
        if (JSON.stringify(binding) !== retainedBinding || selection.identity.environment !== 'dev-test' || selection.state !== 'CO' ||
            !selection.regionalOwner || !selection.transaction || binding.requestId !== requestId) return 'hold';
        const evidence = await source.lookup(requestId);
        if (!exactObservation(evidence, evidence)) return 'hold';
        const expected = structuredClone(evidence);
        const match = expected.matches[0];
        if (!match) return 'hold';
        const { pin, customer, current } = match;
        if (!exactObservation(evidence, { coverage: 'complete', matches: [{ attempt, reviewed, pin, customer, current }] }) ||
            pin.requestId !== requestId || pin.originalSelection !== originalSelection ||
            typeof pin.retainedBinding !== 'string' || !exactObservation(JSON.parse(pin.retainedBinding), binding)) return 'hold';
        // Never use live lookup references as the baseline. Once invalid, even a
        // restored response cannot authorize an insert or release a proposal.
        const projection = Object.freeze(choice);
        let intact = true;
        const valid = () => {
            try {
                intact &&= matchesDirectory(resolve, projection, selection) &&
                    exactObservation(result, { coverage: 'complete', records: [record] }) &&
                    exactObservation(evidence, expected);
            } catch {
                intact = false;
            }
            return intact;
        };
        async function guarded<T>(operation: () => Promise<T>, reconcile = false): Promise<T> {
            if (!valid() && !reconcile) throw new Error('Recovery evidence changed');
            try {
                return await operation();
            } finally {
                valid();
            }
        }
        const boundReader: Claim[6] = {
            readOriginal: (...args) => guarded(() => reader.readOriginal(...args)),
        };
        const boundTransport: Claim[4] = {
            inspect: () => guarded(() => transport.inspect()),
            custody: {
                readMarker: key => guarded(() => transport.custody.readMarker(key)),
                createOnce: (key, value) => guarded(() => transport.custody.createOnce(key, value)),
            },
            create: (key, value) => guarded(() => transport.create(key, value)),
            // Preserve the existing read-only reconciliation after a possibly spent insert.
            read: key => guarded(() => transport.read(key), true),
        };
        const outcome = await bindConfirmedSelection(choice, reviewed, resolve, config, boundTransport, timeoutMs, boundReader,
            pin, customer, Object.entries(binding.fields), {
                verified: true, requestId, service: 'agent', bucket: 'chose_an_agent', state: selection.state,
                observed: pin.target, optIn: binding.optIn ?? undefined,
            }, current, { outcome: 'new' });
        return valid() ? outcome : 'hold';
    } catch {
        return 'hold';
    }
}
