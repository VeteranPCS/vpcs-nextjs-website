import 'server-only';
import { isDeepStrictEqual, types } from 'node:util';
import { z } from 'zod';
import { exposesPrefillKey, prefillAgentForm } from './formPrefill';
import { exactObservation } from './intakeReadback';
import { resolveIntakeOwner } from './intake';
import { planAgentForm, regionalOwner, websiteProfile, type AgentFormCurrent, type AgentFormEnvelope, type AgentFormEvidence } from './agentForm';

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/);
const selection = z.strictObject({
    verified: z.literal(true),
    requestId: id,
    state: z.string().regex(/^[A-Z]{2}$/),
    identity: z.strictObject({ environment: id, account: id, form: id, revision: id }),
    directoryVersion: z.string().regex(/^\S+$/),
    binding: z.strictObject({ contact: id, areaId: id }),
    assignmentRevision: id,
    regionalOwner: regionalOwner.optional(),
    transaction: z.strictObject({ areaId: id, city: z.string().min(1) }).nullable(),
    websiteProfile: websiteProfile.optional(),
}).refine(value => !value.websiteProfile || isDeepStrictEqual(value.websiteProfile.target, value.identity));

export type SelectedAgentRequest = z.input<typeof selection>;
export type SelectedAgentCurrent = AgentFormCurrent & {
    directoryVersion: string;
    coverageAreaId: string;
    // Independent current directory evidence, scoped to the routed region.
    ownerEvidence?: Readonly<{
        source: 'independent-server';
        environment: 'dev-test';
        account: string;
        region: string;
        state: string;
        requestId: string;
        purpose: 'colorado-stand-in';
        coverage: 'complete';
        matches: readonly { ownerId: string; active: boolean; assignable: boolean }[];
    }>;
};
export type SelectedAgentEvidence =
    | { outcome: 'new' }
    | (Exclude<AgentFormEvidence, { outcome: 'new' | 'manual' }> & {
        // JSON snapshot saved independently with attempt one, never rebuilt at retry.
        readonly originalSelection: string;
    });
type ObservedForm = Omit<AgentFormEnvelope, 'original' | 'expected' | 'regionalOwner'>;

// Missing evidence never means verified absence. Reject inherited or computed values
// before the schema or a spread can turn them into ordinary fields.
function hasData(value: unknown, key: string) {
    if (!value || typeof value !== 'object' || types.isProxy(value)) return false;
    const field = Object.getOwnPropertyDescriptor(value, key);
    return field?.enumerable && 'value' in field;
}

/** Only entries come from the browser. Retain the directory binding with the original
 * request and its independent transaction Area. At submission the server must supply
 * fresh coverage, assignment and transaction evidence and the observed form identity.
 */
export function planSelectedAgentForm(
    entries: unknown,
    retained: SelectedAgentRequest,
    form: ObservedForm,
    current: SelectedAgentCurrent | null,
    evidence: SelectedAgentEvidence,
) {
    const invalid = { kind: 'invalid' } as const;
    if (!hasData(retained, 'transaction') || !hasData(current, 'area')) return invalid;
    const parsed = selection.safeParse(retained);
    if (!parsed.success || !current || !form || typeof form !== 'object' ||
        'original' in form || 'expected' in form) return invalid;

    // The downstream planner's receipt has transaction context but no coverage or directory version.
    if (!evidence || typeof evidence !== 'object') return invalid;
    if (evidence.outcome !== 'new') {
        if (typeof evidence.originalSelection !== 'string') return invalid;
        let original: unknown;
        try {
            original = JSON.parse(evidence.originalSelection);
        } catch {
            return invalid;
        }
        if (!isDeepStrictEqual(original, parsed.data)) return { kind: 'conflict' } as const;
    }

    const context = directoryContext(parsed.data, form, current, 'eligible');
    if (!context) return invalid;
    const pin = parsed.data.regionalOwner;
    const envelope = pin ? { ...context.envelope, regionalOwner: pin } : context.envelope;
    return planAgentForm(entries, envelope, context.latest, evidence, parsed.data.websiteProfile);
}

// Only a verified transaction supplies the city. Directory coverage is checked separately.
export function prefillSelectedAgent(
    retained: SelectedAgentRequest, form: ObservedForm, current: SelectedAgentCurrent | null, publicAgentName: string,
) {
    if (!hasData(retained, 'transaction') || !hasData(current, 'area')) return null;
    const parsed = selection.safeParse(retained);
    if (!parsed.success || !current || !form || typeof form !== 'object' ||
        'original' in form || 'expected' in form) return null;
    const context = directoryContext(parsed.data, form, current, 'eligible');
    if (!context || !context.latest.state) return null;
    const { requestId, identity, state, binding, assignmentRevision, transaction, directoryVersion } = parsed.data;
    const { assignment, area } = context.latest;
    if (exposesPrefillKey([publicAgentName, transaction?.city ?? ''], [binding.areaId, directoryVersion])) return null;
    return prefillAgentForm({
        verified: true, requestId, identity, state, publicAgentName,
        agentId: binding.contact, revision: assignmentRevision, area: transaction && { kind: 'city', ...transaction },
    }, context.envelope, context.latest, {
        verified: true, publicAgentName, state: context.latest.state, agentId: assignment.agentId,
        revision: assignment.revision, area: area && { kind: 'city', areaId: area.areaId, city: area.city },
    });
}

// Assignment eligibility is transaction-specific. It does not determine Agent activity.
function unassignedAgentContext(
    retained: SelectedAgentRequest, form: ObservedForm, current: SelectedAgentCurrent | null,
) {
    if (!hasData(retained, 'transaction') || !hasData(current, 'area')) return null;
    const parsed = selection.safeParse(retained);
    if (!parsed.success || !current || !form || typeof form !== 'object' ||
        'original' in form || 'expected' in form) return null;
    return directoryContext(parsed.data, form, current, 'ineligible');
}

export function withdrawnAgentContext(
    retained: SelectedAgentRequest, form: ObservedForm, current: SelectedAgentCurrent | null,
    history?: { originalSelection: string; originalStatus: 'eligible'; currentStatus: 'ineligible' },
) {
    const context = unassignedAgentContext(retained, form, current);
    if (!context) return null;
    if ((retained.websiteProfile || retained.regionalOwner) && (!history || history.originalStatus !== 'eligible' ||
        history.currentStatus !== 'ineligible' || history.originalSelection !== JSON.stringify(retained))) return null;
    return context;
}

// HubSpot v1 reports integer milliseconds. Date.parse alone truncates finer
// fractions, which would turn a different instant into an apparent match.
export function exactReceiptMillis(value: string): number | undefined {
    if (!z.iso.datetime({ offset: true }).safeParse(value).success) return undefined;
    const fraction = /\.(\d+)/.exec(value)?.[1];
    if (fraction && /[1-9]/.test(fraction.slice(3))) return undefined;
    const instant = Date.parse(value);
    return Number.isSafeInteger(instant) && instant > 0 ? instant : undefined;
}

export type OutsideCoverageEvidence = Readonly<{
    source: 'independent-server';
    matches: 1;
    agentStatus: 'active';
    coverage: 'outside-coverage';
    asOf: string;
    selection: SelectedAgentRequest;
}>;

/** A current directory decision about this exact request at receipt, never an
 * inference from the coverage and transaction keys or a browser location hint.
 */
export function outsideCoverageContext(
    retained: SelectedAgentRequest, form: ObservedForm, current: SelectedAgentCurrent | null,
    proof: OutsideCoverageEvidence, receivedAt: string,
) {
    const context = unassignedAgentContext(retained, form, current);
    if (!context || !exactObservation(proof, proof)) return null;
    const asOf = retained.regionalOwner ? proof?.asOf : receivedAt;
    if (retained.regionalOwner && (exactReceiptMillis(receivedAt) === undefined ||
        exactReceiptMillis(asOf) !== exactReceiptMillis(receivedAt))) return null;
    if (!isDeepStrictEqual(proof, {
        source: 'independent-server', matches: 1, agentStatus: 'active',
        coverage: 'outside-coverage', asOf, selection: retained,
    })) return null;
    return {
        ...context,
        review: Object.freeze({
            reason: 'outside-coverage' as const, requestedAgentId: retained.binding.contact,
            coverageAreaId: retained.binding.areaId, directoryVersion: retained.directoryVersion,
            assignmentRevision: retained.assignmentRevision,
        }),
    };
}

export type OutsideCoverageReview = NonNullable<ReturnType<typeof outsideCoverageContext>>['review'];

function directoryContext(
    retained: SelectedAgentRequest, form: ObservedForm, current: SelectedAgentCurrent, status: 'eligible' | 'ineligible',
) {
    const { requestId, state, identity, directoryVersion, binding, assignmentRevision, transaction } = retained;
    const scope = { requestId, state };
    const partner = { ...scope, agentId: binding.contact, revision: assignmentRevision };
    if ('regionalOwner' in form) return null;
    const { directoryVersion: version, coverageAreaId, ownerEvidence, ...latest } = current;
    const pin = retained.regionalOwner;
    // Loss of Agent eligibility changes the route, never the accountable regional owner.
    if (identity.environment !== 'offline') {
        if (!pin || pin.environment !== identity.environment || pin.account !== identity.account ||
            pin.state !== state || pin.requestId !== requestId || pin.region !== resolveIntakeOwner(state)?.region ||
            !exactObservation(ownerEvidence, {
                source: 'independent-server', environment: pin.environment, account: pin.account,
                region: pin.region, state, requestId, purpose: pin.purpose, coverage: 'complete',
                matches: [{ ownerId: pin.ownerId, active: true, assignable: true }],
            })) return null;
    } else if (pin || ownerEvidence) return null;
    if (version !== directoryVersion || coverageAreaId !== binding.areaId || !isDeepStrictEqual(latest, {
        ...scope, verified: true, service: 'agent',
        assignment: { ...partner, status },
        area: transaction && { ...scope, ...transaction, verified: true },
    })) return null;

    const envelope: AgentFormEnvelope = {
        ...form, expected: identity,
        ...(status === 'ineligible' && pin && { regionalOwner: pin }),
        original: { ...partner, verified: true, area: transaction },
    };
    return { envelope, latest };
}
