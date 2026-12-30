import 'server-only';
import { attestConfirmedAgentCard } from './bindConfirmedSelection';
import { planSelectedAgentForm } from './selectedAgentForm';
import { z } from 'zod';
import { mapAgentCallback } from './customerCallback';
import { exactObservation } from './intakeReadback';
import type { createReserveBeforeNative } from './reserveBeforeNative';
import type { lookupReservedSubmission } from './reservedSubmissionLookup';
import type { reserveAgentSubmission } from './submissionHandoff';

type Continue = Parameters<typeof createReserveBeforeNative>[3];
type Pairs = Parameters<Continue>[0];
type Reserved = Parameters<typeof lookupReservedSubmission>[1];
type Card = Parameters<typeof attestConfirmedAgentCard>;
type Approval = Readonly<{
    requestId: string;
    attempt: string;
    reviewed: string;
    href: string;
    choice: Card[2];
    form: Card[4];
    current: Card[5];
    callback: Parameters<typeof reserveAgentSubmission>[1];
    target: Reserved['target'];
    reference: string;
    reservedAtMs: number;
    expiresAtMs: number;
}>;
type Port = {
    readonly directory: Card[0];
    readonly boundTarget: Reserved['target'];
    // Independent server authority consumes once against the exact successful
    // reservation, returning the original record and server time, or nothing.
    consume(requestId: string, attempt: string, expectedRecord: string): Promise<{
        reservation: Reserved;
        record: string;
        consumedAtMs: number;
    } | null>;
    handoff(fields: Pairs): Promise<void>;
};

function requireMatch(ok: unknown): asserts ok {
    if (!ok) throw new Error('Continuation unavailable');
}

// Private server-side end of the continuation. Never serialize this closure or
// its approval to a client. Only the final ordered pairs reach the isolated copy.
export function createSelectedAgentContinuation(approval: Approval, port: Port): Continue {
    requireMatch(exactObservation(approval, approval));
    const pin = structuredClone(approval);
    const { requestId, attempt, reviewed, href, choice, form, current: assignment, target, reference } = pin;
    const { consume, handoff, directory } = port;
    const current = () => exactObservation(approval, pin) && exactObservation(port.boundTarget, target) &&
        port.consume === consume && port.handoff === handoff && port.directory === directory &&
        !!attestConfirmedAgentCard(directory, href, choice, reviewed, form, assignment);
    let spent = false;

    return async fields => {
        requireMatch(!spent);
        spent = true;
        try {
            requireMatch(exactObservation(fields, fields));
            const mapped = mapAgentCallback(pin.callback, attempt);
            const selection = JSON.parse(JSON.parse(reviewed).originalSelection);
            const plan = planSelectedAgentForm(fields, selection, form, assignment, { outcome: 'new' });
            requireMatch(plan.kind === 'plan' && plan.referral.route === 'selected-agent' &&
                plan.binding.requestId === requestId && exactObservation(plan.binding.identity, target));
            const retainedBinding = JSON.stringify(plan.binding);
            requireMatch(current() && target.environment === 'dev-test' &&
                z.string().regex(/^[a-f0-9]{32}$/).safeParse(reference).success &&
                reference !== requestId.replaceAll('-', '').toLowerCase() &&
                !pin.callback.some(([, value]) => typeof value === 'string' &&
                    value.replaceAll('-', '').toLowerCase() === reference) &&
                mapped && exactObservation(fields, mapped.business));
            const pairs: Pairs = Object.freeze(fields.map(pair => Object.freeze([pair[0], pair[1]] as const)));
            const record = JSON.stringify({ requestId, attempt, reviewed, retainedBinding });
            const result = await consume.call(port, requestId, attempt, record);
            requireMatch(current() && result && exactObservation(result, result) && exactObservation(fields, pairs));
            const { reservation, consumedAtMs } = result;
            const { reservedAtMs, expiresAtMs } = pin;
            requireMatch([reservedAtMs, consumedAtMs, expiresAtMs].every(n => Number.isSafeInteger(n) && n > 0) &&
                reservedAtMs <= consumedAtMs && consumedAtMs < expiresAtMs && exactObservation(result, {
                    consumedAtMs, record,
                    reservation: { source: 'independent-server', status: 'reserved', target, requestId,
                        field: 'synthetic_join', reference, reservedAtMs, expiresAtMs },
                }));
            await handoff.call(port, Object.freeze([...pairs, Object.freeze(['synthetic_join', reference] as const)]));
        } catch {
            throw new Error('Continuation unavailable');
        }
    };
}
