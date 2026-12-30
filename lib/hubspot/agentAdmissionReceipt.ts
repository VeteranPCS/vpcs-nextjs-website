import 'server-only';
import { z } from 'zod';
import { attestConfirmedAgentCard } from './bindConfirmedSelection';
import { mapAgentCallback } from './customerCallback';
import { exactObservation } from './intakeReadback';
import { isSelectedAgentContactDraft } from './selectedAgentContactAnswers';
import { readSelectedAgentNativeProof } from './selectedAgentNativeProof';
import { planSelectedAgentForm } from './selectedAgentForm';

type Proof = Parameters<typeof readSelectedAgentNativeProof>;
type Context = Proof[3];
type Fresh = Pick<Context['approval'], 'form' | 'current'> & { draft: Context['draft'] };
const uuid = z.uuidv4().lowercase();
const businessPairs = z.array(z.tuple([z.enum(['firstname', 'lastname', 'email', 'mobilephone',
    'vpcs_destination_state', 'vpcs_customer_intake_bucket']), z.string()])).min(5).max(6);

// Logical columns only. The attempt must be independently unique in the same
// insert. The canonical payload is private and requires immutable retention.
export function agentAdmissionReceipt(context: Context, authority: Proof[4], record: string) {
    try {
        if (!exactObservation(context, context) || typeof record !== 'string' ||
            !isSelectedAgentContactDraft(context.draft, authority.capability())) return 'hold';
        const { requestId, attempt, reviewed, href, choice, form, current, callback, target,
            reference, reservedAtMs, expiresAtMs } = context.approval;
        if (!uuid.safeParse(requestId).success || !uuid.safeParse(attempt).success || attempt === requestId ||
            !exactObservation(target, context.draft.target) || !Number.isSafeInteger(reservedAtMs) ||
            !Number.isSafeInteger(expiresAtMs) || reservedAtMs <= 0 || expiresAtMs <= reservedAtMs ||
            typeof reference !== 'string' || !/^[a-f0-9]{32}$/.test(reference) ||
            reference === requestId.replaceAll('-', '') || !Array.isArray(callback) ||
            callback.some(([, value]) => typeof value === 'string' && value.replaceAll('-', '').toLowerCase() === reference) ||
            !attestConfirmedAgentCard(authority.directory, href, choice, reviewed, form, current)) return 'hold';
        const mapped = mapAgentCallback(callback, attempt);
        if (!mapped || !exactObservation(mapped.business, businessPairs.parse(mapped.business))) return 'hold';
        const selection = JSON.parse(JSON.parse(reviewed).originalSelection);
        const plan = planSelectedAgentForm(mapped.business, selection, form, current, { outcome: 'new' });
        if (plan.kind !== 'plan' || plan.referral.route !== 'selected-agent' || !plan.referral.area ||
            !exactObservation(plan.binding.identity, target) || plan.binding.requestId !== requestId ||
            record !== JSON.stringify({ requestId, attempt, reviewed, retainedBinding: JSON.stringify(plan.binding) }))
            return 'hold';
        return Object.freeze({
            intake_row_key: 'r-' + requestId, attempt,
            payload: JSON.stringify({ version: 1, record, href, business: mapped.business,
                reference, reservedAtMs, expiresAtMs }),
        });
    } catch {
        return 'hold';
    }
}

// Read one authoritative immutable reservation. Fresh server evidence, native
// audit and independent admission must still be acquired outside this row.
export async function recoverAgentAdmission(
    read: unknown, expectedAttempt: string, fresh: Fresh, pin: Proof[0], customer: Proof[1], audit: Proof[2],
    authority: Proof[4], window: Proof[6], reservation: Proof[7], source: Proof[8],
) {
    try {
        const input = { read, fresh, pin, customer, audit, window, reservation };
        if (!exactObservation(input, input)) return 'hold';
        const snapshot = structuredClone(input);
        const row = (read as { records: { payload: string }[] }).records[0];
        if (!row || typeof row.payload !== 'string') return 'hold';
        const { record, href, business, reference, reservedAtMs, expiresAtMs } = JSON.parse(row.payload);
        const { requestId, attempt, reviewed, retainedBinding } = JSON.parse(record);
        if (!exactObservation(pin.target, fresh.draft.target) || requestId !== pin.requestId ||
            attempt !== expectedAttempt || retainedBinding !== pin.retainedBinding ||
            JSON.parse(reviewed).originalSelection !== pin.originalSelection) return 'hold';
        const callback = [...businessPairs.parse(business), ['submission_attempt_id', attempt] as const];
        const context = { draft: fresh.draft, approval: {
            requestId, attempt, reviewed, href, choice: JSON.parse(reviewed).choice, callback,
            target: fresh.draft.target, reference, reservedAtMs, expiresAtMs, form: fresh.form, current: fresh.current,
        } };
        const expected = agentAdmissionReceipt(context, authority, record);
        if (expected === 'hold' || !exactObservation(read, { coverage: 'complete', records: [expected] })) return 'hold';
        const proof = await readSelectedAgentNativeProof(pin, customer, audit, context, authority, record,
            window, reservation, source);
        if (proof === 'hold' || !exactObservation(input, snapshot)) return 'hold';
        // The Deal's unique identifier is the unprefixed request ID. No grant.
        return { dealRequestId: pin.requestId, proof } as const;
    } catch {
        return 'hold';
    }
}
