import 'server-only';
import { matchesSelectedAcceptance, type AcceptedSubmission } from './claimSelectedAgent';
import { exactObservation, matchesSelectedCustomer, type CustomerExpectation } from './intakeReadback';
import type { NativeSubmissionPin } from './nativeSubmission';
import { verifySelectedAgentContactAnswers } from './selectedAgentContactAnswers';
import { exactReceiptMillis } from './selectedAgentForm';

type Verify = Parameters<typeof verifySelectedAgentContactAnswers>;

// Independently retained at admission. The original conversion stays in private
// audit evidence. It must not be rebuilt from normalized fields or live Contact data.
export type SelectedAgentNativeAudit = Readonly<{
    requestId: string;
    target: NativeSubmissionPin['target'];
    submissionKey: string;
    receivedAt: string;
    originalNative: string;
}>;

/** Isolated Contact-answer draft only. No reservation, grant or delivery decision. */
export async function readSelectedAgentNativeProof(
    pin: NativeSubmissionPin, customer: CustomerExpectation, audit: SelectedAgentNativeAudit,
    context: Verify[0], authority: Verify[1], record: string, window: Verify[4], reservation: Verify[5], source: Verify[6],
) {
    try {
        const supplied = { pin, customer, audit, context, window, reservation };
        if (!exactObservation(supplied, supplied)) return 'hold';
        const saved = structuredClone(supplied);
        const { requestId, target, submissionKey, originalSelection, retainedBinding, customerBinding } = saved.pin;
        const { receivedAt, originalNative } = saved.audit;
        const { approval } = saved.context;
        const submittedAt = exactReceiptMillis(receivedAt);
        if (!submittedAt || submittedAt < approval.reservedAtMs || submittedAt >= approval.expiresAtMs ||
            typeof originalNative !== 'string' || typeof submissionKey !== 'string' ||
            !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(submissionKey) ||
            !exactObservation(saved.audit, { requestId, target, submissionKey, receivedAt, originalNative }) ||
            !exactObservation(saved.pin, { requestId: approval.requestId, target: approval.target, submissionKey,
                originalSelection: JSON.parse(approval.reviewed).originalSelection, retainedBinding, customerBinding }))
            return 'hold';

        const result = await verifySelectedAgentContactAnswers(
            context, authority, record, submissionKey, window, reservation, source,
        );
        if (result === 'hold' || !exactObservation(supplied, saved)) return 'hold';
        const { native, serverPlan } = result;
        const original = JSON.parse(originalNative);
        if (native.conversionId !== submissionKey || native.submittedAt !== submittedAt ||
            JSON.stringify(original) !== originalNative || !exactObservation(native, original) ||
            serverPlan.attempt !== 1 || serverPlan.binding.requestId !== requestId ||
            !exactObservation(serverPlan.binding.identity, target) ||
            serverPlan.binding.optIn !== (approval.form.optIn ?? null) ||
            JSON.stringify(serverPlan.binding) !== retainedBinding ||
            !matchesSelectedCustomer(serverPlan, saved.customer, customerBinding)) return 'hold';

        const accepted: AcceptedSubmission = Object.freeze({
            source: 'independent-server', status: 'accepted', matches: 1,
            originalSelection, binding: serverPlan.binding, customerBinding,
        });
        if (!matchesSelectedAcceptance(accepted, originalSelection, JSON.parse(retainedBinding), customerBinding))
            return 'hold';
        return { accepted, native, serverPlan } as const;
    } catch {
        return 'hold';
    }
}
