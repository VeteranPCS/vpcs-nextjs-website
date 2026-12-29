import 'server-only';
import { randomUUID } from 'node:crypto';
import { confirmSelectedAgent, type SelectedAgentCommit } from './confirmSelectedAgent';
import type { ClaimIndex, DurableClaimTransport } from './durableClaim';
import { exactObservation, type CustomerExpectation, type IntakeReadbackExpectation } from './intakeReadback';
import { readNativeSubmission, type NativeSubmissionPin, type NativeSubmissionReader } from './nativeSubmission';
import { planSelectedAgentForm, type SelectedAgentCurrent } from './selectedAgentForm';

type Original = {
    index: ClaimIndex;
    native: NativeSubmissionPin;
    customer: CustomerExpectation;
    current: SelectedAgentCurrent;
};

type Resolution = {
    custody: Awaited<ReturnType<DurableClaimTransport['custody']['readMarker']>>;
    claim: Awaited<ReturnType<DurableClaimTransport['read']>>;
    outcome: {
        source: 'independent-server';
        requestId: string;
        evidence: string;
        coverage: 'complete';
    } & ({
        status: 'committed';
        commit: SelectedAgentCommit;
        expected: IntakeReadbackExpectation;
        observed: unknown;
    } | {
        status: 'settled-no-effect';
        claim: 'absent' | 'recorded';
        deals: [];
    });
};

type Recovery = Readonly<{
    requestId: string;
    evidence: string;
    claim: 'absent' | 'recorded';
    invocation: string;
}>;

// Only a provider that atomically rechecks the exact settlement, current authority,
// unique Deal key and original custody, fences prior work and consumes recovery
// once per request may grant this invocation. No provider is implemented here.
type TakeOnce = (request: Recovery) => Promise<(Recovery & { status: 'exclusive' }) | null>;

// The independent provider must atomically match its live, unspent grant,
// recheck authority and custody, and consume it with the original operation.
// Acknowledging consumption is not confirmation of a Deal.
type ConsumeOnce = (request: Recovery) => Promise<(Recovery & { status: 'consumed' }) | null>;

// Only the exact local proposal may present its grant. Copies and restarts
// require independent reconciliation. Cross-worker exclusion belongs to the provider.
const pending = new WeakMap<object, { request: Recovery; valid: () => boolean }>();

export async function consumeInterruptedSubmission(
    proposal: unknown, consumeOnce: ConsumeOnce | null | undefined,
): Promise<'consumed' | 'hold'> {
    if (!proposal || typeof proposal !== 'object') return 'hold';
    const bound = pending.get(proposal);
    if (!bound) return 'hold';
    pending.delete(proposal); // Before any await, including a lost acknowledgment.
    try {
        if (!consumeOnce || !bound.valid()) return 'hold';
        const receipt = await consumeOnce(bound.request);
        return bound.valid() && exactObservation(receipt, { ...bound.request, status: 'consumed' })
            ? 'consumed' : 'hold';
    } catch {
        return 'hold';
    }
}

export async function reconcileInterruptedSubmission(
    original: Original, resolution: Resolution, reader: NativeSubmissionReader, takeOnce: TakeOnce,
) {
    try {
        const supplied = { original, resolution };
        if (!exactObservation(supplied, supplied)) return 'hold';
        const snapshot = structuredClone(supplied);
        const unchanged = () => exactObservation(supplied, snapshot);
        const { index, native, current, customer } = snapshot.original;
        const { requestId, target, originalSelection, retainedBinding, customerBinding } = native;
        const { custody, claim, outcome } = snapshot.resolution;
        if (!exactObservation(snapshot.resolution, { custody, claim, outcome }) ||
            !exactObservation(snapshot.original, { index, native, current, customer })) return 'hold';
        const evidence = custody.records[0];
        if (!['offline', 'dev-test'].includes(target.environment) || index.account !== target.account ||
            index.environment !== target.environment || typeof evidence !== 'string' ||
            !exactObservation(custody, { coverage: 'complete', records: [evidence] })) return 'hold';

        const saved = JSON.parse(evidence);
        const holderId = saved.claim.holderId;
        const selection = JSON.parse(originalSelection);
        const binding = JSON.parse(retainedBinding);
        const input = [Object.entries(binding.fields), selection, {
            verified: true, requestId, observed: target, service: 'agent', bucket: 'chose_an_agent',
            state: selection.state, optIn: binding.optIn ?? undefined,
        }, current, { outcome: 'new' }] as const;
        const plan = planSelectedAgentForm(...input);
        if (plan.kind !== 'plan' || plan.attempt !== 1 || plan.referral.route !== 'selected-agent' ||
            typeof holderId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(holderId)) return 'hold';
        const winner = { holderId, originalSelection, retained: JSON.stringify(plan), customerBinding };
        if (JSON.stringify(saved) !== evidence || !exactObservation(saved, { index, native, claim: winner })) return 'hold';
        const recorded = exactObservation(claim, { index, requestId, coverage: 'complete', records: [evidence] });
        if (!recorded && !exactObservation(claim, { index, requestId, coverage: 'complete', records: [] })) return 'hold';

        const accepted = await readNativeSubmission(reader, native, customer, ...input);
        if (accepted === 'hold' || !unchanged()) return 'hold';
        const base = { source: 'independent-server', requestId, coverage: 'complete', evidence };
        if (outcome.status === 'committed') {
            const { commit, expected, observed } = outcome;
            if (!recorded || !exactObservation(outcome, { ...base, status: 'committed', commit, expected, observed }) ||
                expected.original.retainedBinding !== retainedBinding || 'accepted' in expected) return 'hold';
            return confirmSelectedAgent(winner, commit, current, { ...expected, accepted }, observed);
        }

        // An empty query alone cannot settle an in-flight or lost operation.
        const prior = recorded ? 'recorded' : 'absent';
        if (!exactObservation(outcome, { ...base, status: 'settled-no-effect', claim: prior, deals: [] })) return 'hold';
        const request = Object.freeze({ requestId, evidence, claim: prior, invocation: randomUUID() } as const);
        const grant = await takeOnce(request);
        const valid = () => unchanged() && exactObservation(grant, { ...request, status: 'exclusive' });
        if (!valid()) return 'hold';
        const proposal = Object.freeze({ kind: 'propose-completion', requestId, winner: Object.freeze(winner) } as const);
        pending.set(proposal, { request, valid });
        return proposal;
    } catch {
        return 'hold';
    }
}
