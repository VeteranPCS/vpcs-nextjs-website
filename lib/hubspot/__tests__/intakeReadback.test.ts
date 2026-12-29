import { describe, expect, it, vi } from 'vitest';
import { territories } from '../../../config/routing/customer-admins.json';
import { planAgentForm } from '../agentForm';
import { verifyIntakeReadback } from '../intakeReadback';

vi.mock('server-only', () => ({}));

const scope = { requestId: 'request-one', state: 'CO' };
const partner = { ...scope, agentId: 'agent-one', revision: 'assignment-two' };
const area = { areaId: 'area-one', city: 'Boulder' };
const identity = { environment: 'offline', account: 'sample', form: 'introduction', revision: 'form-one' };
const envelope = {
    ...scope, verified: true, service: 'agent', bucket: 'chose_an_agent',
    expected: identity, observed: { ...identity }, original: { ...partner, verified: true, area },
} as const;
const current = {
    ...scope, verified: true, service: 'agent',
    assignment: { ...partner, status: 'eligible' }, area: { ...scope, ...area, verified: true },
} as const;
const entries = [
    ['firstname', 'Alex'], ['lastname', 'Example'], ['email', 'alex@example.test'],
    ['vpcs_destination_state', 'co'], ['vpcs_customer_intake_bucket', 'chose_an_agent'],
];
const plan = planAgentForm(entries, envelope, current, { outcome: 'new' });
const region = Object.entries(territories).find(([, states]) => states.includes('CO'))?.[0];
if (!region) throw new Error('Missing fixture region');
const expected = {
    contactId: 'contact-one',
    currentIdentityRevision: 'resolution-v2',
    identityEvidence: {
        source: 'independent-server', coverage: 'complete', resolution: 'verified-existing',
        revision: 'resolution-v2', distinctIdentities: 1, unresolved: 0, conflicts: 0,
        requestId: 'request-one', target: { ...identity }, customerKey: 'customer-one', contactId: 'contact-one',
    },
    original: {
        retainedBinding: JSON.stringify({
            requestId: 'request-one', identity: { ...identity }, optIn: null,
            fields: { firstname: 'Alex', lastname: 'Example', email: 'alex@example.test', mobilephone: '',
                vpcs_destination_state: 'co', vpcs_customer_intake_bucket: 'chose_an_agent' },
        }),
        target: { ...identity }, assignmentRevision: 'assignment-two', agentId: 'agent-one',
        areaId: 'area-one', city: 'Boulder', state: 'CO', region, title: 'Alex Example - Boulder, CO',
    },
    requestId: 'request-one', customerKey: 'customer-one', dealId: 'deal-one',
    ownerByRegion: Object.fromEntries(Object.entries(territories).map(([region, states]) =>
        [region, states.includes('CO') ? 'owner-one' : 'owner-two'])),
};

function sample() {
    const requestId = 'request-one';
    const deal = ['deal', 'deal-one'];
    const customer = ['contact', 'contact-one'];
    const agent = ['contact', 'agent-one'];
    const location = ['area', 'area-one'];
    return {
        source: 'independent-readback', requestId, assignmentRevision: 'assignment-two',
        target: { environment: 'offline', account: 'sample', form: 'introduction', revision: 'form-one' },
        coverage: { customers: 'complete', deals: 'complete', forward: 'complete', reverse: 'complete' },
        customers: [{ stableKey: 'customer-one', contactId: 'contact-one' }],
        deals: [{ requestId, dealId: 'deal-one', owner: 'owner-one', service: 'agent',
            title: 'Alex Example - Boulder, CO' }],
        links: [
            { requestId, from: deal, role: 'customer', to: customer },
            { requestId, from: customer, role: 'customer-referral', to: deal },
            { requestId, from: deal, role: 'assigned-agent', to: agent },
            { requestId, from: agent, role: 'assigned-referral', to: deal },
            { requestId, from: deal, role: 'transaction-area', to: location },
            { requestId, from: location, role: 'transaction-referral', to: deal },
        ],
    };
}

const check = (observed: unknown) => verifyIntakeReadback(plan, expected, observed);

describe('selected agent intake readback', () => {
    it.each([null, undefined])('returns unverified for %s expected evidence', missing => {
        expect(verifyIntakeReadback(plan, missing, sample())).toBe('unverified');
    });

    it.each([null, undefined])('returns unverified for a %s plan', missing => {
        expect(verifyIntakeReadback(missing, expected, sample())).toBe('unverified');
    });

    it('matches an independent observation against a real form plan in any link order', () => {
        const observed = sample();
        observed.links.reverse();
        expect(check(observed)).toBe('verified');
    });

    it('rejects substitution of the resolved contact and both reciprocal links under one stable key', () => {
        const observed = sample();
        observed.customers = [{ stableKey: 'customer-one', contactId: 'alternate' }];
        for (const edge of observed.links) {
            if (edge.role === 'customer') edge.to = ['contact', 'alternate'];
            if (edge.role === 'customer-referral') edge.from = ['contact', 'alternate'];
        }
        expect(check(observed)).toBe('unverified');
    });

    it.each(['agentId', 'areaId', 'revision', 'target', 'title'])(
        'rejects matching replacement plan and observation for %s', field => {
            const observed = sample();
            const changed = { ...partner, agentId: field === 'agentId' ? 'alternate' : partner.agentId,
                revision: field === 'revision' ? 'alternate' : partner.revision };
            const place = { ...area, areaId: field === 'areaId' ? 'alternate' : area.areaId };
            const target = { ...identity, account: field === 'target' ? 'alternate' : identity.account };
            const original = { ...changed, area: place, verified: true } as const;
            const form = { ...envelope, expected: target, observed: target, original };
            const context = { ...current, assignment: { ...current.assignment, ...changed },
                area: { ...current.area, ...place } };
            const input = entries.map(pair => field === 'title' && pair[0] === 'firstname'
                ? ['firstname', 'Taylor'] : pair);
            const replacement = planAgentForm(input, form, context, { outcome: 'new' });
            expect(replacement.kind).toBe('plan');
            observed.target = target;
            observed.assignmentRevision = changed.revision;
            for (const deal of observed.deals) {
                if (field === 'title') deal.title = 'Taylor Example - Boulder, CO';
            }
            for (const edge of observed.links) {
                if (edge.role === 'assigned-agent') edge.to = ['contact', changed.agentId];
                if (edge.role === 'assigned-referral') edge.from = ['contact', changed.agentId];
                if (edge.role === 'transaction-area') edge.to = ['area', place.areaId];
                if (edge.role === 'transaction-referral') edge.from = ['area', place.areaId];
            }
            expect(verifyIntakeReadback(replacement, expected, observed)).toBe('unverified');
        });

    it('rejects a substituted region even with its correctly mapped owner', () => {
        const other = Object.keys(expected.ownerByRegion).find(key => key !== region);
        if (!other || plan.kind !== 'plan') throw new Error('Missing regional fixture');
        const owner = { ...plan.referral.owner, region: other };
        const replacement = { ...plan, referral: { ...plan.referral, owner } };
        const observed = sample();
        for (const deal of observed.deals) deal.owner = 'owner-two';
        expect(verifyIntakeReadback(replacement, expected, observed)).toBe('unverified');
    });

    it.each([
        { distinctIdentities: 2 }, { unresolved: 1 }, { conflicts: 1 }, { distinctIdentities: 0 },
        { resolution: 'ambiguous' }, { coverage: 'partial' }, { unresolved: undefined },
        { source: 'browser' }, { revision: 'resolution-v1' }, { requestId: 'other' },
        { customerKey: 'other' }, { contactId: 'other' }, { aliases: [] },
    ])('rejects unsafe identity proof despite a single matching Contact %#', patch => {
        const identityEvidence = { ...expected.identityEvidence, ...patch };
        expect(verifyIntakeReadback(plan, { ...expected, identityEvidence }, sample())).toBe('unverified');
    });

    it.each(['account', 'environment', 'form', 'revision'])('binds identity proof to target %s', field => {
        const identityEvidence = { ...expected.identityEvidence, target: { ...identity, [field]: 'other' } };
        expect(verifyIntakeReadback(plan, { ...expected, identityEvidence }, sample())).toBe('unverified');
    });

    it('requires independent proof and a current revision', () => {
        expect(verifyIntakeReadback(plan, { ...expected, identityEvidence: undefined }, sample())).toBe('unverified');
        expect(verifyIntakeReadback(plan, { ...expected, currentIdentityRevision: '' }, sample())).toBe('unverified');
    });

    it('accepts a unique new native customer without legacy identity fields', () => {
        const identityEvidence = { ...expected.identityEvidence, resolution: 'verified-new-native' };
        expect(verifyIntakeReadback(plan, { ...expected, identityEvidence }, sample())).toBe('verified');
    });

    it('leaves unrelated roles on the shared contact alone', () => {
        const observed = sample();
        observed.links.push({ requestId: 'other', from: ['contact', 'contact-one'],
            role: 'lender', to: ['deal', 'other-deal'] });
        observed.links.push({ requestId: 'previous', from: ['contact', 'contact-one'],
            role: 'customer-referral', to: ['deal', 'previous-deal'] });
        expect(check(observed)).toBe('verified');
    });

    it.each(['customers', 'deals', 'forward', 'reverse'])('requires complete %s coverage', field => {
        const observed = sample();
        for (const status of [undefined, 'unknown', 'partial']) {
            expect(check({ ...observed, coverage: { ...observed.coverage, [field]: status } })).toBe('unverified');
        }
    });

    it.each([
        { source: 'browser-callback' }, { requestId: 'other' }, { assignmentRevision: 'older' },
        { coverage: undefined }, { customers: [] }, { deals: [] }, { links: [] },
        { customers: [{ email: 'alex@example.test', contactId: 'contact-one' }] },
        { customers: [{ stableKey: 'customer-two', contactId: 'contact-one' }] },
        { customers: [{ stableKey: 'customer-one', contactId: 'contact-two' }] },
    ])('rejects incomplete or conflicting evidence %#', patch => {
        expect(check({ ...sample(), ...patch })).toBe('unverified');
    });

    it.each(['customers', 'deals'] as const)('rejects duplicate %s', field => {
        const observed = sample();
        expect(check({ ...observed, [field]: [...observed[field], ...observed[field]] })).toBe('unverified');
    });

    it.each(['account', 'environment', 'form', 'revision'])('checks target %s', key => {
        const observed = sample();
        expect(check({ ...observed, target: { ...observed.target, [key]: 'other' } })).toBe('unverified');
    });

    it.each(['requestId', 'dealId', 'title', 'owner', 'service'])('checks deal %s', key => {
        const observed = sample();
        expect(check({ ...observed, deals: [{ ...observed.deals[0], [key]: 'other' }] })).toBe('unverified');
    });

    it.each(sample().links.map((edge, index) => ({ index, role: edge.role })))(
        'requires exactly one correctly typed $role link', ({ index }) => {
            const observed = sample();
            const [edge] = observed.links.splice(index, 1);
            if (!edge) throw new Error('Missing fixture edge');
            expect(check(observed)).toBe('unverified');
            for (const patch of [
                { from: edge.to, to: edge.from }, { requestId: 'other' }, { role: 'lender' },
                { from: ['area', 'other'] }, { to: ['contact', 'other'] },
            ]) {
                expect(check({ ...observed, links: [...observed.links, { ...edge, ...patch }] })).toBe('unverified');
            }
            observed.links.push(edge, edge);
            expect(check(observed)).toBe('unverified');
        });

    it('rejects extra roles even with another request key on the same deal', () => {
        const observed = sample();
        observed.links.push({ requestId: 'other', from: ['deal', 'deal-one'],
            role: 'lender', to: ['contact', 'other'] });
        expect(check(observed)).toBe('unverified');
    });

    it('requires a separate owner mapping and a selected plan matching the retained area', () => {
        expect(verifyIntakeReadback(plan, { ...expected, ownerByRegion: {} }, sample())).toBe('unverified');
        const stateOnly = planAgentForm(entries, { ...envelope, original: { ...envelope.original, area: null } },
            { ...current, area: null }, { outcome: 'new' });
        const intake = planAgentForm(entries, envelope,
            { ...current, assignment: { ...current.assignment, status: 'placeholder' } }, { outcome: 'new' });
        for (const other of [stateOnly, intake, planAgentForm([], envelope, current, { outcome: 'new' })]) {
            expect(verifyIntakeReadback(other, expected, sample())).toBe('unverified');
        }
    });
});

describe('verified state-only intent', () => {
    const candidate = planAgentForm(entries, { ...envelope, original: { ...envelope.original, area: null } },
        { ...current, area: null }, { outcome: 'new' });
    const original = { ...expected.original, areaId: null, city: null, title: 'Alex Example - CO' };
    const retained = { ...expected, original };
    const snapshot = sample();
    const observed = {
        ...snapshot, links: snapshot.links.slice(0, 4),
        deals: snapshot.deals.map(deal => ({ ...deal, title: 'Alex Example - CO' })),
    };

    it('matches the generic plan with only reciprocal customer and agent links', () => {
        expect(candidate).toMatchObject({ kind: 'plan', referral: { area: null, title: 'Alex Example - CO' } });
        expect(verifyIntakeReadback(candidate, retained, observed)).toBe('verified');
    });

    it('rejects inherited area evidence even when both values are null', () => {
        const inherited = { ...original };
        Reflect.deleteProperty(inherited, 'areaId');
        Reflect.deleteProperty(inherited, 'city');
        Object.setPrototypeOf(inherited, { areaId: null, city: null });
        expect(verifyIntakeReadback(candidate, { ...retained, original: inherited }, observed)).toBe('unverified');
    });

    it.each(['areaId', 'city'] as const)('rejects %s accessors without reading them', field => {
        const get = vi.fn(() => null);
        const accessor = Object.defineProperty({ ...original }, field, { get });
        const verdict = verifyIntakeReadback(candidate, { ...retained, original: accessor }, observed);
        expect(get).not.toHaveBeenCalled();
        expect(verdict).toBe('unverified');
    });

    it('requires both explicit nulls and a known state', () => {
        for (const field of ['areaId', 'city', 'state']) {
            const incomplete = { ...original };
            Reflect.deleteProperty(incomplete, field);
            expect(verifyIntakeReadback(candidate, { ...expected, original: incomplete }, observed)).toBe('unverified');
        }
        for (const patch of [{ areaId: 'area-one' }, { city: 'Boulder' }, { state: '' }, { state: 'UT' }]) {
            expect(verifyIntakeReadback(candidate, { ...expected, original: { ...original, ...patch } }, observed))
                .toBe('unverified');
        }
    });

    it('holds extra Area, partial links, stale assignment and unresolved customer', () => {
        for (const links of [snapshot.links, ...observed.links.map((_, i) => observed.links.filter((_, j) => i !== j))]) {
            expect(verifyIntakeReadback(candidate, retained, { ...observed, links })).toBe('unverified');
        }
        expect(verifyIntakeReadback(candidate, retained, { ...observed, assignmentRevision: 'old' })).toBe('unverified');
        expect(verifyIntakeReadback(candidate, { ...retained,
            identityEvidence: { ...expected.identityEvidence, unresolved: 1 } }, observed)).toBe('unverified');
    });

    it('rejects injected area and coordinated title substitution', () => {
        if (candidate.kind !== 'plan') throw new Error('Expected plan');
        const changed = structuredClone(candidate);
        changed.request.context.area = current.area;
        expect(verifyIntakeReadback(changed, retained, observed)).toBe('unverified');
        const title = 'Alex Example - Boulder, CO';
        expect(verifyIntakeReadback({ ...candidate, referral: { ...candidate.referral, title } },
            { ...expected, original: { ...original, title } }, { ...observed, deals: snapshot.deals })).toBe('unverified');
    });
});

describe.each([false, true])('independent selected binding, state-only %s', stateOnly => {
    const form = stateOnly ? { ...envelope, original: { ...envelope.original, area: null } } : envelope;
    const context = stateOnly ? { ...current, area: null } : current;
    const original = stateOnly ? { ...expected.original, areaId: null, city: null, title: 'Alex Example - CO' }
        : expected.original;
    const retained = { ...expected, original };
    const observed = sample();
    if (stateOnly) {
        observed.links = observed.links.slice(0, 4);
        for (const deal of observed.deals) deal.title = 'Alex Example - CO';
    }
    const candidate = planAgentForm(entries, form, context, { outcome: 'new' });

    it.each(['email', 'mobilephone', 'consent', 'subject'])('holds a coherent replacement %s', field => {
        const answers = entries.map(([key, value]) => {
            if (field === 'email' && key === 'email') return [key, 'other@example.test'];
            if (field === 'subject' && key === 'firstname') return [key, 'Taylor'];
            return [key, value];
        });
        if (field === 'mobilephone') answers.push(['mobilephone', '2025550100']);
        const changed = planAgentForm(answers, field === 'consent' ? { ...form, optIn: true } : form,
            context, { outcome: 'new' });
        if (changed.kind !== 'plan') throw new Error('Expected valid replacement');
        const title = changed.referral.title;
        const matching = { ...observed, deals: observed.deals.map(deal => ({ ...deal, title })) };
        expect(verifyIntakeReadback(changed, { ...expected, original: { ...original, title } }, matching))
            .toBe('unverified');
    });

    it('checks request values, referral customer and top-level consent against the retained binding', () => {
        if (candidate.kind !== 'plan') throw new Error('Expected selected plan');
        const { request, referral } = candidate;
        for (const change of [
            { optIn: false },
            { request: { ...request, values: { ...request.values, phone: '2025550100' } } },
            { referral: { ...referral, customer: { ...referral.customer, email: 'other@example.test' } } },
        ]) {
            expect(verifyIntakeReadback({ ...candidate, ...change }, retained, observed)).toBe('unverified');
        }
    });

    it('requires a complete immutable snapshot', () => {
        for (const retainedBinding of [undefined, '{}', '{', 'null', original.retainedBinding.replace('"optIn":null,', '')]) {
            const incomplete = { ...original, retainedBinding } as typeof original;
            expect(verifyIntakeReadback(candidate, { ...expected, original: incomplete }, observed)).toBe('unverified');
        }
    });
});

it('requires the exact canonical original even when newly presented mobile formatting differs', () => {
    const saved = structuredClone(expected);
    const original = JSON.parse(saved.original.retainedBinding);
    original.fields.mobilephone = '+12025550100';
    saved.original.retainedBinding = JSON.stringify(original);
    const candidate = (mobile: string) =>
        planAgentForm([...entries, ['mobilephone', mobile]], envelope, current, { outcome: 'new' });
    const formatted = candidate('+1 (202) 555-0100');
    expect(verifyIntakeReadback(formatted, saved, sample())).toBe('verified');
    expect(verifyIntakeReadback(candidate('+12025550101'), saved, sample())).toBe('unverified');
    original.fields.mobilephone = '+1 (202) 555-0100';
    saved.original.retainedBinding = JSON.stringify(original);
    expect(verifyIntakeReadback(formatted, saved, sample())).toBe('unverified');
});
