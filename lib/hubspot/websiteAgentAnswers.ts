import 'server-only';
import { CUSTOMER_FIELDS, validateCustomerWebsiteForm } from '../validation/contactForms';
import { prefillConfirmedSelection } from './bindConfirmedSelection';
import { mapAgentCallback, uniqueCallbackFields } from './customerCallback';
import { exactObservation } from './intakeReadback';
import { projectWebsiteAgent } from './websiteAgent';
import { planWebsiteAgentSelection } from './websiteAgentSelection';

/** Private, already challenge-admitted website answers only. Pending records
 * preserve the request for review and never grant a reservation or native write. */
export async function prepareWebsiteAgentAnswers(
    ...args: Parameters<typeof planWebsiteAgentSelection>
) {
    try {
        const [href, confirmed, callback, server] = args;
        const { directory, reviewed, retainedAttempt, form, current, evidence } = server;
        const input = { confirmed, callback, reviewed, retainedAttempt, form, current, evidence };
        if (!exactObservation(input, input) || !Array.isArray(callback) ||
            Reflect.ownKeys(callback).length !== callback.length + 1 ||
            !Array.from(callback).every(pair => Array.isArray(pair) && pair.length === 2 &&
                Reflect.ownKeys(pair).length === 3 && typeof pair[0] === 'string')) return 'hold';
        const snapshot = structuredClone(input);
        const mapped = mapAgentCallback(callback, retainedAttempt);
        if (!mapped || mapped.business.some(([key, value]) =>
            !CUSTOMER_FIELDS.includes(key) || typeof value !== 'string')) return 'hold';
        const fields = uniqueCallbackFields(mapped.business);
        if (!fields || fields.state !== form.state) return 'hold';
        // Validate the supplied state directly. Never let a query overwrite a conflicting answer.
        const admitted = await validateCustomerWebsiteForm(fields, 'contact_agent', '');
        if (!admitted.ok || directory !== server.directory ||
            !exactObservation({ confirmed, callback, reviewed: server.reviewed, retainedAttempt: server.retainedAttempt,
                form: server.form, current: server.current, evidence: server.evidence }, snapshot)) return 'hold';
        const hints = prefillConfirmedSelection(directory, href, confirmed, reviewed, form, current);
        if (!hints) return 'hold';
        const answers = admitted.data;
        const retained = JSON.stringify({ reviewed, retainedAttempt, optIn: form.optIn ?? null,
            original: mapped.business, answers });
        if (!answers.email) {
            if (!answers.phone || !exactObservation(evidence, { outcome: 'new' })) return 'hold';
            return { kind: 'pending-identity', retained } as const;
        }

        const normalized = Object.entries({ ...answers, submission_attempt_id: retainedAttempt });
        // The current Dev Test core cannot admit the required origin field.
        // Preserve a complete candidate only for that specific profile gap.
        const selection = JSON.parse(JSON.parse(reviewed).originalSelection);
        if (selection.identity.environment === 'offline' && selection.websiteProfile) {
            const result = planWebsiteAgentSelection(href, confirmed, normalized, server);
            return typeof result === 'string' ? result : { kind: 'planned', retained, result } as const;
        }
        if (selection.identity.environment !== 'dev-test' || selection.websiteProfile ||
            !exactObservation(evidence, { outcome: 'new' })) return 'hold';
        const candidate = projectWebsiteAgent(normalized, retainedAttempt, selection, form, current, hints.display.agent);
        if (!candidate || !candidate.entries.some(([key]) => key === 'vpcs_current_base')) return 'hold';
        return { kind: 'pending-profile', retained, entries: candidate.entries } as const;
    } catch {
        return 'hold';
    }
}
