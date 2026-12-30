import 'server-only';
import { z } from 'zod';
import { attestConfirmedAgentCard } from './bindConfirmedSelection';
import { mapAgentCallback } from './customerCallback';
import { exactObservation } from './intakeReadback';
import { createReservedSubmissionReader } from './reservedSubmissionAdapter';
import { createSelectedAgentContinuation } from './selectedAgentContinuation';
import { planSelectedAgentForm } from './selectedAgentForm';

type Continuation = Parameters<typeof createSelectedAgentContinuation>;
type Reader = Parameters<typeof createReservedSubmissionReader>;
type Pairs = Parameters<Continuation[1]['handoff']>[0];
const contact = ['firstname', 'lastname', 'email', 'mobilephone'];
const join = 'synthetic_join';
const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/);
const profile = z.strictObject({
    kind: z.literal('isolated-colorado-contact-answers'),
    target: z.strictObject({ environment: z.literal('dev-test'), account: id, form: id, revision: id }),
    heldOriginal: z.strictObject({ form: id, revision: id }),
});
type Draft = z.infer<typeof profile>;
type Context = { draft: Draft; approval: Continuation[0] };
type Authority = {
    directory: Continuation[1]['directory'];
    // Independently verified definition and original-answer round trip, never browser inputs.
    capability(): (Draft & { source: 'independent-server'; fields: readonly string[]; correlation: 'round-trip' }) | null;
};

export function isSelectedAgentContactDraft(draft: Draft, observed: ReturnType<Authority['capability']>) {
    if (!exactObservation(draft, draft) || !profile.safeParse(draft).success) return false;
    return draft.target.form.toLowerCase() !== draft.heldOriginal.form.toLowerCase() &&
        draft.target.revision !== draft.heldOriginal.revision && exactObservation(observed, {
            ...draft, source: 'independent-server', fields: [...contact, join], correlation: 'round-trip',
        });
}

// The existing request binding retains routing context. Only its customer subset
// is a native answer. Reject even blank unsupported fields instead of filtering them.
function project(context: Context, authority: Authority) {
    const { draft, approval } = context;
    const { target, requestId, choice, reviewed, href, form, current, callback, attempt } = approval;
    if (!isSelectedAgentContactDraft(draft, authority.capability()) || !exactObservation(target, draft.target) ||
        form.service !== 'agent' || form.state !== 'CO' || form.bucket !== 'chose_an_agent' ||
        !attestConfirmedAgentCard(authority.directory, href, choice, reviewed, form, current)) return null;
    const { originalSelection } = JSON.parse(reviewed);
    const mapped = mapAgentCallback(callback, attempt);
    if (!mapped) return null;
    const answers: [string, string][] = [];
    for (const [name, value] of mapped.business) {
        if (typeof value !== 'string') return null;
        if (contact.includes(name)) answers.push([name, value]);
        else if (name !== 'vpcs_destination_state' && name !== 'vpcs_customer_intake_bucket') return null;
    }
    const input = [...answers, ['vpcs_destination_state', form.state.toLowerCase()],
        ['vpcs_customer_intake_bucket', form.bucket]];
    const selection = JSON.parse(originalSelection);
    const plan = planSelectedAgentForm(input, selection, form, current, { outcome: 'new' });
    if (!exactObservation(planSelectedAgentForm(mapped.business, selection, form, current, { outcome: 'new' }), plan))
        return null;
    if (plan.kind !== 'plan' || plan.referral.route !== 'selected-agent' || !plan.referral.area ||
        plan.binding.requestId !== requestId || !exactObservation(plan.binding.identity, target)) return null;
    const record = JSON.stringify({ requestId, attempt, reviewed, retainedBinding: JSON.stringify(plan.binding) });
    return { answers, plan, record, originalSelection };
}

export function createContactAnswerContinuation(context: Context, port: Continuation[1] & Authority) {
    if (!exactObservation(context, context)) throw new Error('Contact draft unavailable');
    const pinned = structuredClone(context);
    const { directory, consume, handoff, capability, boundTarget } = port;
    const valid = () => exactObservation(context, pinned) && port.directory === directory &&
        port.consume === consume && port.handoff === handoff && port.capability === capability &&
        exactObservation(port.boundTarget, pinned.draft.target);
    const forward = createSelectedAgentContinuation(context.approval, {
        directory, boundTarget,
        consume: (...args) => consume.call(port, ...args),
        async handoff(pairs) {
            const projection = valid() && project(pinned, port);
            const marker = pairs.at(-1);
            if (!projection || !valid() || !marker || !exactObservation(marker, [join, pinned.approval.reference]))
                throw new Error('Contact draft unavailable');
            await handoff.call(port, Object.freeze([...projection.answers.map(pair => Object.freeze(pair)), marker]));
        },
    });
    return async (fields: Pairs) => {
        try {
            if (valid() && project(pinned, port)) return await forward(fields);
        } catch {
            // No raw inputs or provider diagnostics.
        }
        throw new Error('Contact draft unavailable');
    };
}

// Independent recovery can rebuild this comparison without the continuation.
// The raw conversion and the server plan stay separate. This issues no receipt or grant.
export async function verifySelectedAgentContactAnswers(
    context: Context, authority: Authority, record: string, submissionKey: string,
    window: Reader[0], reservation: Reader[1], source: Reader[2],
) {
    try {
        if (!exactObservation(context, context)) return 'hold';
        const pinned = structuredClone(context);
        const { requestId, target, reference, reservedAtMs, expiresAtMs, callback } = pinned.approval;
        // Recovery may run without the continuation. Enforce the same separation before reading answers.
        if (!z.string().regex(/^[a-f0-9]{32}$/).safeParse(reference).success ||
            reference === requestId.replaceAll('-', '').toLowerCase() ||
            callback.some(([, value]) => typeof value === 'string' &&
                value.replaceAll('-', '').toLowerCase() === reference)) return 'hold';
        const { directory, capability } = authority;
        const expected = project(pinned, authority);
        if (!expected || expected.record !== record || window.requestId !== requestId ||
            !exactObservation(window.target, target) || window.field !== join ||
            !exactObservation(reservation, { source: 'independent-server', status: 'reserved',
                target, requestId, field: join, reference, reservedAtMs, expiresAtMs })) return 'hold';

        const pages: unknown[] = [];
        const reader = createReservedSubmissionReader(window, reservation, {
            get isolated() { return source.isolated; },
            get boundTarget() { return source.boundTarget; },
            get coverage() { return source.coverage; },
            readAdmission: key => source.readAdmission(key),
            async readPage(after) {
                const page = await source.readPage(after);
                if (!exactObservation(page, page)) throw new Error();
                pages.push(structuredClone(page));
                return page;
            },
        });
        const proof = await reader.readOriginal({ target, requestId, submissionKey });
        const row = proof.matches[0];
        if (!row || row.originalSelection !== expected.originalSelection || row.optIn !== expected.plan.binding.optIn ||
            !exactObservation(row.entries, expected.answers) || authority.directory !== directory ||
            authority.capability !== capability || !exactObservation(context, pinned) ||
            !exactObservation(project(pinned, authority), expected)) return 'hold';

        // The existing reader validated these same pages and uniqueness in both directions.
        for (const page of pages) {
            const body = z.object({ body: z.object({ results: z.array(z.looseObject({ conversionId: z.string() })) }) }).parse(page);
            const raw = body.body.results.find(item => item.conversionId === submissionKey);
            if (raw) return { native: structuredClone(raw), serverPlan: expected.plan } as const;
        }
    } catch {
        // Keep provider diagnostics and customer answers out of errors.
    }
    return 'hold';
}
