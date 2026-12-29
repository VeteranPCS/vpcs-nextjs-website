import 'server-only';
import { claimLenderIntake, type LenderRequest } from './lenderIntake';
import { exactObservation, type CustomerExpectation } from './intakeReadback';
import type { planSelectedAgentForm } from './selectedAgentForm';
import { types } from 'node:util';
import {
    claimManualIntake, claimSelectedAgent, claimIneligibleAgent, claimOutsideCoverageAgent, type SelectedAgentClaimStore,
} from './claimSelectedAgent';
import {
    readNativeLenderIntake, type NativeLenderPin,
    readNativeManualIntake, type NativeManualIntent, type NativeManualPin,
    readNativeSubmission, readNativeAgentReview, type NativeAgentReview, type NativeSubmissionPin, type NativeSubmissionReader,
} from './nativeSubmission';

// No default mapping. These are server attestations, not HubSpot property names.
// A dedicated request object must be approved independently of the Deal writer.
export type ClaimIndex = Readonly<{
    environment: string;
    account: string;
    objectType: string;
    requestProperty: string;
    evidenceProperty: string;
    revision: string;
}>;

type Lookup = Readonly<{ index: ClaimIndex; requestId: string }>;
// Independent, permanent custody by unmodified request ID. No leases or replacement.
// Only the winning insert returns its exact marker. Read must be strongly consistent.
export interface AttemptCustody {
    createOnce(requestId: string, evidence: string): Promise<string | null>;
    readMarker(requestId: string): Promise<{ coverage: 'complete'; records: readonly string[] }>;
}

export interface DurableClaimTransport {
    custody: AttemptCustody;
    // Fresh metadata and policy evidence from the independently configured target.
    inspect(): Promise<ClaimIndex & {
        purpose: 'dedicated-request-claims';
        unique: true;
        writable: true;
        immutable: true;
    }>;
    // Atomic create only. Return the exact evidence string only on positive insertion.
    // A bounded transport must report conflicts as null and reject on lost replies.
    create(lookup: Lookup, evidence: string): Promise<string | null>;
    // Lookup by the same unique request property, never by holder or native key.
    read(lookup: Lookup): Promise<Lookup & { coverage: 'complete'; records: readonly string[] }>;
}

// Compare the small normalized transport envelopes without accepting hidden fields or accessors.
function exact(actual: unknown, expected: unknown): boolean {
    if (!expected || typeof expected !== 'object') return Object.is(actual, expected);
    if (!actual || typeof actual !== 'object' || types.isProxy(actual) ||
        Object.getPrototypeOf(actual) !== Object.getPrototypeOf(expected) ||
        Array.isArray(actual) !== Array.isArray(expected)) return false;
    const keys = Reflect.ownKeys(expected);
    return Reflect.ownKeys(actual).length === keys.length && keys.every(key => {
        const field = Object.getOwnPropertyDescriptor(actual, key);
        return field && 'value' in field && field.enumerable === !(Array.isArray(expected) && key === 'length') &&
            exact(field.value, Reflect.get(expected, key));
    });
}

function pinIndex(config: ClaimIndex | null): ClaimIndex | null {
    if (!config || types.isProxy(config)) return null;
    const keys = ['environment', 'account', 'objectType', 'requestProperty', 'evidenceProperty', 'revision'] as const;
    const index = Object.fromEntries(keys.map(key => [key, Object.getOwnPropertyDescriptor(config, key)?.value])) as ClaimIndex;
    if (keys.some(key => typeof index[key] !== 'string' ||
        !/^[a-zA-Z0-9_-]+$/.test(index[key])) || !exact(config, index) ||
        index.requestProperty.toLowerCase() === index.evidenceProperty.toLowerCase()) return null;
    return Object.freeze(index);
}

// Copy only the fixed server pin shape. Never invoke a getter or clone an unvalidated object.
function snapshotPin(pin: NativeSubmissionPin, withAcceptance = false): NativeSubmissionPin | null {
    if (!pin || types.isProxy(pin)) return null;
    const target = Object.getOwnPropertyDescriptor(pin, 'target')?.value;
    if (!target || typeof target !== 'object' || types.isProxy(target)) return null;
    function text(source: object, key: string): string {
        const value = Object.getOwnPropertyDescriptor(source, key)?.value;
        if (typeof value !== 'string' || !value) throw new TypeError('Invalid native pin');
        return value;
    }
    const copy = Object.freeze({
        requestId: text(pin, 'requestId'), submissionKey: text(pin, 'submissionKey'),
        originalSelection: text(pin, 'originalSelection'), retainedBinding: text(pin, 'retainedBinding'),
        customerBinding: text(pin, 'customerBinding'),
        ...(withAcceptance && { retainedAcceptance: text(pin, 'retainedAcceptance') }),
        target: Object.freeze({
            environment: text(target, 'environment'), account: text(target, 'account'),
            form: text(target, 'form'), revision: text(target, 'revision'),
        }),
    });
    return exact(pin, copy) ? copy : null;
}

/** First selected-Agent request only. The native reader owns one-to-one correlation.
 * A previous marker permits reconciliation only, even if the remote row is absent.
 * Reconciliation never turns a missing acknowledgment into a grant. No Deal writes.
 */
export async function claimNativeAgent(
    config: ClaimIndex | null,
    transport: DurableClaimTransport,
    timeoutMs: number,
    reader: NativeSubmissionReader,
    pin: NativeSubmissionPin,
    customer: CustomerExpectation,
    ...input: Parameters<typeof planSelectedAgentForm>
) {
    try {
        const index = pinIndex(config);
        const native = snapshotPin(pin);
        if (!index || !native || index.environment !== native.target.environment ||
            index.account !== native.target.account) return 'hold';
        // Keep the same admission inputs through each custody await. Once observed,
        // drift cannot be undone by restoring the owner or customer later in this attempt.
        const supplied = { customer, input };
        if (!exactObservation(supplied, supplied)) return 'hold';
        const admitted = structuredClone(supplied);
        let intact = true;
        const current = () => {
            intact &&= exact(config, index) && exact(pin, native) && exactObservation(supplied, admitted);
            return intact;
        };
        const receipt = await readNativeSubmission(reader, native, customer, ...input);
        if (receipt === 'hold' || !current()) return 'hold';
        const store = await verifiedStore(index, native, transport, timeoutMs, current);
        if (!store || !current()) return 'hold';
        const result = await claimSelectedAgent(store, timeoutMs, receipt, customer, ...input);
        return current() ? result : 'hold';
    } catch {
        return 'hold';
    }
}

/** Independent review proof is required in addition to the complete original native submission. */
export async function claimNativeAgentReview(
    config: ClaimIndex | null,
    transport: DurableClaimTransport,
    timeoutMs: number,
    reader: NativeSubmissionReader,
    pin: NativeSubmissionPin,
    customer: CustomerExpectation,
    intent: NativeAgentReview,
) {
    try {
        const index = pinIndex(config);
        const native = snapshotPin(pin);
        if (!index || !native || index.environment !== native.target.environment ||
            index.account !== native.target.account) return 'hold';
        const unchanged = await readNativeAgentReview(reader, native, customer, intent);
        if (!unchanged) return 'hold';
        const current = () => exact(config, index) && exact(pin, native) && unchanged();
        if (!current()) return 'hold';
        const store = await verifiedStore(index, native, transport, timeoutMs, current);
        if (!store || !current()) return 'hold';
        const result = intent.kind === 'withdrawal'
            ? await claimIneligibleAgent(store, timeoutMs, intent.accepted, customer, ...intent.input)
            : await claimOutsideCoverageAgent(store, timeoutMs, intent.accepted, customer, ...intent.input);
        return current() ? result : 'hold';
    } catch {
        return 'hold';
    }
}

/** Explicit state-only matching, with no selected partner or eligibility history. */
export async function claimNativeManualIntake(
    config: ClaimIndex | null, transport: DurableClaimTransport, timeoutMs: number,
    reader: NativeSubmissionReader, pin: NativeManualPin, customer: CustomerExpectation, intent: NativeManualIntent,
) {
    try {
        const index = pinIndex(config);
        const native = snapshotPin(pin, true);
        if (!index || !native || native.originalSelection !== 'null' ||
            index.environment !== native.target.environment || index.account !== native.target.account) return 'hold';
        const unchanged = await readNativeManualIntake(reader, pin, customer, intent);
        if (!unchanged) return 'hold';
        const current = () => exact(config, index) && exact(pin, native) && unchanged();
        if (!current()) return 'hold';
        const store = await verifiedStore(index, native, transport, timeoutMs, current);
        if (!store || !current()) return 'hold';
        const result = await claimManualIntake(store, timeoutMs, intent.accepted, customer, ...intent.input);
        return current() ? result : 'hold';
    } catch {
        return 'hold';
    }
}

/** One lender proposal at most, sharing the bare request key with all Agent routes. */
export async function claimNativeLenderIntake(
    config: ClaimIndex | null, transport: DurableClaimTransport, timeoutMs: number,
    reader: NativeSubmissionReader, pin: NativeLenderPin, candidate: LenderRequest, server: unknown,
) {
    try {
        const index = pinIndex(config);
        const native = snapshotPin(pin, true);
        if (!index || !native || index.environment !== native.target.environment ||
            index.account !== native.target.account) return 'hold';
        const unchanged = await readNativeLenderIntake(reader, pin, candidate, server);
        if (!unchanged) return 'hold';
        const current = () => exact(config, index) && exact(pin, native) && unchanged();
        if (!current()) return 'hold';
        const store = await verifiedStore(index, native, transport, timeoutMs, current);
        if (!store || !current()) return 'hold';
        const result = await claimLenderIntake(store, timeoutMs, candidate, server);
        return current() ? result : 'hold';
    } catch {
        return 'hold';
    }
}

async function verifiedStore(
    index: ClaimIndex, native: NativeSubmissionPin, transport: DurableClaimTransport,
    timeoutMs: number, current: () => boolean,
) {
    const { requestId } = native;
    const attestation = { ...index, purpose: 'dedicated-request-claims', unique: true, writable: true, immutable: true };
    if (!exact(await transport.inspect(), attestation) || !current()) return null;

    const custody = transport.custody;
    const deadline = performance.now() + timeoutMs;
    const store: SelectedAgentClaimStore = {
        async createIfAbsent(key, claim) {
            if (key !== requestId || !current()) return { status: 'uncertain' };
            const lookup = Object.freeze({ index, requestId });
            const evidence = JSON.stringify({ index, native, claim });
            const prior = await custody.readMarker(key);
            if (!current()) return { status: 'uncertain' };
            let won = false;
            let marker = prior;
            if (exact(prior, { coverage: 'complete', records: [] })) {
                if (performance.now() >= deadline) return { status: 'uncertain' };
                try {
                    won = await custody.createOnce(key, evidence) === evidence;
                } catch {
                    // A lost marker acknowledgement permits reconciliation only.
                }
                if (!current()) return { status: 'uncertain' };
                marker = await custody.readMarker(key);
            }
            if (!current()) return { status: 'uncertain' };
            // Only the original holder can use a positive create-once acknowledgement.
            // A fresh process can compare the recorded holder but never adopt it.
            const records = Object.getOwnPropertyDescriptor(marker, 'records')?.value;
            const saved = records && Object.getOwnPropertyDescriptor(records, '0')?.value;
            if (typeof saved !== 'string' || !exact(marker, { coverage: 'complete', records: [saved] })) {
                return { status: 'uncertain' };
            }
            const holderId = JSON.parse(saved)?.claim?.holderId;
            if (typeof holderId !== 'string' || !holderId ||
                saved !== JSON.stringify({ index, native, claim: { ...claim, holderId } })) return { status: 'uncertain' };
            if (!won || saved !== evidence) {
                const previous = await transport.read(lookup);
                return current() && exact(previous, { ...lookup, coverage: 'complete', records: [saved] })
                    ? { status: 'exists' } : { status: 'uncertain' };
            }
            if (performance.now() >= deadline || !current()) return { status: 'uncertain' };
            let inserted = false;
            try {
                inserted = await transport.create(lookup, evidence) === evidence;
            } catch {
                // The insertion may have committed. Read once, never repeat it.
            }
            const unchanged = current();
            const observed = await transport.read(lookup);
            if (!unchanged || !current() || !exact(observed, { ...lookup, coverage: 'complete', records: [evidence] }) ||
                !exact(await transport.inspect(), attestation) || !current()) return { status: 'uncertain' };
            return inserted ? { status: 'created', requestId, claim } : { status: 'exists' };
        },
    };
    return store;
}
