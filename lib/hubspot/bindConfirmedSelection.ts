import 'server-only';
import { isDeepStrictEqual, types } from 'node:util';
import { claimNativeAgent, claimNativeAgentReview, type ClaimIndex, type DurableClaimTransport } from './durableClaim';
import { confirmManualIntake } from './confirmSelectedAgent';
import { exactObservation, type CustomerExpectation } from './intakeReadback';
import type { NativeAgentReview, NativeSubmissionPin, NativeSubmissionReader } from './nativeSubmission';
import { prefillSelectedAgent, type planSelectedAgentForm, type SelectedAgentRequest } from './selectedAgentForm';

// Structural boundary of the public card confirmation and the private directory resolver.
type Choice = { alias: string; state: string; area: string };
type Resolve = (choice: Choice, targetVersion: string) => SelectedAgentRequest['binding'];
type Input = Parameters<typeof planSelectedAgentForm>;

function exactStrings(value: unknown, expected: Record<string, string>) {
    if (!value || typeof value !== 'object' || types.isProxy(value) ||
        ![Object.prototype, null].includes(Object.getPrototypeOf(value)) ||
        Reflect.ownKeys(value).length !== Object.keys(expected).length) return false;
    return matchesFields(value, expected);
}

function matchesFields(value: object, expected: Record<string, string>) {
    return Object.entries(expected).every(([key, text]) => {
        const field = Object.getOwnPropertyDescriptor(value, key);
        return typeof text === 'string' && text.length > 0 && field?.enumerable &&
            'value' in field && field.value === text;
    });
}

// The card resolver freezes a private binding with a serialization guard. Inspect
// its descriptor in place, without calling it or copying the binding into a DTO.
function matchesBinding(value: unknown, expected: SelectedAgentRequest['binding']) {
    if (exactStrings(value, expected)) return true;
    if (!value || typeof value !== 'object' || types.isProxy(value) ||
        Object.getPrototypeOf(value) !== Object.prototype || !Object.isFrozen(value) ||
        Reflect.ownKeys(value).length !== 3) return false;
    const guard = Object.getOwnPropertyDescriptor(value, 'toJSON');
    return !!guard && !guard.enumerable && !guard.configurable && !guard.writable &&
        'value' in guard && typeof guard.value === 'function' && !types.isProxy(guard.value) &&
        matchesFields(value, expected);
}

// Directory versions and private IDs are local to a portal. Verify the same
// server resolver that supplies the binding, before using either local ID.
export function matchesDirectory(resolve: Resolve, projection: Choice, selection: SelectedAgentRequest) {
    const { identity: { environment, account }, directoryVersion, binding } = selection;
    if (environment !== 'offline') {
        if (environment !== 'dev-test' || typeof resolve !== 'function' || types.isProxy(resolve)) return false;
        const check = Object.getOwnPropertyDescriptor(resolve, 'matchesTarget');
        if (!check || check.enumerable || typeof check.value !== 'function' || types.isProxy(check.value) ||
            Reflect.apply(check.value, resolve, [environment, account, directoryVersion]) !== true) return false;
    }
    return matchesBinding(resolve(projection, directoryVersion), { contact: binding.contact, areaId: binding.areaId });
}

function reviewedChoice(confirmed: Choice, reviewed: string) {
    if (typeof reviewed !== 'string') return null;
    const saved = JSON.parse(reviewed);
    const { choice, originalSelection } = saved;
    if (JSON.stringify(saved) !== reviewed || !isDeepStrictEqual(saved, { choice, originalSelection }) ||
        typeof originalSelection !== 'string') return null;

    const selection: SelectedAgentRequest = JSON.parse(originalSelection);
    const { alias, state, area } = choice;
    const projection = Object.freeze({ alias, state, area });
    if (!exactStrings(choice, projection) || !exactStrings(confirmed, projection) ||
        state !== selection.state || typeof selection.directoryVersion !== 'string' ||
        !selection.directoryVersion || JSON.stringify(selection) !== originalSelection) return null;
    return { selection, projection, originalSelection };
}

type Directory = {
    snapshot: {
        targetVersion: string;
        confirmAgentCard(href: string, confirmed: Choice, version: string): Choice & { displayName: string; imageUrl: string };
    };
    resolverForCard(href: string): Resolve;
};

function checkOriginalCard(
    directory: Directory, href: string, confirmed: Choice, reviewed: string, form: Input[2], current: Input[3],
) {
    try {
        const review = reviewedChoice(confirmed, reviewed);
        if (!review || typeof href !== 'string' || !href) return null;
        const { projection, selection } = review;
        const { directoryVersion } = selection;
        const snapshot = directory.snapshot;
        if (snapshot.targetVersion !== directoryVersion) return null;
        const card = snapshot.confirmAgentCard(href, projection, directoryVersion);
        if (!card || types.isProxy(card)) return null;
        const displayName = Object.getOwnPropertyDescriptor(card, 'displayName')?.value;
        const imageUrl = Object.getOwnPropertyDescriptor(card, 'imageUrl')?.value;
        if (!exactStrings(card, { ...projection, displayName, imageUrl })) return null;
        if (!matchesDirectory(directory.resolverForCard(href), projection, selection)) return null;
        const hints = prefillSelectedAgent(selection, form, current, displayName);
        return hints ? { hints, selection } : null;
    } catch {
        return null;
    }
}

/** Public prefill only. The trusted snapshot checks the same card link for display and resolution. */
export function prefillConfirmedSelection(...args: Parameters<typeof checkOriginalCard>) {
    return checkOriginalCard(...args)?.hints ?? null;
}

/** Original card evidence is private server state, retained at eligible review.
 * The active directory may no longer contain this card at submission. */
function cardReceipt(reviewed: string, selected: SelectedAgentRequest) {
    if (selected.identity.environment !== 'dev-test' || selected.state !== 'CO' ||
        !selected.regionalOwner || !selected.transaction) return null;
    return JSON.stringify({
        source: 'independent-server', status: 'eligible', reviewed,
        target: { environment: selected.identity.environment, account: selected.identity.account },
        directoryVersion: selected.directoryVersion, binding: selected.binding,
    });
}

export function attestConfirmedAgentCard(...args: Parameters<typeof checkOriginalCard>) {
    const card = checkOriginalCard(...args);
    return card ? cardReceipt(args[3], card.selection) : null;
}

function matchesReviewedCard(
    confirmed: Choice, reviewed: string, attestation: string | null,
    intent: NonNullable<Parameters<typeof confirmManualIntake>[2]>['intent'],
) {
    const review = reviewedChoice(confirmed, reviewed);
    return !!review && !!attestation && attestation === cardReceipt(reviewed, review.selection) &&
        exactObservation(intent, intent) && (intent.kind === 'withdrawal' || intent.kind === 'outside-coverage') &&
        intent.accepted.originalSelection === review.originalSelection;
}

/** Explicit ineligibility only. Never infer withdrawal from a failed resolution or claim.
 * Both reviewed and attestation must come from independent server storage. The native
 * gate rechecks the exact selection, eligibility proof and receipt before shared custody.
 */
export async function bindConfirmedAgentReview(
    confirmed: Choice, reviewed: string, attestation: string | null,
    config: ClaimIndex | null, transport: DurableClaimTransport, timeoutMs: number,
    reader: NativeSubmissionReader, pin: NativeSubmissionPin, customer: CustomerExpectation,
    intent: NativeAgentReview,
) {
    try {
        if (!matchesReviewedCard(confirmed, reviewed, attestation, intent)) return 'hold';
        return await claimNativeAgentReview(config, transport, timeoutMs, reader, pin, customer, intent);
    } catch {
        return 'hold';
    }
}

export function confirmReviewedAgentIntake(
    confirmed: Choice, reviewed: string, attestation: string | null,
    ...args: Parameters<typeof confirmManualIntake>
) {
    try {
        const expected = args[2];
        if (!expected || !exactObservation(expected, expected) ||
            !matchesReviewedCard(confirmed, reviewed, attestation, expected.intent)) return 'hold';
        return confirmManualIntake(...args);
    } catch {
        return 'hold';
    }
}

/**
 * Server only. The confirmed choice and form entries are untrusted. At review the server
 * independently retains JSON.stringify({ choice, originalSelection }) with the exact
 * serialized private request. Never rebuild that snapshot from the submit callback.
 * The current resolver verifies the directory target and coverage. The native gate verifies
 * the transaction, assignment, Customer, form and submission before any reservation.
 */
export async function bindConfirmedSelection(
    confirmed: Choice,
    reviewed: string,
    resolve: Resolve,
    config: ClaimIndex | null,
    transport: DurableClaimTransport,
    timeoutMs: number,
    reader: NativeSubmissionReader,
    pin: NativeSubmissionPin,
    customer: CustomerExpectation,
    entries: Input[0],
    form: Input[2],
    current: Input[3],
    evidence: Input[4],
) {
    try {
        if (!pin || types.isProxy(pin)) return 'hold';
        const review = reviewedChoice(confirmed, reviewed);
        if (!review || Object.getOwnPropertyDescriptor(pin, 'originalSelection')?.value !== review.originalSelection) {
            return 'hold';
        }
        const { selection, projection } = review;
        if (!matchesDirectory(resolve, projection, selection)) return 'hold';
        return await claimNativeAgent(config, transport, timeoutMs, reader, pin, customer,
            entries, selection, form, current, evidence);
    } catch {
        return 'hold';
    }
}
