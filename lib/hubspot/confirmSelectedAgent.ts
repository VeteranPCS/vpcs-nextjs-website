import 'server-only';
import { isDeepStrictEqual, types } from 'node:util';
import { decideAgentAttempt } from './attemptDecision';
import {
    matchesSelectedAcceptance, rebuildManualClaim, type AcceptedSubmission, type SelectedAgentClaim, type ManualClaimIntent,
} from './claimSelectedAgent';
import {
    exactObservation, verifyManualIntakeReadback, type IntakeReadbackExpectation, type ManualReadbackExpectation,
} from './intakeReadback';
import { planSelectedAgentForm, type SelectedAgentCurrent } from './selectedAgentForm';

export type SelectedAgentCommit = SelectedAgentClaim & Readonly<{
    source: 'independent-commit';
    status: 'committed';
    requestId: string;
}>;

const claimKeys = ['holderId', 'originalSelection', 'retained', 'customerBinding'];
const commitKeys = [...claimKeys, 'source', 'status', 'requestId'];

function hasOnlyDataStrings(record: object, keys: string[]) {
    return typeof record === 'object' && !types.isProxy(record) && Object.getPrototypeOf(record) === Object.prototype &&
        Reflect.ownKeys(record).length === keys.length && keys.every(key => {
            const field = Object.getOwnPropertyDescriptor(record, key);
            return field?.enumerable === true && Object.prototype.hasOwnProperty.call(field, 'value') &&
                typeof field.value === 'string';
        });
}

/** The caller independently obtains the winner, commit, current eligibility and readback.
 * Matching evidence cannot establish its provenance or authorize another write.
 */
export function confirmSelectedAgent(
    winner: SelectedAgentClaim | null | undefined,
    commit: SelectedAgentCommit | null | undefined,
    current: SelectedAgentCurrent | null,
    expected: (IntakeReadbackExpectation & { accepted: AcceptedSubmission }) | null | undefined,
    observed: unknown,
): 'verified' | 'hold' {
    if (!winner || !commit || !expected || !exactObservation(expected, expected) ||
        !expected.original || !current) return 'hold';
    if (!hasOnlyDataStrings(winner, claimKeys) || !hasOnlyDataStrings(commit, commitKeys)) return 'hold';
    const { holderId, originalSelection, retained, customerBinding } = winner;
    if (!customerBinding) return 'hold';
    if (!isDeepStrictEqual(commit, {
        source: 'independent-commit', status: 'committed', requestId: expected.requestId,
        holderId, originalSelection, retained, customerBinding,
    })) return 'hold';

    try {
        const selection = JSON.parse(originalSelection);
        const saved = JSON.parse(retained);
        // Rebuild the initial intent only. Coverage and directory version live outside the plan.
        const plan = planSelectedAgentForm(Object.entries(saved.binding.fields), selection, {
            requestId: expected.requestId, state: expected.original.state, observed: expected.original.target,
            verified: true, service: 'agent', bucket: 'chose_an_agent', optIn: saved.binding.optIn ?? undefined,
        }, current, { outcome: 'new' });
        if (plan.kind !== 'plan' || !isDeepStrictEqual(plan, saved) ||
            !matchesSelectedAcceptance(Object.getOwnPropertyDescriptor(expected, 'accepted')?.value,
                originalSelection, plan.binding, customerBinding)) return 'hold';
        const { requestId, contactId, customerKey, currentIdentityRevision, identityEvidence } = expected;
        const decision = decideAgentAttempt(plan, holderId, {
            source: 'durable-claim', status: commit.status, holderId, retained, customerBinding,
        }, { requestId, contactId, customerKey, currentIdentityRevision, identityEvidence }, { expected, observed },
        { originalSelection, current, accepted: expected.accepted });
        return decision === 'verified' ? 'verified' : 'hold';
    } catch {
        return 'hold';
    }
}

/** Reconcile an independently retained queue winner and commit. A hold does not
 * cancel manual ownership or authorize a new attempt.
 */
export function confirmManualIntake(
    winner: SelectedAgentClaim | null | undefined,
    commit: SelectedAgentCommit | null | undefined,
    expected: (Omit<ManualReadbackExpectation, 'original'> & { intent: ManualClaimIntent }) | null | undefined,
    observed: unknown,
): 'verified' | 'hold' {
    if (!winner || !commit || !expected || !exactObservation(expected, expected) ||
        !hasOnlyDataStrings(winner, claimKeys) || !hasOnlyDataStrings(commit, commitKeys) ||
        !/^[A-Za-z0-9_-]{1,128}$/.test(winner.holderId)) return 'hold';
    try {
        const { intent, ownerByRegion, ...customer } = expected;
        const rebuilt = rebuildManualClaim(intent, customer);
        if (!rebuilt || !exactObservation(winner, { holderId: winner.holderId, ...rebuilt.claim }) ||
            !exactObservation(commit, {
                ...winner, source: 'independent-commit', status: 'committed', requestId: customer.requestId,
            })) return 'hold';
        return verifyManualIntakeReadback(rebuilt.plan, { ...customer, ownerByRegion, original: rebuilt.original },
            observed, rebuilt.review) === 'verified' ? 'verified' : 'hold';
    } catch {
        return 'hold';
    }
}
