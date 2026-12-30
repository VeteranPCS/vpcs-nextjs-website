import 'server-only';
import { prefillConfirmedSelection } from './bindConfirmedSelection';
import { exactObservation } from './intakeReadback';
import { planSelectedAgentForm, type SelectedAgentEvidence } from './selectedAgentForm';
import { projectWebsiteAgent } from './websiteAgent';

type Card = Parameters<typeof prefillConfirmedSelection>;

/** Server-only selection candidate. Only href, confirmation and admitted answers
 * come from the visitor. The server retains the review and attempt together.
 * The existing atomic reservation remains mandatory before any submission. */
export function planWebsiteAgentSelection(
    href: string, confirmed: Card[2], callback: Parameters<typeof projectWebsiteAgent>[0],
    server: {
        directory: Card[0]; reviewed: string; retainedAttempt: string;
        form: Card[4]; current: Card[5]; evidence: SelectedAgentEvidence;
    },
) {
    try {
        const { directory, reviewed, retainedAttempt, form, current, evidence } = server;
        const context = { confirmed, form, current, evidence };
        if (!exactObservation(context, context)) return 'hold';
        const hints = prefillConfirmedSelection(directory, href, confirmed, reviewed, form, current);
        if (!hints) return 'hold';
        const { originalSelection } = JSON.parse(reviewed);
        const selection = JSON.parse(originalSelection);
        const candidate = projectWebsiteAgent(callback, retainedAttempt, selection, form, current, hints.display.agent);
        if (!candidate || candidate.originalSelection !== originalSelection) return 'hold';
        const plan = planSelectedAgentForm(candidate.entries, selection, form, current, evidence);
        if (plan.kind === 'duplicate') return 'duplicate';
        if (plan.kind !== 'plan' || plan.attempt !== 1 || plan.referral.route !== 'selected-agent') return 'hold';
        return {
            plan, reviewed, retainedBinding: JSON.stringify(plan.binding),
            callback: [...candidate.entries, ['submission_attempt_id', retainedAttempt] as const],
        } as const;
    } catch {
        return 'hold';
    }
}
