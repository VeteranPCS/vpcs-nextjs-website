import { describe, expect, it, vi } from 'vitest';
import { planAgentForm } from '../agentForm';
import { decideAgentAttempt, type AgentClaimEvidence } from '../attemptDecision';

vi.mock('server-only', () => ({}));

const requestId = 'example-request';
const scope = { requestId, state: 'CO' };
const partner = { ...scope, agentId: 'agent', revision: 'v2' };
const area = { areaId: 'area', city: 'Boulder' };
const target = { environment: 'offline', account: 'sample', form: 'agent-form', revision: 'v1' };
const envelope = {
    ...scope, verified: true, service: 'agent', expected: target, observed: { ...target },
    bucket: 'chose_an_agent', original: { ...partner, verified: true, area },
} as const;
const current = {
    ...scope, verified: true, service: 'agent', assignment: { ...partner, status: 'eligible' },
    area: { ...scope, ...area, verified: true },
} as const;
const entries = [
    ['firstname', 'Alex'], ['lastname', 'Example'], ['email', 'alex@example.test'],
    ['vpcs_destination_state', 'co'], ['vpcs_customer_intake_bucket', 'chose_an_agent'],
];
const fresh = { outcome: 'new' } as const;
function selectedPlan() {
    const plan = planAgentForm(entries, envelope, current, fresh);
    if (plan.kind !== 'plan') throw new Error('Expected selected plan');
    return plan;
}

const plan = selectedPlan();
const resolved = {
    requestId, customerKey: 'customer', contactId: 'contact', currentIdentityRevision: 'resolution-v2',
    identityEvidence: {
        source: 'independent-server', coverage: 'complete', resolution: 'verified-existing',
        revision: 'resolution-v2', distinctIdentities: 1, unresolved: 0, conflicts: 0,
        requestId, target: { ...target }, customerKey: 'customer', contactId: 'contact',
    },
};
const customerBinding = JSON.stringify(resolved.identityEvidence);
const grant: AgentClaimEvidence = {
    customerBinding,
    source: 'durable-claim', holderId: 'first', status: 'initial-grant', retained: JSON.stringify(selectedPlan()),
};
const committed = { ...grant, status: 'committed' } as const;
const region = plan.referral.owner.region;
const title = 'Alex Example - Boulder, CO';
const expected = {
    requestId, customerKey: 'customer', contactId: 'contact', dealId: 'deal',
    currentIdentityRevision: 'resolution-v2',
    identityEvidence: {
        source: 'independent-server', coverage: 'complete', resolution: 'verified-existing',
        revision: 'resolution-v2', distinctIdentities: 1, unresolved: 0, conflicts: 0,
        requestId, target: { ...target }, customerKey: 'customer', contactId: 'contact',
    },
    original: {
        retainedBinding: JSON.stringify({
            requestId: 'example-request', identity: { ...target }, optIn: null,
            fields: { firstname: 'Alex', lastname: 'Example', email: 'alex@example.test', mobilephone: '',
                vpcs_destination_state: 'co', vpcs_customer_intake_bucket: 'chose_an_agent' },
        }),
        target, assignmentRevision: 'v2', agentId: 'agent', areaId: 'area',
        city: 'Boulder', state: 'CO', region, title },
    ownerByRegion: { [region]: 'regional-owner' },
};
const deal = ['deal', 'deal'];
const customer = ['contact', 'contact'];
const agent = ['contact', 'agent'];
const place = ['area', 'area'];
const observed = {
    source: 'independent-readback', target, requestId, assignmentRevision: 'v2',
    coverage: { customers: 'complete', deals: 'complete', forward: 'complete', reverse: 'complete' },
    customers: [{ stableKey: 'customer', contactId: 'contact' }],
    deals: [{ requestId, dealId: 'deal', title, service: 'agent', owner: 'regional-owner',
        pipeline: 'Customer transactions', stage: 'New Lead', agentStatus: 'Pending', state: 'CO' }],
    links: [
        { requestId, from: deal, role: 'customer', to: customer },
        { requestId, from: customer, role: 'customer-referral', to: deal },
        { requestId, from: deal, role: 'assigned-agent', to: agent },
        { requestId, from: agent, role: 'assigned-referral', to: deal },
        { requestId, from: deal, role: 'transaction-area', to: place },
        { requestId, from: place, role: 'transaction-referral', to: deal },
    ],
};

describe('selected agent attempt decision', () => {
    it.each(['agent', 'eligibility'])('rejects a shared mutable plan after changing %s', field => {
        const candidate = selectedPlan();
        const shared = { ...grant, retained: candidate } as unknown as AgentClaimEvidence;
        if (field === 'agent') Object.assign(candidate.referral.agent ?? {}, { id: 'replacement' });
        else Object.assign(candidate.request.context.assignment, { status: 'ineligible' });
        expect(decideAgentAttempt(candidate, 'first', shared, resolved)).toBe('hold');
    });

    it('rejects an object reference even before mutation', () => {
        const shared = { ...grant, retained: plan } as unknown as AgentClaimEvidence;
        expect(decideAgentAttempt(plan, 'first', shared, resolved)).toBe('hold');
    });

    it.each(['', '{', 'null', '{}', '[]'])('rejects malformed snapshot %#', retained => {
        expect(decideAgentAttempt(plan, 'first', { ...grant, retained }, resolved)).toBe('hold');
    });

    it.each([
        'agent', 'eligibility', 'assignment', 'original', 'area', 'revision', 'request', 'state',
        'customer', 'title', 'owner', 'missing context', 'missing referral',
    ])('rejects inconsistent %s even with matching serialization', field => {
        const candidate = structuredClone(selectedPlan());
        const { referral, request, binding } = candidate;
        const { context } = request;
        switch (field) {
            case 'agent': Object.assign(referral.agent ?? {}, { id: 'other' }); break;
            case 'eligibility': Object.assign(context.assignment, { status: 'ineligible' }); break;
            case 'assignment': context.assignment.agentId = 'other'; break;
            case 'original': context.original.agentId = 'other'; break;
            case 'area': Object.assign(context.area ?? {}, { areaId: 'other' }); break;
            case 'revision': context.original.revision = 'other'; break;
            case 'request': Object.assign(binding, { requestId: 'other' }); break;
            case 'state': context.state = 'FL'; break;
            case 'customer': request.values.email = 'other@example.test'; break;
            case 'title': Object.assign(referral, { title: 'Other' }); break;
            case 'owner': Object.assign(referral.owner, { region: 'other' }); break;
            case 'missing context': Reflect.deleteProperty(request, 'context'); break;
            case 'missing referral': Reflect.deleteProperty(candidate, 'referral'); break;
        }
        const retained = JSON.stringify(candidate);
        expect(retained).not.toBe(grant.retained);
        expect(decideAgentAttempt(candidate, 'first', grant, resolved)).toBe('hold');
        expect(decideAgentAttempt(candidate, 'first', { ...grant, retained }, resolved)).toBe('hold');
    });

    it('compares independent JSON by value regardless of property order', () => {
        const retained = JSON.stringify(Object.fromEntries(Object.entries(selectedPlan()).reverse()));
        expect(retained).not.toBe(grant.retained);
        expect(decideAgentAttempt(plan, 'first', { ...grant, retained }, resolved)).toBe('propose-first-write');
    });

    it('allows only the separately granted first invocation to propose a write', () => {
        expect(decideAgentAttempt(plan, 'first', grant, resolved)).toBe('propose-first-write');
        expect(decideAgentAttempt(plan, 'second', grant, resolved)).toBe('hold');
        expect(decideAgentAttempt(plan, '', { ...grant, holderId: '' }, resolved)).toBe('hold');
        expect(decideAgentAttempt(plan, 'first', grant, resolved, { expected, observed })).toBe('hold');
    });

    it.each(['pending', 'concurrent', 'uncertain', 'conflict'] as const)('holds %s evidence', status => {
        const claim = { ...grant, status };
        expect(decideAgentAttempt(plan, 'first', claim, resolved)).toBe('hold');
        expect(decideAgentAttempt(plan, 'second', claim, resolved, { expected, observed })).toBe('hold');
    });

    it('holds absent, untrusted or contradictory evidence', () => {
        expect(decideAgentAttempt(plan, 'first', undefined, resolved)).toBe('hold');
        expect(decideAgentAttempt(null, 'first', grant, resolved)).toBe('hold');
        const callback = { ...grant, source: 'browser-callback' } as unknown as AgentClaimEvidence;
        expect(decideAgentAttempt(plan, 'first', callback, resolved)).toBe('hold');
        const ambiguous = { ...grant, pending: true };
        expect(decideAgentAttempt(plan, 'first', ambiguous, resolved)).toBe('hold');
    });

    it('holds contradictory committed evidence even with a matching readback', () => {
        const ambiguous = { ...committed, pending: true };
        expect(decideAgentAttempt(plan, 'second', ambiguous, resolved, { expected, observed })).toBe('hold');
    });

    it('holds changed consent even when the same deal would pass readback', () => {
        const changed = planAgentForm(entries, { ...envelope, optIn: true }, current, fresh);
        expect(changed.kind).toBe('plan');
        expect(decideAgentAttempt(changed, 'first', grant, resolved)).toBe('hold');
        expect(decideAgentAttempt(changed, 'first', committed, resolved, { expected, observed })).toBe('hold');
    });

    it('holds a changed assignment under the same form binding', () => {
        const original = { ...envelope.original, agentId: 'alternate' };
        const assignment = { ...current.assignment, agentId: 'alternate' };
        const changed = planAgentForm(entries, { ...envelope, original }, { ...current, assignment }, fresh);
        expect(changed.kind).toBe('plan');
        expect(decideAgentAttempt(changed, 'first', grant, resolved)).toBe('hold');
    });

    it('never turns a retry plan into an initial write', () => {
        const retry = planAgentForm(entries, envelope, current, {
            outcome: 'no-write', binding: plan.binding, request: plan.request, attempt: 1,
        });
        if (retry.kind !== 'plan') throw new Error('Expected retry plan');
        expect(retry.attempt).toBe(2);
        expect(decideAgentAttempt(retry, 'first', { ...grant, retained: JSON.stringify(retry) }, resolved)).toBe('hold');
    });

    it.each(['pipeline', 'stage', 'agentStatus', 'state'])('holds an absent initial %s', field => {
        const partial = structuredClone(observed);
        Reflect.deleteProperty(partial.deals[0]!, field);
        expect(decideAgentAttempt(plan, 'second', committed, resolved, { expected, observed: partial })).toBe('hold');
    });

    it.each([
        { pipeline: 'lender' }, { stage: 'In Progress' }, { agentStatus: 'Accepted' },
        { agentStatus: 'Declined' }, { state: 'AZ' }, { state: 'FL' }, { state: '' },
        { requestId: 'other' }, { dealId: 'other' }, { conflict: true },
    ])('holds mismatched initial Deal evidence %#', patch => {
        const changed = { ...observed, deals: [{ ...observed.deals[0], ...patch }] };
        expect(decideAgentAttempt(plan, 'second', committed, resolved, { expected, observed: changed })).toBe('hold');
    });

    it('requires both committed evidence and complete independent readback for success', () => {
        expect(decideAgentAttempt(plan, 'second', committed, resolved)).toBe('hold');
        for (const patch of [{ source: 'browser-callback' }, { links: [] }, { deals: [] },
            { target: { ...target, environment: 'other' } }, { target: { ...target, form: 'other' } },
            { assignmentRevision: 'stale' }, { coverage: { ...observed.coverage, deals: 'partial' } }]) {
            expect(decideAgentAttempt(plan, 'second', committed, resolved, { expected, observed: { ...observed, ...patch } }))
                .toBe('hold');
        }
        expect(decideAgentAttempt(plan, 'second', committed, resolved, { expected, observed })).toBe('verified');
    });
});

it('keeps state-only generic plans outside the area-required attempt gate', () => {
    const candidate = planAgentForm(entries, { ...envelope, original: { ...envelope.original, area: null } },
        { ...current, area: null }, { outcome: 'new' });
    const original = { ...expected.original, areaId: null, city: null, title: 'Alex Example - CO' };
    const retained = { ...expected, original };
    const claim = { ...grant, retained: JSON.stringify(candidate) };
    const readback = {
        expected: retained,
        observed: { ...observed, links: observed.links.slice(0, 4),
            deals: observed.deals.map(deal => ({ ...deal, title: 'Alex Example - CO' })) },
    };
    expect(candidate).toMatchObject({ kind: 'plan', referral: { area: null, title: 'Alex Example - CO' } });
    expect(decideAgentAttempt(candidate, 'first', claim, resolved)).toBe('hold');
    expect(decideAgentAttempt(candidate, 'first', { ...claim, status: 'committed' }, resolved, readback)).toBe('hold');
});

it('cannot bypass resolution or role separation with a direct initial grant', () => {
    expect(decideAgentAttempt(plan, 'first', grant, undefined)).toBe('hold');
    expect(decideAgentAttempt(plan, 'first', { ...grant, customerBinding: '' }, resolved)).toBe('hold');
    for (const patch of [{ contactId: 'agent' }, { distinctIdentities: 2 }, { unresolved: 1 }]) {
        const identityEvidence = { ...resolved.identityEvidence, ...patch };
        const proof = { ...resolved, contactId: identityEvidence.contactId, identityEvidence };
        expect(decideAgentAttempt(plan, 'first', { ...grant, customerBinding: JSON.stringify(identityEvidence) }, proof))
            .toBe('hold');
    }
});
