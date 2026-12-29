import 'server-only';
import { randomUUID } from 'node:crypto';
import { types } from 'node:util';
import {
    initialAgentLifecycle, matchesCustomerBinding, matchesSelectedCustomer, type CustomerExpectation,
} from './intakeReadback';
import { decideAgentAttempt } from './attemptDecision';
import { planManualIntake, type CompanyCalendar, type ManualReceipt } from './manualIntake';
import {
    exactReceiptMillis, outsideCoverageContext, planSelectedAgentForm, withdrawnAgentContext, type OutsideCoverageEvidence,
    type OutsideCoverageReview,
} from './selectedAgentForm';

export type SelectedAgentClaim = Readonly<{
    holderId: string;
    customerBinding?: string;
    originalSelection: string;
    retained: string;
}>;

/** Trusted server provider. Atomically insert once, keyed solely by requestId.
 * Only the inserting call can receive 'created', with the exact persisted evidence.
 * Existing claims survive restarts and uncertainty. Never expire, replace or regrant.
 */
export interface SelectedAgentClaimStore {
    createIfAbsent(requestId: string, claim: SelectedAgentClaim): Promise<
        | { status: 'created'; requestId: string; claim: SelectedAgentClaim }
        | { status: 'exists' | 'uncertain' }
    >;
}

/** The server must independently resolve exactly one original accepted submission.
 * Never construct this evidence from browser entries or the candidate plan.
 */
type AcceptedFields = Readonly<{
    source: 'independent-server';
    status: 'accepted';
    matches: 1;
    binding: Extract<ReturnType<typeof planSelectedAgentForm>, { kind: 'plan' }>['binding'];
}>;

/** Exact JSON.stringify snapshot of the server selection independently retained at acceptance. */
export type AcceptedSubmission = AcceptedFields & Readonly<{
    originalSelection: string;
    // Independently pinned after native acceptance, before the Deal claim.
    customerBinding: string;
}>;

export function matchesSelectedAcceptance(
    receipt: AcceptedSubmission | null | undefined,
    originalSelection: string,
    binding: AcceptedSubmission['binding'],
    customerBinding: string,
) {
    const expected: AcceptedSubmission = {
        source: 'independent-server', status: 'accepted', matches: 1, originalSelection, binding, customerBinding,
    };
    return matchesReceipt(receipt, expected);
}

// Walk only the expected keys. Receipt values must be ordinary data,
// including when frozen, and must never be obtained by invoking a getter.
function matchesReceipt(actual: unknown, expected: unknown): boolean {
    if (expected === null || typeof expected !== 'object') return Object.is(actual, expected);
    if (!actual || typeof actual !== 'object' || types.isProxy(actual) ||
        Array.isArray(actual) !== Array.isArray(expected) ||
        Object.getPrototypeOf(actual) !== (Array.isArray(actual) ? Array.prototype : Object.prototype)) return false;

    const keys = Reflect.ownKeys(expected);
    // Array own keys must be 0..length-1 followed by length. JSON drops all other properties.
    if (Array.isArray(expected) && (keys.length !== expected.length + 1 ||
        keys.some((key, index) => key !== (index === expected.length ? 'length' : String(index))))) return false;
    return Reflect.ownKeys(actual).length === keys.length && keys.every(key => {
        const field = Object.getOwnPropertyDescriptor(actual, key);
        return typeof key === 'string' && field && field.enumerable === !(Array.isArray(actual) && key === 'length') &&
            Object.prototype.hasOwnProperty.call(field, 'value') &&
            matchesReceipt(field.value, actual === expected ? field.value : Reflect.get(expected, key));
    });
}

type Proposal = Readonly<{
    kind: 'propose-first-write';
    initialDeal: typeof initialAgentLifecycle & Readonly<{ state: string; ownerId?: string }>;
    customerBinding: string;
    originalSelection: string;
    retained: string;
}>;

type ManualProposal = Readonly<{
    kind: 'propose-manual-queue';
    requestId: string;
    state: string;
    owner: Readonly<{ role: 'regional-intake'; region: string; ownerId?: string }>;
    dueAt: string;
}>;

/** Independently retained at acceptance, never derived from the candidate or browser. */
export type AcceptedManualSubmission = AcceptedFields & Readonly<{
    customerBinding: string;
    receivedAt: string;
    calendar: CompanyCalendar;
    region: string;
    dueAt: string;
}>;

/** All paths must use the same store and unmodified request ID.
 * A timeout does not cancel an insert or authorize another attempt.
 */
async function reserve<T extends Proposal | ManualProposal>(
    store: SelectedAgentClaimStore,
    timeoutMs: number,
    prepare: () => {
        requestId: string;
        originalSelection: string;
        retained: string;
        customerBinding?: string;
        valid: () => boolean;
        finish: (claim: SelectedAgentClaim) => T | 'hold';
    } | null,
): Promise<T | 'hold'> {
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) return 'hold';
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        const deadline = performance.now() + timeoutMs;
        const candidate = prepare();
        if (!candidate || !candidate.valid()) return 'hold';
        const { requestId, originalSelection, retained } = candidate;
        const claim = Object.freeze({
            holderId: randomUUID(), originalSelection, retained,
            ...(candidate.customerBinding !== undefined && { customerBinding: candidate.customerBinding }),
        });
        // Promise continuations can run before an overdue timer on a blocked event loop.
        const remaining = Math.ceil(deadline - performance.now());
        if (remaining <= 0) return 'hold';
        const timeout = new Promise<null>(resolve => {
            timer = setTimeout(() => resolve(null), remaining);
        });
        if (performance.now() >= deadline) return 'hold';
        const result = await Promise.race([store.createIfAbsent(requestId, claim), timeout]);
        if (performance.now() >= deadline) return 'hold';
        if (!matchesReceipt(result, { status: 'created', requestId, claim }) || !candidate.valid()) return 'hold';
        const proposal = candidate.finish(claim);
        return performance.now() < deadline ? proposal : 'hold';
    } catch {
        return 'hold';
    } finally {
        clearTimeout(timer);
    }
}

/** A hold requires independent reconciliation. A timeout does not cancel a pending insert.
 * Only entries originate in the browser. Do not expose these private snapshots to it.
 */
export async function claimSelectedAgent(
    store: SelectedAgentClaimStore,
    timeoutMs: number,
    receipt: AcceptedSubmission | null | undefined,
    customer: CustomerExpectation | null | undefined,
    ...input: Parameters<typeof planSelectedAgentForm>
): Promise<Proposal | 'hold'> {
    return reserve<Proposal>(store, timeoutMs, () => {
        if (!matchesReceipt(input, input)) return null;
        const snapshot = structuredClone(input);
        const plan = planSelectedAgentForm(...snapshot);
        if (plan.kind !== 'plan' || plan.attempt !== 1) return null;
        const state = plan.request.context.state;
        if (!state) return null;
        if (!receipt || types.isProxy(receipt)) return null;
        const customerBinding = Object.getOwnPropertyDescriptor(receipt, 'customerBinding')?.value;
        if (typeof customerBinding !== 'string') return null;
        const originalSelection = JSON.stringify(snapshot[1]);
        return {
            requestId: plan.binding.requestId,
            originalSelection,
            retained: JSON.stringify(plan),
            customerBinding,
            valid: () => matchesSelectedAcceptance(receipt, originalSelection, plan.binding, customerBinding) &&
                matchesSelectedCustomer(plan, customer, customerBinding) && matchesReceipt(input, snapshot),
            finish({ holderId, originalSelection, retained }) {
                const decision = decideAgentAttempt(plan, holderId, {
                    source: 'durable-claim', status: 'initial-grant', holderId, retained, customerBinding,
                }, customer, undefined, snapshot[3]
                    ? { originalSelection, current: snapshot[3], accepted: receipt } : undefined);
                if (decision !== 'propose-first-write') return 'hold';
                const ownerId = plan.binding.regionalOwner?.ownerId;
                const initialDeal = Object.freeze({ ...initialAgentLifecycle, state, ...(ownerId && { ownerId }) });
                return Object.freeze({ kind: decision, originalSelection, retained, customerBinding, initialDeal });
            },
        };
    });
}

export type AcceptedWithdrawal = AcceptedManualSubmission & Readonly<{
    originalSelection: string;
    originalStatus: 'eligible';
    currentStatus: 'ineligible';
}>;

export type AcceptedOutsideCoverage = AcceptedManualSubmission & Readonly<{
    originalSelection: string;
    originalCoverage: 'outside-coverage';
}>;

type MatchingInput = Readonly<Parameters<typeof planManualIntake>>;
type WithdrawalInput = readonly [...Parameters<typeof planSelectedAgentForm>, ManualReceipt | null, CompanyCalendar | null];
type OutsideCoverageInput = readonly [...WithdrawalInput, OutsideCoverageEvidence];
export type ManualClaimIntent =
    | { kind: 'manual'; accepted: AcceptedManualSubmission; input: MatchingInput }
    | { kind: 'withdrawal'; accepted: AcceptedWithdrawal; input: WithdrawalInput }
    | { kind: 'outside-coverage'; accepted: AcceptedOutsideCoverage; input: OutsideCoverageInput };

// Rebuild the same normalized inputs at reservation and confirmation. A withdrawal
// must still identify the original selection and the verified ineligible assignment.
function manualContext(intent: ManualClaimIntent) {
    if (intent.kind === 'manual' && intent.input.length === 6) {
        return { original: intent.input, route: { kind: intent.kind }, acceptance: {} };
    }
    if (intent.kind !== 'withdrawal' && intent.kind !== 'outside-coverage') return null;
    const [entries, retained, form, current, evidence, receipt, calendar] = intent.input;
    if (evidence?.outcome !== 'new' || !receipt) return null;
    const originalFor = (context: NonNullable<ReturnType<typeof withdrawnAgentContext>>): MatchingInput => {
        const core = [entries, context.envelope, context.latest, evidence, receipt, calendar] as const;
        return retained.websiteProfile ? [...core, retained.websiteProfile] : core;
    };
    if (intent.kind === 'outside-coverage') {
        if (intent.input.length !== 8) return null;
        const proof = intent.input[7];
        const context = outsideCoverageContext(retained, form, current, proof, receipt.receivedAt);
        if (!context) return null;
        const acceptance = { originalSelection: JSON.stringify(retained), originalCoverage: intent.kind };
        return {
            original: originalFor(context),
            route: { kind: intent.kind, ...acceptance, proof }, acceptance, review: context.review,
        };
    }
    if (intent.input.length !== 7) return null;
    const context = withdrawnAgentContext(retained, form, current, intent.accepted);
    if (!context) return null;
    const withdrawal = {
        originalSelection: JSON.stringify(retained), originalStatus: 'eligible', currentStatus: 'ineligible',
    } as const;
    return {
        original: originalFor(context),
        route: { kind: intent.kind, ...withdrawal }, acceptance: withdrawal,
    };
}

export function rebuildManualClaim(intent: ManualClaimIntent, customer: CustomerExpectation | null | undefined) {
    if (!intent || !matchesReceipt(intent, intent) || Object.keys(intent).length !== 3 ||
        !intent.accepted || !Array.isArray(intent.input)) return null;
    const context = manualContext(intent);
    if (!context) return null;
    const [, , , evidence, receipt, calendar] = context.original;
    if (!receipt || !calendar || evidence?.outcome !== 'new') return null;
    const original: MatchingInput = context.original;
    const plan = planManualIntake(...original);
    if (!('dueAt' in plan) || !plan.dueAt) return null;
    if (intent.kind === 'manual') {
        if (plan.kind !== 'manual' || plan.bucket !== 'asked_to_be_matched' || !plan.state) return null;
    } else if (plan.kind !== 'plan' || plan.attempt !== 1 || plan.referral.route !== 'intake' ||
        plan.referral.agent !== null || (plan.referral.area === null) !== (intent.input[1].transaction === null) ||
        !matchesReceipt(plan.request.context.original.area, intent.input[1].transaction)) return null;

    const { binding, dueAt } = plan;
    const owner = plan.kind === 'manual' ? plan.owner : plan.referral.owner;
    const state = plan.kind === 'manual' ? plan.state : plan.request.context.state;
    const { customerBinding } = intent.accepted;
    if (!state || !matchesCustomerBinding(binding, customer, customerBinding) ||
        !matchesReceipt(intent.accepted, {
            source: 'independent-server', status: 'accepted', matches: 1, binding, customerBinding,
            receivedAt: receipt.receivedAt, calendar, region: owner.region, dueAt, ...context.acceptance,
        })) return null;
    // Pin the same required instant in both durable receipts. The native reader
    // compares it to the actual conversion before custody. Confirmation rebuilds
    // the requirement from the independently retained receipt and coverage proof.
    const requiredSubmittedAt = binding.regionalOwner ? exactReceiptMillis(receipt.receivedAt) : undefined;
    if (binding.regionalOwner && (requiredSubmittedAt === undefined || plan.kind !== 'plan' ||
        plan.request.context.original.agentId === customer?.contactId)) return null;
    return {
        original, plan, state, owner, dueAt, review: context.review, requiredSubmittedAt,
        claim: {
            customerBinding, retained: JSON.stringify(plan),
            originalSelection: JSON.stringify({ ...context.route, receipt, calendar, requiredSubmittedAt }),
        },
    };
}

function reserveManual(
    store: SelectedAgentClaimStore, timeoutMs: number, intent: ManualClaimIntent,
    customer: CustomerExpectation | null | undefined,
) {
    return reserve<ManualProposal & {
        bucket?: 'chose_an_agent'; review?: OutsideCoverageReview; area?: Readonly<{ areaId: string; city: string }> | null;
    }>(store, timeoutMs, () => {
        if (!matchesReceipt(intent, intent)) return null;
        const snapshot = structuredClone(intent);
        const rebuilt = rebuildManualClaim(snapshot, customer);
        if (!rebuilt) return null;
        const outsideArea = snapshot.kind === 'outside-coverage' ? snapshot.input[1].transaction : null;
        const { plan, claim, state, owner, dueAt } = rebuilt;
        const { requestId, regionalOwner } = plan.binding;
        const queueOwner = regionalOwner ? { ...owner, ownerId: regionalOwner.ownerId } : owner;
        return {
            requestId, ...claim,
            valid: () => matchesReceipt(intent, snapshot) &&
                matchesCustomerBinding(plan.binding, customer, claim.customerBinding),
            finish: () => Object.freeze({
                kind: 'propose-manual-queue', requestId, state, owner: Object.freeze(queueOwner), dueAt,
                ...(snapshot.kind !== 'manual' && { bucket: 'chose_an_agent' as const }),
                ...(snapshot.kind === 'outside-coverage' && {
                    review: rebuilt.review, area: outsideArea === null ? null : Object.freeze({ ...outsideArea }),
                }),
            }),
        };
    });
}

/** A hold leaves the independently planned intake and regional owner with the caller. */
export async function claimManualIntake(
    store: SelectedAgentClaimStore, timeoutMs: number, receipt: AcceptedManualSubmission | null | undefined,
    customer: CustomerExpectation | null | undefined, ...input: MatchingInput
): Promise<ManualProposal | 'hold'> {
    return receipt ? reserveManual(store, timeoutMs, { kind: 'manual', accepted: receipt, input }, customer) : 'hold';
}

export async function claimIneligibleAgent(
    store: SelectedAgentClaimStore, timeoutMs: number, receipt: AcceptedWithdrawal | null | undefined,
    customer: CustomerExpectation | null | undefined, ...input: WithdrawalInput
) {
    return receipt ? reserveManual(store, timeoutMs, { kind: 'withdrawal', accepted: receipt, input }, customer) : 'hold';
}

/** Keep the requested Agent for regional review only. No assignment or introduction. */
export async function claimOutsideCoverageAgent(
    store: SelectedAgentClaimStore, timeoutMs: number, receipt: AcceptedOutsideCoverage | null | undefined,
    customer: CustomerExpectation | null | undefined, ...input: OutsideCoverageInput
) {
    return receipt ? reserveManual(store, timeoutMs, { kind: 'outside-coverage', accepted: receipt, input }, customer) : 'hold';
}
