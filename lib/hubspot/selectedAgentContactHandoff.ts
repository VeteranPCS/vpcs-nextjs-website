import 'server-only';
import { z } from 'zod';
import { attestConfirmedAgentCard, prefillConfirmedSelection } from './bindConfirmedSelection';
import { mapAgentCallback } from './customerCallback';
import { exactObservation } from './intakeReadback';
import { createContactAnswerContinuation, isSelectedAgentContactDraft } from './selectedAgentContactAnswers';
import { reserveAgentSubmission, type SubmissionReservations } from './submissionHandoff';

type Continuation = Parameters<typeof createContactAnswerContinuation>;
const contact = z.array(z.tuple([
    z.enum(['firstname', 'lastname', 'email', 'mobilephone']), z.string(),
])).min(3).max(4);
export type ContactAnswers = readonly Readonly<z.input<typeof contact>[number]>[];

// One server-admitted review per instance. Only the ordered Contact answers
// come from the browser. Keep the approval and the reservation record private.
export function createSelectedAgentContactHandoff(
    context: Continuation[0], store: SubmissionReservations, port: Continuation[1],
) {
    const snapshot = exactObservation(context, context) ? structuredClone(context) : null;
    const { directory, capability, consume, handoff } = port;
    const { createOnce, readMarker } = store;
    let spent = false;
    return async function submit(answers: ContactAnswers): Promise<'hold' | 'handed-off'> {
        if (spent || !snapshot) return 'hold';
        spent = true;
        try {
            if (!exactObservation(answers, answers)) return 'hold';
            const pairs = contact.parse(answers);
            if (!exactObservation(answers, pairs) || new Set(pairs.map(([key]) => key)).size !== pairs.length)
                return 'hold';
            const { approval, draft } = snapshot;
            const { attempt, callback, href, choice, reviewed, form, current, target, requestId, reference } = approval;
            const card = [directory, href, choice, reviewed, form, current] as const;
            let intact = true;
            const valid = () => {
                intact &&= port.directory === directory && port.capability === capability && port.consume === consume &&
                    port.handoff === handoff && store.createOnce === createOnce && store.readMarker === readMarker &&
                    exactObservation(port.boundTarget, draft.target) && exactObservation(context, snapshot) &&
                    exactObservation(answers, pairs) && isSelectedAgentContactDraft(draft, capability.call(port)) &&
                    !!attestConfirmedAgentCard(...card);
                return intact;
            };
            if (!valid() || !exactObservation(target, draft.target) || form.requestId !== requestId ||
                form.service !== 'agent' || form.state !== 'CO' || form.bucket !== 'chose_an_agent' ||
                !z.string().regex(/^[a-f0-9]{32}$/).safeParse(reference).success ||
                requestId.replaceAll('-', '').toLowerCase() === reference ||
                callback.some(([, v]) => typeof v === 'string' && v.replaceAll('-', '').toLowerCase() === reference))
                return 'hold';
            const hints = prefillConfirmedSelection(...card);
            const admitted = mapAgentCallback(callback, attempt);
            if (!hints || !admitted) return 'hold';
            const business = [...pairs, ...hints.fields];
            if (!exactObservation(admitted.business, business)) return 'hold';

            const forward = createContactAnswerContinuation(snapshot, {
                directory, boundTarget: target, capability: () => capability.call(port),
                async consume(...args) {
                    if (!valid()) return null;
                    const result = await consume.call(port, ...args);
                    return valid() ? result : null;
                },
                async handoff(fields) {
                    if (!valid() || !exactObservation(fields, [...pairs, ['synthetic_join', reference]]))
                        throw new Error('Contact handoff unavailable');
                    await handoff.call(port, fields);
                },
            });
            const outcome = await reserveAgentSubmission({
                async createOnce(...args) {
                    if (!valid()) return null;
                    const result = await createOnce.call(store, ...args);
                    valid(); // Preserve drift while still reconciling a spent reservation.
                    return result;
                },
                readMarker: key => readMarker.call(store, key),
            }, callback, attempt, ...card);
            if (outcome !== 'reserved' || !valid()) return 'hold';
            await forward(business);
            return 'handed-off';
        } catch {
            return 'hold';
        }
    };
}
