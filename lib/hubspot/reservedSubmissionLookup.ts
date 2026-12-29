import 'server-only';
import { z } from 'zod';
import type { HubSpotSubmissionSource } from './hubspotSubmissionReader';
import { exactObservation } from './intakeReadback';

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/);
const target = z.strictObject({ environment: z.literal('dev-test'), account: id, form: id, revision: id });
const instant = z.number().int().positive();
const windowSchema = z.strictObject({ target, fromMs: instant, throughMs: instant });
const binding = windowSchema.extend({
    requestId: id, field: z.string().regex(/^synthetic_[a-z][a-z0-9_]{0,63}$/),
    maxPages: z.number().int().min(1).max(20),
});
const reservation = z.strictObject({
    source: z.literal('independent-server'), status: z.literal('reserved'),
    target, requestId: id, field: binding.shape.field, reservedAtMs: instant, expiresAtMs: instant,
    reference: z.string().regex(/^[a-f0-9]{32}$/),
});
const page = z.strictObject({
    target, after: z.string().nullable(),
    body: z.strictObject({
        results: z.array(z.strictObject({
            conversionId: id, submittedAt: instant, pageUrl: z.string(),
            values: z.array(z.strictObject({ name: z.string().min(1), value: z.string() })),
        })).max(50),
        paging: z.strictObject({ next: z.strictObject({
            after: z.string().regex(/^[A-Za-z0-9_+=.~-]{1,512}$/), link: z.string().optional(),
        }) }).optional(),
    }),
});

type Pages = Pick<HubSpotSubmissionSource, 'isolated' | 'boundTarget' | 'readPage'> & {
    // Independent completeness attestation for the pinned closed interval.
    readonly coverage: z.infer<typeof windowSchema> & { coverage: 'complete' };
};

function parse<S extends z.ZodType>(schema: S, raw: unknown): z.output<S> {
    if (!exactObservation(raw, raw)) throw new Error();
    const parsed = schema.parse(raw);
    if (!exactObservation(raw, parsed)) throw new Error();
    return parsed;
}

/** Offline only. The reservation authority owns issuance and single-use uniqueness.
 * The candidate is an input to independent corroboration, never admission evidence.
 */
export async function lookupReservedSubmission(
    trusted: z.input<typeof binding>, retained: z.input<typeof reservation>, source: Pages,
) {
    try {
        const scope = parse(binding, trusted);
        const saved = parse(reservation, retained);
        const { target, requestId, field, fromMs, throughMs } = scope;
        if (!exactObservation(saved.target, target) || saved.requestId !== requestId || saved.field !== field ||
            saved.reference === requestId || saved.reservedAtMs !== fromMs ||
            throughMs < fromMs || throughMs > saved.expiresAtMs) return 'hold';

        const coverage = { target, fromMs, throughMs, coverage: 'complete' };
        const pages: [unknown, z.infer<typeof page>][] = [];
        const current = () => source.isolated === true && exactObservation(source.boundTarget, target) &&
            exactObservation(source.coverage, coverage) && exactObservation(trusted, scope) &&
            exactObservation(retained, saved) && pages.every(([raw, snapshot]) => exactObservation(raw, snapshot));
        const cursors = new Set<string>();
        const conversions = new Set<string>();
        const references = new Set<string>();
        let after: string | null = null;
        let candidate: string | undefined;
        for (let i = 0; i < scope.maxPages; i++) {
            if (!current()) return 'hold';
            const raw = await source.readPage(after);
            const result = parse(page, raw);
            if (!current() || result.after !== after || !exactObservation(result.target, target)) return 'hold';
            pages.push([raw, result]);
            for (const row of result.body.results) {
                const { conversionId, submittedAt, values } = row;
                if (conversions.has(conversionId) || submittedAt < fromMs || submittedAt > throughMs ||
                    conversionId === saved.reference || conversionId === requestId) return 'hold';
                conversions.add(conversionId);
                const fields = values.filter(entry => entry.name === field);
                if (fields.length > 1) return 'hold';
                const ref = fields[0]?.value;
                if (ref === undefined) continue;
                if (!reservation.shape.reference.safeParse(ref).success || references.has(ref)) return 'hold';
                references.add(ref);
                if (ref === saved.reference) candidate = conversionId;
            }
            const next: string | undefined = result.body.paging?.next.after;
            if (!next) return candidate && current() ? Object.freeze({ requestId, conversionId: candidate }) : 'hold';
            if (cursors.has(next)) return 'hold';
            cursors.add(next);
            after = next;
        }
    } catch {
        // Neither provider exceptions nor native values leave this boundary.
    }
    return 'hold';
}
