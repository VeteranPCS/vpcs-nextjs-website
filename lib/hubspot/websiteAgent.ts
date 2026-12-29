import 'server-only';
import { z } from 'zod';
import { location, notes, sources } from './websiteAgentFields';
import { mapAgentCallback, uniqueCallbackFields } from './customerCallback';
import { planAgentForm, type WebsiteMatchingEnvelope } from './agentForm';
import { agentPhone } from './intake';
import { exactObservation } from './intakeReadback';
import type { NativeSubmissionPin } from './nativeSubmission';
import { planSelectedAgentForm, prefillSelectedAgent } from './selectedAgentForm';

const website = z.strictObject({
    firstName: z.string(), lastName: z.string(), email: z.string(), phone: agentPhone,
    state: z.string(), destinationBase: location.optional(), currentBase: location.optional(),
    howDidYouHear: z.string().optional(), tellusMore: notes.optional(), additionalComments: notes.optional(),
});

type Context = Parameters<typeof prefillSelectedAgent>;

type Callback = readonly (readonly [string, unknown])[];

function admittedAnswers(callback: Callback, retainedAttempt: string) {
    if (!Array.isArray(callback) || !exactObservation(callback, callback) || Reflect.ownKeys(callback).length !== callback.length + 1 ||
        !Array.from(callback).every(pair => Array.isArray(pair) && pair.length === 2 &&
            Reflect.ownKeys(pair).length === 3 && typeof pair[0] === 'string')) return null;
    const mapped = mapAgentCallback(callback, retainedAttempt);
    if (!mapped || mapped.business.some(([key]) => !Object.prototype.hasOwnProperty.call(website.shape, key))) return null;
    const parsed = website.safeParse(uniqueCallbackFields(mapped.business));
    if (!parsed.success) return null;
    const value = parsed.data;
    const source = value.howDidYouHear && sources.get(value.howDidYouHear);
    if (value.howDidYouHear && !source) return null;

    const core = Object.entries({
        firstname: value.firstName, lastname: value.lastName, email: value.email,
        ...(value.phone && { mobilephone: value.phone }),
        ...(value.destinationBase && { vpcs_destination_base: value.destinationBase }),
    });
    const extra = {
        ...(value.currentBase && { vpcs_current_base: value.currentBase }),
        ...(source && { vpcs_how_heard: source }),
        ...(value.tellusMore && { vpcs_how_heard_details: value.tellusMore }),
        ...(value.additionalComments && { vpcs_additional_comments: value.additionalComments }),
    };
    return { state: value.state, core, extra };
}

/** Matching intent must come from a separately verified server envelope, never a missing card. */
export function projectWebsiteMatchingAgent(
    callback: Callback, retainedAttempt: string, envelope: WebsiteMatchingEnvelope,
) {
    if (!envelope || !exactObservation(envelope, envelope) || !envelope.websiteProfile) return null;
    const answers = admittedAnswers(callback, retainedAttempt);
    if (!answers || answers.state !== envelope.state) return null;
    const plan = planAgentForm([
        ...answers.core, ...Object.entries(answers.extra),
        ['vpcs_destination_state', answers.state.toLowerCase()],
        ['vpcs_customer_intake_bucket', envelope.bucket],
    ], envelope, null, { outcome: 'new' });
    if (plan.kind !== 'manual' || plan.binding.websiteProfile?.kind !== 'offline-matching-website') return null;
    return {
        entries: Object.entries(plan.binding.fields).filter(([key, text]) => key !== 'mobilephone' || text !== ''),
        originalSelection: 'null' as const, retainedBinding: JSON.stringify(plan.binding),
    };
}

/** Already-admitted website callback only. The server supplies the attempt and fresh prefill context.
 * Keep the serialized binding server-side. This candidate grants no authority to submit or claim.
 */
export function projectWebsiteAgent(
    callback: readonly (readonly [string, unknown])[], retainedAttempt: string, ...context: Context
) {
    const answers = admittedAnswers(callback, retainedAttempt);
    if (!answers) return null;
    const [selection, form, current, name] = context;
    if (typeof name !== 'string') return null;
    const prefill = prefillSelectedAgent(...context);
    if (!prefill || answers.state !== selection.state) return null;
    const plan = planSelectedAgentForm([...answers.core, ...prefill.fields], selection, form, current, { outcome: 'new' });
    if (plan.kind !== 'plan') return null;
    const fields = { ...plan.binding.fields, ...answers.extra };
    const entries = Object.entries(fields).filter(([key, text]) => key !== 'mobilephone' || text !== '');
    return {
        entries, originalSelection: JSON.stringify(selection),
        retainedBinding: JSON.stringify({ ...plan.binding, fields }),
    };
}

/** Compare a fresh projection with the independently retained original and complete native snapshot.
 * Exact candidate comparison only. No receipt is issued and the core reader remains strict.
 */
export function matchesWebsiteAgentSubmission(
    pin: Pick<NativeSubmissionPin, 'requestId' | 'target' | 'submissionKey' | 'originalSelection' | 'retainedBinding'>,
    observed: unknown, ...input: Parameters<typeof projectWebsiteAgent>
) {
    const candidate = projectWebsiteAgent(...input);
    if (!candidate || !pin || !exactObservation(pin, pin) ||
        typeof pin.submissionKey !== 'string' ||
        !/^[^\s\u2800\p{Cc}\p{Cf}\p{Cs}\p{Default_Ignorable_Code_Point}]+$/u.test(pin.submissionKey)) return false;
    const [, , selection, form] = input;
    const lookup = { requestId: selection.requestId, target: selection.identity, submissionKey: pin.submissionKey };
    const { originalSelection, retainedBinding, entries } = candidate;
    if (!exactObservation(pin, { ...lookup, originalSelection, retainedBinding: pin.retainedBinding }) ||
        !exactObservation(observed, observed)) return false;
    try {
        const saved = JSON.parse(pin.retainedBinding);
        if (JSON.stringify(saved) !== pin.retainedBinding || !exactObservation(saved, JSON.parse(retainedBinding))) return false;
    } catch {
        return false;
    }
    const pairs = (observed as { matches?: { entries?: unknown }[] } | null)?.matches?.[0]?.entries;
    if (!Array.isArray(pairs) || pairs.length !== entries.length ||
        Reflect.ownKeys(pairs).length !== pairs.length + 1 ||
        !entries.every(entry => Array.prototype.some.call(pairs, (pair: unknown) => exactObservation(pair, entry)))) return false;
    return exactObservation(observed, {
        source: 'native-submission', coverage: 'complete',
        matches: [{ ...lookup, status: 'accepted', originalSelection, entries: [...pairs], optIn: form.optIn ?? null }],
    });
}
