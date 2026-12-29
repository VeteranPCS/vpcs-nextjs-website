import 'server-only';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { defaultAdmin, territories } from '../../config/routing/customer-admins.json';

const id = z.string().trim().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/);
// Reject controls before trimming, including line breaks at either end.
const singleLine = z.string().regex(/^[^\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]*$/u).trim();
const label = singleLine.regex(/[\p{L}\p{N}]/u);
export const agentNamePart = label.max(120);
export const agentEmail = singleLine.max(200).pipe(z.email()).transform(value => value.toLowerCase());
export const agentPhone = singleLine.optional()
    .transform(value => value ? value.replace(/[\s().-]/g, '') : undefined)
    .pipe(z.string().regex(/^\+?[1-9]\d{9,14}$/).optional());
const state = z.string().regex(/^ *[A-Za-z]{2} *$/).trim().toUpperCase();
const scope = { requestId: id, state: state.nullable() };
const partner = { agentId: id, revision: id };
const areaFields = { areaId: id, city: label.max(120) };
const contextSchema = z.strictObject({
    ...scope,
    verified: z.literal(true),
    service: z.literal('agent'),
    original: z.strictObject({
        ...scope,
        ...partner,
        verified: z.literal(true),
        area: z.strictObject(areaFields).nullable(),
    }),
    assignment: z.strictObject({
        ...scope,
        ...partner,
        status: z.enum(['eligible', 'ineligible', 'placeholder']),
    }),
    area: z.strictObject({
        ...scope,
        verified: z.literal(true),
        ...areaFields,
        state,
    }).nullable(),
});

const valuesSchema = z.strictObject({
    name: label.max(241), // Two independently validated name parts and their separating space.
    email: agentEmail,
    phone: agentPhone,
}).transform(({ name, email, phone }) => phone ? { name, email, phone } : { name, email });

const requestSchema = z.strictObject({ context: contextSchema, values: valuesSchema });
const evidenceSchema = z.discriminatedUnion('outcome', [
    z.strictObject({ outcome: z.literal('new') }),
    z.strictObject({
        outcome: z.enum(['committed', 'no-write', 'unknown', 'timeout']),
        request: requestSchema,
        attempt: z.union([z.literal(1), z.literal(2)]),
    }),
]);

export type AgentIntakeContext = z.input<typeof contextSchema>;
export type AgentIntakeValues = z.input<typeof valuesSchema>;
export type AgentIntakeEvidence = z.input<typeof evidenceSchema>;

// Null is reserved for a verified absence of destination. Unmapped states fail closed.
export function resolveIntakeOwner(state: string | null) {
    const regions = state === null ? [defaultAdmin] : Object.entries(territories)
        .flatMap(([region, codes]) => codes.filter(code => code === state).map(() => region));
    const [region] = regions;
    if (!region || regions.length !== 1) return null;
    return { role: 'regional-intake', region } as const;
}

/** Caller supplies verified server context and the latest evidence for this request.
 * Bind original independently at selection time, before resolving the current assignment.
 * Only values may originate from the form. Nothing here persists or dispatches a plan.
 */
export function planAgentIntake(
    context: AgentIntakeContext,
    values: AgentIntakeValues,
    evidence: AgentIntakeEvidence,
) {
    const parsed = requestSchema.safeParse({ context, values });
    const prior = evidenceSchema.safeParse(evidence);
    if (!parsed.success || !prior.success) return { kind: 'invalid' } as const;

    const request = parsed.data;
    const { requestId, state, area, assignment, original } = request.context;
    if ([original, assignment, area].some(item =>
        item && (item.requestId !== requestId || item.state !== state)
    )) return { kind: 'invalid' } as const;

    if (original.agentId !== assignment.agentId || original.revision !== assignment.revision ||
        original.area?.areaId !== area?.areaId || original.area?.city !== area?.city) {
        return { kind: 'conflict' } as const;
    }
    const owner = resolveIntakeOwner(state);
    if (!owner) return { kind: 'invalid' } as const;

    const previous = prior.data;
    if (previous.outcome !== 'new') {
        // Never normalize older retained evidence into a match for a new submission.
        if (evidence.outcome === 'new' || !isDeepStrictEqual(evidence.request, request)) {
            return { kind: 'conflict' } as const;
        }
        if (previous.outcome === 'committed') return { kind: 'duplicate' } as const;
        if (previous.outcome !== 'no-write' || previous.attempt !== 1) {
            return { kind: 'reconcile' } as const;
        }
    }

    if (state === null) {
        return { kind: 'triage', owner } as const;
    }
    const eligible = assignment.status === 'eligible';
    const location = area ? `${area.city}, ${state}` : state;
    return {
        kind: 'plan',
        request,
        attempt: previous.outcome === 'new' ? 1 : 2,
        referral: {
            title: `${request.values.name} - ${location}`,
            owner,
            route: eligible ? 'selected-agent' : 'intake',
            customer: { role: 'customer', email: request.values.email },
            agent: eligible ? { role: 'assigned-agent', id: assignment.agentId } : null,
            area: area ? { role: 'transaction-area', id: area.areaId } : null,
        },
    } as const;
}
