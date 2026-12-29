import 'server-only';
import { isDeepStrictEqual, types } from 'node:util';
import { z } from 'zod';
import { planAgentForm } from './agentForm';
import { planManualIntake } from './manualIntake';
import type { OutsideCoverageReview } from './selectedAgentForm';

const key = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const complete = z.literal('complete');
const endpoint = z.enum(['deal', 'contact', 'area']);
// Normalized roles in each direction, independent of provider association IDs.
const link = z.strictObject({
    requestId: key,
    from: z.tuple([endpoint, key]),
    role: key,
    to: z.tuple([endpoint, key]),
});
const agentDeal = z.strictObject({
    requestId: key, dealId: key, title: z.string(), owner: key, service: z.literal('agent'),
});
const observation = z.strictObject({
    source: z.literal('independent-readback'),
    coverage: z.strictObject({ customers: complete, deals: complete, forward: complete, reverse: complete }),
    target: z.strictObject({ environment: key, account: key, form: key, revision: key }),
    requestId: key,
    assignmentRevision: key,
    customers: z.tuple([z.strictObject({ stableKey: key, contactId: key })]),
    deals: z.tuple([agentDeal]),
    links: z.array(link),
});

// Normalized business labels, never provider IDs. Readback must observe each value independently.
export const initialAgentLifecycle = Object.freeze({
    pipeline: 'Customer transactions', stage: 'New Lead', agentStatus: 'Pending',
} as const);

const initialObservation = observation.extend({
    deals: z.tuple([agentDeal.extend({
        pipeline: z.literal(initialAgentLifecycle.pipeline),
        stage: z.literal(initialAgentLifecycle.stage),
        agentStatus: z.literal(initialAgentLifecycle.agentStatus),
        state: z.string().regex(/^[A-Z]{2}$/),
    })]),
});

// Count distinct people after resolution, not source rows, submissions or Deals.
const customerIdentity = z.strictObject({
    source: z.literal('independent-server'),
    coverage: complete,
    resolution: z.enum(['verified-existing', 'verified-new-native']),
    revision: key,
    requestId: key,
    target: observation.shape.target,
    customerKey: key,
    contactId: key,
    distinctIdentities: z.literal(1),
    unresolved: z.literal(0),
    conflicts: z.literal(0),
});

export type IntakeReadbackExpectation = {
    // The server supplies the current revision separately from the resolver's evidence.
    currentIdentityRevision: string;
    identityEvidence: unknown;
    requestId: string;
    customerKey: string;
    contactId: string;
    // Retain independently with the original request, never derive from the candidate plan or readback.
    original: Readonly<{
        // JSON.stringify of the normalized binding independently retained at acceptance.
        retainedBinding: string;
        target: z.output<typeof observation.shape.target>;
        assignmentRevision: string;
        agentId: string;
        areaId: string | null;
        city: string | null;
        state: string;
        region: string;
        title: string;
    }>;
    dealId: string;
    ownerByRegion: Readonly<Record<string, string>>;
};

export type CustomerExpectation = Pick<IntakeReadbackExpectation,
    'currentIdentityRevision' | 'identityEvidence' | 'requestId' | 'customerKey' | 'contactId'>;

function verifiedCustomer(expected: CustomerExpectation, target: IntakeReadbackExpectation['original']['target']) {
    const evidence = expected.identityEvidence;
    if (!exactObservation(evidence, evidence)) return false;
    const proof = customerIdentity.safeParse(evidence);
    return proof.success && proof.data.revision === expected.currentIdentityRevision &&
        proof.data.requestId === expected.requestId && proof.data.customerKey === expected.customerKey &&
        proof.data.contactId === expected.contactId && isDeepStrictEqual(proof.data.target, target);
}

/** The immutable post-native snapshot is JSON.stringify of the independent resolver proof.
 * Compare it with current resolution, never with a browser field or an email lookup.
 */
export function matchesSelectedCustomer(
    plan: Extract<ReturnType<typeof planAgentForm>, { kind: 'plan' }>,
    expected: CustomerExpectation | null | undefined,
    customerBinding: string | undefined,
) {
    return matchesCustomerBinding(plan.binding, expected, customerBinding) &&
        !!plan.referral.agent && expected?.contactId !== plan.referral.agent.id;
}

export function matchesCustomerBinding(
    binding: { requestId: string; identity: IntakeReadbackExpectation['original']['target'] },
    expected: CustomerExpectation | null | undefined,
    customerBinding: string | undefined,
) {
    if (!expected || typeof customerBinding !== 'string' || !exactObservation(expected, expected) ||
        expected.requestId !== binding.requestId || !verifiedCustomer(expected, binding.identity)) return false;
    try {
        const saved = JSON.parse(customerBinding);
        return JSON.stringify(saved) === customerBinding && exactObservation(expected, {
            requestId: saved.requestId, contactId: saved.contactId, customerKey: saved.customerKey,
            currentIdentityRevision: saved.revision, identityEvidence: saved,
        });
    } catch {
        return false;
    }
}

/** Compare retained server intent with independently collected, complete evidence.
 * Customer and deal results are scoped to this request. Shared contacts can have
 * links to other deals. Neither verdict authorizes another attempt.
 */
export function verifyIntakeReadback(
    plan: ReturnType<typeof planAgentForm> | null | undefined,
    expected: IntakeReadbackExpectation | null | undefined,
    observed: unknown,
): 'verified' | 'unverified' {
    return compareAgentReadback(plan, expected, observed, false);
}

/** Require the initial lifecycle values on the same independently observed Deal.
 * A progressed record cannot confirm its earlier state or authorize a retry.
 */
export function verifyInitialAgentReadback(...args: Parameters<typeof verifyIntakeReadback>) {
    return compareAgentReadback(...args, true);
}

function compareAgentReadback(
    plan: ReturnType<typeof planAgentForm> | null | undefined,
    expected: IntakeReadbackExpectation | null | undefined,
    observed: unknown,
    initial: boolean,
): 'verified' | 'unverified' {
    if (!plan || !expected || !exactObservation(expected, expected) || !expected.original ||
        !exactObservation(plan, plan) || plan.kind !== 'plan') return 'unverified';
    const intent = expected.original;
    const { areaId, city, retainedBinding } = intent;
    const stateOnly = areaId === null && city === null;
    if (!stateOnly && (typeof areaId !== 'string' || !areaId || typeof city !== 'string' || !city.trim())) {
        return 'unverified';
    }
    if (typeof retainedBinding !== 'string' || !verifiedCustomer(expected, intent.target)) return 'unverified';
    let accepted: typeof plan.binding;
    try {
        accepted = JSON.parse(retainedBinding);
        if (!accepted?.fields || JSON.stringify(accepted) !== retainedBinding) return 'unverified';
    } catch {
        return 'unverified';
    }

    // Rebuild from retained evidence only. Readback compares the request, never grants an attempt.
    const scope = { requestId: expected.requestId, state: intent.state };
    const partner = { ...scope, agentId: intent.agentId, revision: intent.assignmentRevision };
    const place = areaId !== null && city !== null ? { areaId, city } : null;
    const original = { ...partner, verified: true, area: place } as const;
    const rebuilt = planAgentForm(Object.entries(accepted.fields), {
        ...scope, service: 'agent', verified: true, bucket: 'chose_an_agent',
        expected: intent.target, observed: accepted.identity, optIn: accepted.optIn ?? undefined,
        regionalOwner: accepted.regionalOwner,
        original,
    }, {
        ...scope, service: 'agent', verified: true,
        assignment: { ...partner, status: 'eligible' },
        area: place && { ...scope, ...place, verified: true },
    }, { outcome: 'new' }, accepted.websiteProfile);
    if (rebuilt.kind !== 'plan' || !exactObservation(accepted, rebuilt.binding) ||
        !exactObservation(rebuilt.request.context.original, original) ||
        (plan.attempt !== 1 && plan.attempt !== 2) ||
        !exactObservation(plan, { ...rebuilt, attempt: plan.attempt })) return 'unverified';

    const { referral, binding, request } = rebuilt;
    const { agent, area, owner } = referral;
    if (!exactObservation(observed, observed)) return 'unverified';
    const parsed = (initial ? initialObservation : observation).safeParse(observed);
    if (!parsed.success || referral.route !== 'selected-agent' || !agent ||
        referral.title !== intent.title || owner.region !== intent.region) return 'unverified';

    const { target, requestId, assignmentRevision, customers: [customer], deals: [deal], links } = parsed.data;
    if (initial && (!('state' in deal) || deal.state !== intent.state)) return 'unverified';
    if (!isDeepStrictEqual(target, binding.identity) || requestId !== binding.requestId ||
        requestId !== request.context.requestId || requestId !== expected.requestId ||
        assignmentRevision !== request.context.assignment.revision ||
        customer.stableKey !== expected.customerKey || customer.contactId !== expected.contactId ||
        customer.contactId === agent.id ||
        deal.requestId !== requestId || deal.dealId !== expected.dealId ||
        deal.title !== referral.title || deal.owner !== expected.ownerByRegion?.[owner.region] ||
        (binding.regionalOwner && deal.owner !== binding.regionalOwner.ownerId)) {
        return 'unverified';
    }

    const dealEnd = ['deal', deal.dealId];
    const scoped = links.filter(edge => edge.requestId === requestId ||
        isDeepStrictEqual(edge.from, dealEnd) || isDeepStrictEqual(edge.to, dealEnd));
    const roles = [
        ['contact', customer.contactId, referral.customer.role, 'customer-referral'],
        ['contact', agent.id, agent.role, 'assigned-referral'],
        ...(area ? [['area', area.id, area.role, 'transaction-referral'] as const] : []),
    ] as const;
    const exact = roles.every(([type, id, forward, reverse]) => {
        const other = [type, id];
        return scoped.some(edge => isDeepStrictEqual(edge, { requestId, from: dealEnd, role: forward, to: other })) &&
            scoped.some(edge => isDeepStrictEqual(edge, { requestId, from: other, role: reverse, to: dealEnd }));
    });
    return exact && scoped.length === 2 * roles.length ? 'verified' : 'unverified';
}

export type ManualReadbackExpectation = CustomerExpectation & {
    // Retained server inputs, including the original receipt and calendar, independent of the observation.
    original: Readonly<Parameters<typeof planManualIntake>>;
    ownerByRegion: IntakeReadbackExpectation['ownerByRegion'];
};

// Compare the exact normalized data, including array length. An empty collection
// must not hide conflicting assignments in extra properties or accessors.
// Comparing a retained input with itself checks its data shape before planner access.
export function exactObservation(actual: unknown, expected: unknown, ancestors = new Set<object>()): boolean {
    if (!expected || typeof expected !== 'object') return Object.is(actual, expected);
    if (!actual || typeof actual !== 'object' || types.isProxy(actual) ||
        Array.isArray(actual) !== Array.isArray(expected) ||
        Object.getPrototypeOf(actual) !== (Array.isArray(actual) ? Array.prototype : Object.prototype) ||
        ancestors.has(actual)) return false;
    ancestors.add(actual);
    const keys = Reflect.ownKeys(expected);
    const matches = Reflect.ownKeys(actual).length === keys.length && keys.every(name => {
        const field = Object.getOwnPropertyDescriptor(actual, name);
        return typeof name === 'string' && field && field.enumerable === !(Array.isArray(actual) && name === 'length') &&
            Object.prototype.hasOwnProperty.call(field, 'value') &&
            exactObservation(field.value, actual === expected ? field.value : Reflect.get(expected, name), ancestors);
    });
    ancestors.delete(actual);
    return matches;
}

/** All observed collections are scoped to the exact target and request.
 * A verdict only reconciles evidence. It never authorizes a write or retry.
 */
export function verifyManualIntakeReadback(
    plan: ReturnType<typeof planManualIntake> | null | undefined,
    expected: ManualReadbackExpectation | null | undefined,
    observed: unknown,
    review?: OutsideCoverageReview,
): 'verified' | 'unverified' {
    if (!plan || !expected || !exactObservation(expected, expected) ||
        !Array.isArray(expected.original) || (expected.original.length !== 6 &&
            !(expected.original.length === 7 && expected.original[6]))) return 'unverified';
    const [entries, envelope, current, evidence, receipt, calendar, profile] = expected.original;
    const original = planManualIntake(entries, envelope, current, evidence, receipt, calendar, profile);
    if (!('dueAt' in original) || !original.dueAt || !exactObservation(plan, original)) return 'unverified';

    const { requestId, identity: target } = original.binding;
    const region = original.kind === 'manual' ? original.owner.region : original.referral.owner.region;
    const state = original.kind === 'manual' ? original.state : original.request.context.state;
    const area = original.kind === 'plan' ? original.request.context.area : null;
    const owner = expected.ownerByRegion?.[region];
    if (requestId !== expected.requestId || !verifiedCustomer(expected, target) ||
        !key.safeParse(owner).success ||
        (original.binding.regionalOwner && (owner !== original.binding.regionalOwner.ownerId ||
            original.kind !== 'plan' || original.request.context.original.agentId === expected.contactId))) return 'unverified';

    const { customerKey, contactId } = expected;
    return exactObservation(observed, {
        source: 'independent-readback', target, requestId,
        coverage: { customers: 'complete', queue: 'complete', deals: 'complete', assignments: 'complete' },
        customers: [{ stableKey: customerKey, contactId }],
        queue: [{
            requestId, contactId, service: 'agent', status: 'unassigned', owner,
            bucket: original.binding.fields.vpcs_customer_intake_bucket, state,
            area: area && { areaId: area.areaId, city: area.city },
            ...(review && { review }),
            receivedAt: receipt?.receivedAt, dueAt: original.dueAt,
        }],
        deals: [], assignments: [],
    }) ? 'verified' : 'unverified';
}
