import 'server-only';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { territories } from '../../config/routing/customer-admins.json';
import { planAgentForm, type AgentFormCurrent, type AgentFormEnvelope, type AgentFormEvidence } from './agentForm';

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/);
const displayName = z.string().max(120).regex(/^[\p{L}\p{M} .'’\-]+$/u)
    .regex(/\p{L}/u).regex(/^\P{Default_Ignorable_Code_Point}+$/u).trim();
const selectionSchema = z.strictObject({
    verified: z.literal(true),
    identity: z.strictObject({ environment: id, account: id, form: id, revision: id }),
    requestId: id,
    state: z.string().regex(/^[A-Z]{2}$/),
    agentId: id,
    revision: id,
    publicAgentName: displayName,
    area: z.strictObject({ kind: z.literal('city'), areaId: id, city: displayName }).nullable(),
});

export type VerifiedAgentSelection = z.input<typeof selectionSchema>;

/** Supplied independently from the verified public directory and transaction Area. */
export type VerifiedAgentDisplay = Pick<VerifiedAgentSelection,
    'verified' | 'agentId' | 'revision' | 'state' | 'area' | 'publicAgentName'>;

// Only a plain lowercase account word may occur strictly inside a verified word.
// Check every occurrence, including a separate delimited token in the same label.
export function exposesPrefillKey(
    labels: string[], identifiers: (string | undefined)[], account?: string,
) {
    const normalize = (value: string) => value.normalize('NFKC').toLowerCase();
    const text = labels.map(normalize);
    if (identifiers.some(key => key && text.some(label => label.includes(normalize(key))))) return true;
    if (!account) return false;
    if (!/^[a-z]+$/.test(account)) return text.some(label => label.includes(normalize(account)));
    const exposed = new RegExp(`(?<!\\p{L})${account}|${account}(?!\\p{L})`, 'u');
    return text.some(label => exposed.test(label));
}

/** Compare the independently retained selection with the form and fresh server context.
 * Null means no selected-agent prefill. Never infer a destination from agent coverage.
 */
export function prefillAgentForm(
    selection: VerifiedAgentSelection,
    envelope: AgentFormEnvelope,
    current: AgentFormCurrent | null,
    display: VerifiedAgentDisplay,
) {
    const parsed = selectionSchema.safeParse(selection);
    if (!parsed.success || !envelope || !current) return null;
    const { identity, requestId, state, agentId, revision, publicAgentName, area } = parsed.data;
    if (Object.values(territories).filter(codes => codes.includes(state)).length !== 1) return null;

    if (!isDeepStrictEqual(display, {
        verified: true, agentId, revision, state, area, publicAgentName,
    })) return null;

    const { account, ...configuration } = identity;
    if (exposesPrefillKey([publicAgentName, area?.city ?? ''],
        [requestId, agentId, revision, area?.areaId, ...Object.values(configuration)], account)) return null;

    const scope = { requestId, state };
    const partner = { ...scope, agentId, revision };
    const city = area && { areaId: area.areaId, city: area.city };
    const { optIn, ...form } = envelope;
    if (optIn !== undefined && typeof optIn !== 'boolean') return null;
    if (!isDeepStrictEqual(form, {
        ...scope, verified: true, service: 'agent', bucket: 'chose_an_agent',
        expected: identity, observed: identity,
        original: { ...partner, verified: true, area: city },
    }) || !isDeepStrictEqual(current, {
        ...scope, verified: true, service: 'agent',
        assignment: { ...partner, status: 'eligible' },
        area: city && { ...scope, ...city, verified: true },
    })) return null;

    return {
        fields: [
            ['vpcs_destination_state', state.toLowerCase()],
            ['vpcs_customer_intake_bucket', 'chose_an_agent'],
        ],
        display: { agent: publicAgentName, destination: city ? `${city.city}, ${state}` : state },
    } as const;
}

/** Recheck the server-retained selection at submission. Public fields cannot identify a request. */
export function planPrefilledAgentForm(
    entries: unknown,
    retained: VerifiedAgentSelection,
    envelope: AgentFormEnvelope,
    current: AgentFormCurrent | null,
    display: VerifiedAgentDisplay,
    evidence: AgentFormEvidence,
) {
    if (!prefillAgentForm(retained, envelope, current, display)) return { kind: 'invalid' } as const;
    return planAgentForm(entries, envelope, current, evidence);
}
