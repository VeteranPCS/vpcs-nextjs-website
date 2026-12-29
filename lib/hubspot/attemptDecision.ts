import 'server-only';
import { isDeepStrictEqual } from 'node:util';
import type { AcceptedSubmission } from './claimSelectedAgent';
import { planSelectedAgentForm, type SelectedAgentCurrent } from './selectedAgentForm';
import { planAgentForm } from './agentForm';
import {
    exactObservation, matchesSelectedCustomer, verifyInitialAgentReadback, type CustomerExpectation, type IntakeReadbackExpectation,
} from './intakeReadback';

const validId = (id: string) => typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id);
type FormResult = ReturnType<typeof planAgentForm>;

export type AgentClaimEvidence = {
    source: 'durable-claim';
    status: 'initial-grant' | 'concurrent' | 'pending' | 'uncertain' | 'conflict' | 'committed';
    holderId: string;
    // JSON.stringify of the original planner result, captured independently by the issuer.
    readonly retained: string;
    readonly customerBinding: string;
};

type DirectoryEvidence = {
    originalSelection: string;
    current: SelectedAgentCurrent;
    accepted: AcceptedSubmission;
};

// Re-derive the complete referral so even a serialized but inconsistent plan fails closed.
function matchesOriginal(plan: Extract<FormResult, { kind: 'plan' }>, claim: AgentClaimEvidence, directory?: DirectoryEvidence) {
    const { retained, customerBinding } = claim;
    const context = plan.request?.context;
    const binding = plan.binding;
    if (typeof retained !== 'string' || !context || !binding?.fields || typeof binding.fields !== 'object') {
        return false;
    }
    let snapshot: unknown;
    try {
        snapshot = JSON.parse(retained);
    } catch {
        return false;
    }
    if (!isDeepStrictEqual(plan, snapshot)) return false;

    // Recheck the live regional assignment alongside the original selection and coverage.
    if (binding.identity?.environment !== 'offline' || plan.referral?.area === null || binding.websiteProfile) {
        if (!directory || !exactObservation(directory, directory)) return false;
        const { originalSelection, current, accepted } = directory;
        if (typeof originalSelection !== 'string' || !exactObservation(accepted, {
            source: 'independent-server', status: 'accepted', matches: 1, originalSelection, binding, customerBinding,
        })) return false;
        try {
            const selection = JSON.parse(originalSelection);
            if ((plan.referral.area === null && selection.transaction !== null) ||
                JSON.stringify(selection) !== originalSelection) return false;
            const rebuilt = planSelectedAgentForm(Object.entries(binding.fields), selection, {
                verified: true, requestId: binding.requestId, observed: binding.identity, service: 'agent',
                bucket: 'chose_an_agent', state: context.state, optIn: binding.optIn ?? undefined,
            }, current, { outcome: 'new' });
            return rebuilt.kind === 'plan' && rebuilt.referral.route === 'selected-agent' &&
                isDeepStrictEqual(snapshot, rebuilt);
        } catch {
            return false;
        }
    }

    const { original, ...current } = context;
    const rebuilt = planAgentForm(Object.entries(binding.fields), {
        verified: context.verified,
        requestId: binding.requestId,
        expected: binding.identity,
        observed: binding.identity,
        original,
        service: context.service,
        bucket: binding.fields.vpcs_customer_intake_bucket,
        state: context.state,
        optIn: binding.optIn ?? undefined,
    }, current, { outcome: 'new' });
    return rebuilt.kind === 'plan' && rebuilt.referral.route === 'selected-agent' &&
        rebuilt.referral.area !== null && isDeepStrictEqual(snapshot, rebuilt);
}

/** Only a trusted atomic claim issuer can grant the current invocation a one-time
 * right to propose a write. This pure comparison cannot consume or renew it.
 */
export function decideAgentAttempt(
    plan: FormResult | null | undefined,
    invocationId: string,
    claim: AgentClaimEvidence | null | undefined,
    customer: CustomerExpectation | null | undefined,
    readback?: { expected: IntakeReadbackExpectation; observed: unknown },
    directory?: DirectoryEvidence,
): 'propose-first-write' | 'verified' | 'hold' {
    if (plan?.kind !== 'plan' || plan.attempt !== 1 || !claim || !exactObservation(claim, claim) || !customer ||
        !validId(invocationId) || !validId(claim.holderId) ||
        !isDeepStrictEqual(claim, {
            customerBinding: claim.customerBinding,
            source: 'durable-claim', status: claim.status, holderId: claim.holderId, retained: claim.retained,
        }) || !matchesOriginal(plan, claim, directory) ||
        !matchesSelectedCustomer(plan, customer, claim.customerBinding)) return 'hold';

    if (claim.status === 'committed') {
        if (!readback ||
            verifyInitialAgentReadback(plan, readback.expected, readback.observed) !== 'verified') return 'hold';
        return isDeepStrictEqual(readback.expected.identityEvidence, customer.identityEvidence) ? 'verified' : 'hold';
    }

    return claim.status === 'initial-grant' && claim.holderId === invocationId && readback === undefined
        ? 'propose-first-write' : 'hold';
}
