import 'server-only';
import { isDeepStrictEqual, types } from 'node:util';
import { matchesSelectedAcceptance, rebuildManualClaim, type AcceptedSubmission, type ManualClaimIntent } from './claimSelectedAgent';
import { matchesSelectedCustomer, type CustomerExpectation } from './intakeReadback';
import { preflightLender } from './lenderIntake';
import { planManualIntake } from './manualIntake';
import { planSelectedAgentForm } from './selectedAgentForm';

type Lookup = Readonly<{
    requestId: string;
    submissionKey: string;
    target: AcceptedSubmission['binding']['identity'];
}>;

// Server-side correlation and resolution snapshots, never reconstructed from the candidate.
export type NativeSubmissionPin = Lookup & Readonly<{
    originalSelection: string;
    retainedBinding: string;
    customerBinding: string;
}>;

export type NativeManualIntent = Extract<ManualClaimIntent, { kind: 'manual' }>;
export type NativeManualPin = NativeSubmissionPin & Readonly<{
    originalSelection: 'null';
    // Independently retained JSON.stringify({ submissionKey, accepted }) at original acceptance.
    retainedAcceptance: string;
}>;

// Normalized reader contract, not provider field names. Complete means the reader checked
// all matches for the request AND reverse uniqueness of the original submission.
export interface NativeSubmissionReader {
    readOriginal(lookup: Lookup, purpose?: 'agent-review'): Promise<{
        source: 'native-submission';
        coverage: 'complete';
        matches: readonly (Lookup & {
            status: 'accepted';
            originalSelection: string;
            entries: readonly (readonly [string, string])[];
            optIn: boolean | null;
            receivedAt?: string; // Required for explicit matching and both lender choices.
            submittedAt?: number; // Exact matching v1 timestamp for a pinned Colorado review only.
        })[];
    }>;
}

// Reject hidden conflicts, getters and sparse pairs before parsing or cloning.
function data(value: unknown): boolean {
    if (value === null || typeof value !== 'object') return typeof value !== 'function';
    if (types.isProxy(value)) return false;
    const array = Array.isArray(value);
    if (Object.getPrototypeOf(value) !== (array ? Array.prototype : Object.prototype)) return false;
    const keys = Reflect.ownKeys(value);
    if (array && keys.length !== value.length + 1) return false;
    return keys.every((key, i) => {
        if (typeof key !== 'string') return false;
        if (array && key === 'length') return true;
        const field = Object.getOwnPropertyDescriptor(value, key);
        return (!array || key === String(i)) && field?.enumerable && 'value' in field && data(field.value);
    });
}

function validSubmissionKey(submissionKey: string) {
    return typeof submissionKey === 'string' && /^[^\s\u2800\p{Cc}\p{Cf}\p{Cs}\p{Default_Ignorable_Code_Point}]+$/u.test(submissionKey);
}

async function readRow(
    reader: NativeSubmissionReader, lookup: Lookup, originalSelection: string, optIn: boolean | null,
    receivedAt?: string, submittedAt?: number,
) {
    // The reader returns the matching conversion's original time. Never supply
    // the expected timestamp to it or substitute the search window for equality.
    const result = submittedAt === undefined
        ? await reader.readOriginal(structuredClone(lookup))
        : await reader.readOriginal(structuredClone(lookup), 'agent-review');
    if (!data(result)) return null;
    const row = result.matches[0];
    if (!row || !isDeepStrictEqual(result, {
        source: 'native-submission', coverage: 'complete',
        matches: [{ ...lookup, status: 'accepted', originalSelection, entries: row.entries, optIn,
            ...(receivedAt !== undefined && { receivedAt }),
            ...(submittedAt !== undefined && { submittedAt }) }],
    })) return null;
    return structuredClone(row);
}

/** Server-only evidence acquisition. This neither reserves a request nor confirms a Deal.
 * Pass the receipt to claimSelectedAgent with the same independently supplied inputs.
 */
export async function readNativeSubmission(
    reader: NativeSubmissionReader,
    pin: NativeSubmissionPin,
    customer: CustomerExpectation,
    ...input: Parameters<typeof planSelectedAgentForm>
): Promise<AcceptedSubmission | 'hold'> {
    try {
        const supplied = { pin, customer, input };
        if (!data(supplied)) return 'hold';
        const before = structuredClone(supplied);
        const [, selection, form, current, evidence] = before.input;
        const { submissionKey, originalSelection, retainedBinding, customerBinding } = before.pin;
        const lookup = { requestId: selection.requestId, target: selection.identity, submissionKey };
        if (!validSubmissionKey(submissionKey) ||
            evidence.outcome !== 'new' || originalSelection !== JSON.stringify(selection) ||
            !isDeepStrictEqual(before.pin, { ...lookup, originalSelection, retainedBinding, customerBinding })) return 'hold';

        const candidate = planSelectedAgentForm(...before.input);
        if (candidate.kind !== 'plan' || !matchesSelectedCustomer(candidate, before.customer, customerBinding)) return 'hold';
        const saved = JSON.parse(retainedBinding);
        if (JSON.stringify(saved) !== retainedBinding || !isDeepStrictEqual(saved, candidate.binding)) return 'hold';

        const row = await readRow(reader, lookup, originalSelection, saved.optIn);
        if (!row || !data(supplied) || !isDeepStrictEqual(before, supplied)) return 'hold';

        const observed = planSelectedAgentForm(row.entries, selection, form, current, evidence);
        if (observed.kind !== 'plan' || !isDeepStrictEqual(observed, candidate)) return 'hold';
        const receipt: AcceptedSubmission = Object.freeze({
            source: 'independent-server', status: 'accepted', matches: 1,
            originalSelection: row.originalSelection, binding: observed.binding, customerBinding,
        });
        return matchesSelectedAcceptance(receipt, originalSelection, saved, customerBinding) ? receipt : 'hold';
    } catch {
        return 'hold';
    }
}

export type NativeAgentReview = Exclude<ManualClaimIntent, { kind: 'manual' }>;

/** The retained review history is independent of the native row. Both must reconstruct
 * the same queue claim. Keep checking the original inputs across custody awaits.
 */
export async function readNativeAgentReview(
    reader: NativeSubmissionReader, pin: NativeSubmissionPin, customer: CustomerExpectation, intent: NativeAgentReview,
) {
    return readQueue(reader, pin, customer, intent, false);
}

export function readNativeManualIntake(
    reader: NativeSubmissionReader, pin: NativeManualPin, customer: CustomerExpectation, intent: NativeManualIntent,
) {
    return readQueue(reader, pin, customer, intent, true);
}

async function readQueue(
    reader: NativeSubmissionReader, pin: NativeSubmissionPin, customer: CustomerExpectation,
    intent: ManualClaimIntent, matching: boolean,
) {
    const supplied = { pin, customer, intent };
    if (!data(supplied)) return null;
    const before = structuredClone(supplied);
    const review = before.intent;
    if (matching ? review.kind !== 'manual' : review.kind !== 'withdrawal' && review.kind !== 'outside-coverage') return null;
    const rebuilt = rebuildManualClaim(review, before.customer);
    if (!rebuilt || rebuilt.plan.kind !== (matching ? 'manual' : 'plan')) return null;
    const { binding } = rebuilt.plan;
    const { submissionKey, retainedBinding } = before.pin;
    const lookup = { requestId: binding.requestId, target: binding.identity, submissionKey };
    const { customerBinding } = review.accepted;
    const originalSelection = review.kind === 'manual' ? 'null' : review.accepted.originalSelection;
    const timing = matching ? { retainedAcceptance: JSON.stringify({ submissionKey, accepted: review.accepted }) } : {};
    if (!validSubmissionKey(submissionKey) || !isDeepStrictEqual(before.pin, {
        ...lookup, retainedBinding, originalSelection, customerBinding, ...timing,
    })) return null;
    const saved = JSON.parse(retainedBinding);
    if (JSON.stringify(saved) !== retainedBinding || !isDeepStrictEqual(saved, binding)) return null;

    const current = () => data(supplied) && isDeepStrictEqual(before, supplied);
    const row = await readRow(reader, lookup, originalSelection, binding.optIn,
        matching ? review.accepted.receivedAt : undefined, rebuilt.requiredSubmittedAt);
    if (!row || !current()) return null;
    const [, envelope, latest, evidence, receipt, calendar, profile] = rebuilt.original;
    const observed = planManualIntake(row.entries, envelope, latest, evidence, receipt, calendar, profile);
    return isDeepStrictEqual(observed, rebuilt.plan) ? current : null;
}

// Original selection is JSON.stringify(normalized.choice), including explicit matching.
// Retain the original acceptance, ownership and calendar independently at admission.
export type NativeLenderPin = NativeSubmissionPin & Readonly<{ retainedAcceptance: string }>;

export async function readNativeLenderIntake(
    reader: NativeSubmissionReader, pin: NativeLenderPin, candidate: unknown, server: unknown,
) {
    const supplied = { pin, candidate, server };
    if (!data(supplied)) return null;
    const before = structuredClone(supplied);
    const checked = preflightLender(before.candidate, before.server);
    if (!checked) return null;
    const { normalized, context, accepted } = checked;
    const { requestId, target, choice, fields, state, optIn } = normalized;
    const { submissionKey } = before.pin;
    const lookup = { requestId, target, submissionKey };
    const originalSelection = JSON.stringify(choice);
    if (!validSubmissionKey(submissionKey) || !isDeepStrictEqual(before.pin, {
        ...lookup, originalSelection, customerBinding: accepted.customerBinding, retainedBinding: accepted.original,
        retainedAcceptance: JSON.stringify({
            submissionKey, accepted: context.acceptance, ownership: context.ownership, calendar: context.calendar,
        }),
    })) return null;

    const current = () => data(supplied) && isDeepStrictEqual(supplied, before);
    const row = await readRow(reader, lookup, originalSelection, optIn, accepted.receivedAt);
    if (!row || !current() || !Array.isArray(row.entries)) return null;
    // Reader pairs use normalized LenderRequest names, never guessed provider properties.
    // An absent phone normalizes to null. Compare every pair without collapsing duplicates.
    const answers = Object.entries({ ...fields, state }).filter(([, value]) => value !== null);
    if (answers.length !== row.entries.length ||
        !answers.every(pair => row.entries.some(actual => isDeepStrictEqual(actual, pair)))) return null;
    return current;
}
