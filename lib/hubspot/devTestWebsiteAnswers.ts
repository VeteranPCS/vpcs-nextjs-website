import 'server-only';
import { prefillConfirmedSelection } from './bindConfirmedSelection';
import { compareWebsiteAdmission } from './agentAdmissionProvider';
import { exactObservation } from './intakeReadback';
import { createReservedSubmissionReader } from './reservedSubmissionAdapter';
import { prepareWebsiteAgentAnswers } from './websiteAgentAnswers';
import { sources } from './websiteAgentFields';

type Website = Parameters<typeof prepareWebsiteAgentAnswers>;
type Native = Parameters<typeof createReservedSubmissionReader>;
const optional = ['mobilephone', 'vpcs_how_heard', 'vpcs_how_heard_details', 'vpcs_additional_comments'] as const;
type Blanks = Record<typeof optional[number], 'empty' | 'omitted'>;

// Server-retained original and separately observed form definition. No default
// for whether a blank control is returned or absent from an original answer.
export type WebsiteAnswerPin = Readonly<{
    target: Native[0]['target'];
    requestId: string;
    submissionKey: string;
    retained: string;
    reference: string;
    blanks: Blanks;
}>;

// The website exposes details only for Other. That answer remains optional.
export function validWebsiteSourceDetails(entries: readonly (readonly string[])[]) {
    const source = entries.find(([name]) => name === 'vpcs_how_heard')?.[1];
    return source === 'other' || !entries.some(([name, value]) =>
        name === 'vpcs_how_heard_details' && value?.trim());
}

/** Read-only comparison. A match is neither an accepted submission nor a grant.
 * The caller owns trusted admission, the original pin and fresh form inspection. */
export async function compareDevTestWebsiteAnswers(
    pin: WebsiteAnswerPin, inspect: () => unknown, actionData: unknown, website: Website,
    window: Native[0], reservation: Native[1], source: Native[2],
) {
    try {
        const [href, choice, callback, server] = website;
        const { directory, reviewed, form, current, retainedAttempt, evidence } = server;
        const inputs = { pin, actionData, href, choice, callback, reviewed, form, current, retainedAttempt,
            evidence, window, reservation };
        if (!exactObservation(inputs, inputs)) return 'hold';
        const saved = structuredClone(inputs);
        const { target, requestId, submissionKey, retained, reference, blanks } = saved.pin;
        const { originalSelection } = JSON.parse(reviewed);
        if (target.environment !== 'dev-test' || !exactObservation(target, form.observed) ||
            requestId !== form.requestId || requestId !== window.requestId || !exactObservation(window.target, target) ||
            window.field !== 'synthetic_join' || reference !== reservation.reference ||
            !/^[a-f0-9]{32}$/.test(reference) || reference === requestId.replaceAll('-', '').toLowerCase() ||
            callback.some(([, value]) => typeof value === 'string' && value.replaceAll('-', '').toLowerCase() === reference) ||
            !exactObservation(blanks, Object.fromEntries(optional.map(k => [k, blanks[k]]))) ||
            !optional.every(k => blanks[k] === 'empty' || blanks[k] === 'omitted')) return 'hold';
        const profile = {
            source: 'independent-server', coverage: 'complete', target, requestId, originalSelection,
            fields: ['firstname', 'lastname', 'email', 'vpcs_current_base', 'vpcs_destination_state',
                'vpcs_destination_base', 'vpcs_customer_intake_bucket', ...optional, window.field],
            options: Object.fromEntries(sources), blanks,
        };
        const { readPage, readAdmission } = source;
        const valid = () => source.isolated === true && exactObservation(source.boundTarget, target) &&
            server.directory === directory && source.readPage === readPage &&
            source.readAdmission === readAdmission && exactObservation(inspect(), profile) &&
            exactObservation({ pin, actionData, href, choice, callback, reviewed: server.reviewed, form: server.form,
                current: server.current, retainedAttempt: server.retainedAttempt, evidence: server.evidence,
                window, reservation }, saved);
        if (!valid() || await compareWebsiteAdmission(retained, actionData, ...website) !== 'pending-profile' ||
            !valid()) return 'hold';
        const candidate = await prepareWebsiteAgentAnswers(...website);
        if (typeof candidate === 'string' || candidate.kind !== 'pending-profile' ||
            candidate.retained !== retained || !validWebsiteSourceDetails(candidate.entries) || !valid()) return 'hold';
        const expected = new Map(candidate.entries);
        for (const key of optional) {
            if (!expected.has(key) && blanks[key] === 'empty') expected.set(key, '');
        }
        const reader = createReservedSubmissionReader(window, reservation, source);
        const result = await reader.readOriginal({ target, requestId, submissionKey });
        const [row] = result.matches;
        if (!valid() || !row || row.originalSelection !== originalSelection || row.optIn !== (form.optIn ?? null) ||
            row.entries.length !== expected.size) return 'hold';
        // Consume each expected key once. Duplicate names cannot replace a missing answer.
        for (const [key, value] of row.entries) {
            if (expected.get(key) !== value || !expected.delete(key)) return 'hold';
        }
        return valid() && prefillConfirmedSelection(directory, href, choice, reviewed, form, current) ? 'answers-match' : 'hold';
    } catch {
        return 'hold';
    }
}
