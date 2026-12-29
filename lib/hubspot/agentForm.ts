import 'server-only';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { location, notes, sources } from './websiteAgentFields';
import {
    agentEmail, agentNamePart, agentPhone, planAgentIntake, resolveIntakeOwner,
    type AgentIntakeContext, type AgentIntakeEvidence,
} from './intake';

const bucket = z.enum(['chose_an_agent', 'asked_to_be_matched', 'moving_destination_unknown']);
const identifier = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const identity = z.strictObject({ environment: identifier, account: identifier, form: identifier, revision: identifier });
// Server-retained regional assignment. The owner ID and the user ID are distinct.
export const regionalOwner = z.strictObject({
    environment: z.literal('dev-test'), account: identifier, requestId: identifier,
    purpose: z.literal('colorado-stand-in'), region: z.literal('BETH'), state: z.literal('CO'),
    ownerId: z.string().regex(/^[1-9]\d{0,19}$/),
});
// Only the independently retained offline directory selection may opt into additional answers.
export const websiteProfile = z.strictObject({
    kind: z.literal('offline-selected-website'), verified: z.literal(true),
    target: identity.extend({ environment: z.literal('offline') }),
});
const envelopeSchema = z.strictObject({
    verified: z.literal(true),
    requestId: identifier,
    // The planner validates the complete original selection alongside current context.
    original: z.custom<AgentIntakeContext['original']>(value =>
        typeof value === 'object' && value !== null && !Array.isArray(value)).nullable(),
    expected: identity,
    observed: identity,
    regionalOwner: regionalOwner.optional(),
    service: z.literal('agent'),
    bucket,
    state: z.string().regex(/^[A-Z]{2}$/).nullable(),
    optIn: z.boolean().optional(),
}).refine(({ expected, observed }) => isDeepStrictEqual(expected, observed));

// An explicit, server-retained matching request is separate from directory selection.
const matchingProfile = websiteProfile.extend({ kind: z.literal('offline-matching-website') });
const matchingEnvelope = envelopeSchema.safeExtend({
    bucket: z.literal('asked_to_be_matched'), original: z.null(), current: z.null(),
    state: z.string().regex(/^[A-Z]{2}$/), websiteProfile: matchingProfile,
}).refine(({ expected, websiteProfile }) => isDeepStrictEqual(expected, websiteProfile.target));
export type WebsiteMatchingEnvelope = z.input<typeof matchingEnvelope>;

// Validate each required component before joining the name, including manual requests.
const fieldsSchema = z.strictObject({
    firstname: agentNamePart,
    lastname: agentNamePart,
    email: agentEmail,
    mobilephone: agentPhone,
    vpcs_destination_base: location.optional(),
    vpcs_destination_state: z.string().regex(/^[a-z]{2}$/).optional(),
    vpcs_customer_intake_bucket: bucket,
});

const websiteFields = fieldsSchema.extend({
    vpcs_current_base: location.min(1).optional(),
    vpcs_how_heard: z.enum([...sources.values()]).optional(),
    vpcs_how_heard_details: notes.min(1).optional(),
    vpcs_additional_comments: notes.min(1).optional(),
});

export type AgentFormEnvelope = z.input<typeof envelopeSchema>;
export type AgentFormCurrent = Omit<AgentIntakeContext, 'original'>;
type Binding = {
    identity: z.output<typeof identity>;
    regionalOwner?: z.output<typeof regionalOwner>;
    requestId: string;
    fields: z.output<typeof websiteFields>;
    websiteProfile?: z.output<typeof websiteProfile> | z.output<typeof matchingProfile>;
    optIn: boolean | null;
};
export type AgentFormEvidence =
    | { outcome: 'new' }
    | (Exclude<AgentIntakeEvidence, { outcome: 'new' }> & { binding: Binding })
    | { outcome: 'manual'; binding: Binding };

const entriesSchema = z.array(z.tuple([z.string(), z.string()])).max(Object.keys(websiteFields.shape).length);

/** Pass the original ordered entries, never an object that may have collapsed duplicates. */
export function planAgentForm(
    entries: unknown,
    envelope: AgentFormEnvelope | WebsiteMatchingEnvelope,
    current: AgentFormCurrent | null,
    evidence: AgentFormEvidence,
    profile?: Binding['websiteProfile'],
    profileStatus: 'eligible' | 'ineligible' = 'eligible',
) {
    const invalid = { kind: 'invalid' } as const;
    const trustedProfile = websiteProfile.optional().safeParse(profile);
    if (!trustedProfile.success) return invalid;
    const matching = envelope && typeof envelope === 'object' && 'websiteProfile' in envelope
        ? matchingEnvelope.safeParse(envelope) : null;
    if (matching && (!matching.success || trustedProfile.data || current !== null)) return invalid;
    const trusted = matching ?? envelopeSchema.safeParse(envelope);
    if (!trusted.success) return invalid;
    const extended = matching?.data.websiteProfile ?? trustedProfile.data;
    const schema = extended ? websiteFields : fieldsSchema;
    const pairs = entriesSchema.safeParse(entries);
    if (!pairs.success) return invalid;
    const keys = new Set(pairs.data.map(([key]) => key));
    if (keys.size !== pairs.data.length ||
        [...keys].some(key => !Object.prototype.hasOwnProperty.call(schema.shape, key))) return invalid;
    const parsed = schema.safeParse(Object.fromEntries(pairs.data));
    if (!parsed.success) return invalid;

    // Free text belongs only to the request binding. Keep blank submissions compatible with omitted fields.
    const form = parsed.data;
    if (!form.vpcs_destination_base) delete form.vpcs_destination_base;
    const { bucket, state, optIn = null, requestId, original, expected } = trusted.data;
    if (trustedProfile.data && (bucket !== 'chose_an_agent' || current?.assignment?.status !== profileStatus ||
        !isDeepStrictEqual(trustedProfile.data.target, expected))) return invalid;
    const pin = trusted.data.regionalOwner;
    const submitted = form.vpcs_destination_state?.toUpperCase() ?? null;
    if (form.vpcs_customer_intake_bucket !== bucket || submitted !== state ||
        (bucket === 'moving_destination_unknown') !== (state === null)) return invalid;

    // Freeze only the normalized copy. Original entries and independently retained evidence stay untouched.
    const binding = Object.freeze({
        identity: Object.freeze(expected), requestId, optIn,
        ...(pin && { regionalOwner: Object.freeze(pin) }),
        fields: Object.freeze({ ...form, mobilephone: form.mobilephone ?? '' }),
        ...(extended && { websiteProfile: Object.freeze({ ...extended, target: Object.freeze(extended.target) }) }),
    });
    if (!evidence || typeof evidence !== 'object') return invalid;
    if (evidence.outcome === 'new') {
        if (!isDeepStrictEqual(evidence, { outcome: 'new' })) return invalid;
    } else if (!isDeepStrictEqual(evidence.binding, binding)) {
        return { kind: 'conflict' } as const;
    }

    if (pin || (bucket === 'chose_an_agent' && expected.environment !== 'offline')) {
        if (bucket !== 'chose_an_agent' || current?.assignment?.status !== profileStatus ||
            !pin || pin.environment !== expected.environment || pin.account !== expected.account ||
            pin.requestId !== requestId || pin.state !== state || pin.region !== resolveIntakeOwner(state)?.region) return invalid;
    }

    const name = `${form.firstname} ${form.lastname}`;
    const phone = form.mobilephone;
    if (bucket !== 'chose_an_agent') {
        const owner = resolveIntakeOwner(state);
        if (!owner || current !== null || original !== null) return invalid;
        if (evidence.outcome === 'manual') return { kind: 'duplicate' } as const;
        if (evidence.outcome !== 'new') return invalid;
        return { kind: 'manual', bucket, state, optIn, binding, owner } as const;
    }

    if (!original || !current || typeof current !== 'object' || Array.isArray(current) ||
        'original' in current || current.state !== state || current.requestId !== requestId ||
        original.requestId !== requestId || evidence.outcome === 'manual') return invalid;

    const prior = evidence.outcome === 'new' ? evidence : {
        outcome: evidence.outcome, request: evidence.request, attempt: evidence.attempt,
    };
    const result = planAgentIntake({ ...current, original }, { name, email: form.email, phone }, prior);
    return result.kind === 'plan' ? { ...result, optIn, binding } as const : result;
}
