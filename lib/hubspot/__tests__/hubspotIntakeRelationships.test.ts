import { expect, it, vi } from 'vitest';
import { planAgentForm } from '../agentForm';
import { verifyInitialAgentReadback } from '../intakeReadback';
import { readHubSpotIntakeRelationships, type IntakeRelationshipGet, type IntakeRelationshipPins } from '../hubspotIntakeRelationships';

vi.mock('server-only', () => ({}));

function fixture() {
    const target = { environment: 'dev-test', account: 'sample', form: 'intro', revision: 'v1' } as const;
    const pins: IntakeRelationshipPins = {
        target: { ...target }, requestId: 'request-one', dealId: '101', customerId: '201', agentId: '202', areaId: '301',
        areaObjectType: '2-900001', forward: { default: 11, customer: 21, agent: 22 },
        reverse: { default: 12, customer: 23, agent: 24 },
        toArea: { category: 'USER_DEFINED', typeId: 31 }, fromArea: { category: 'USER_DEFINED', typeId: 32 },
    };
    const type = (typeId: number, label: string | null = null) =>
        ({ category: typeId < 20 ? 'HUBSPOT_DEFINED' : 'USER_DEFINED', typeId, label });
    const customer = { toObjectId: 201, associationTypes: [type(11), type(21, 'Sample')] };
    const agent = { toObjectId: 202, associationTypes: [type(22, 'Sample'), type(11)] };
    const area = { toObjectId: 301, associationTypes: [type(31)] };
    const buyer = { toObjectId: 101, associationTypes: [type(12), type(23, 'Reverse')] };
    const assigned = { toObjectId: 101, associationTypes: [type(12), type(24, 'Reverse')] };
    const location = { toObjectId: 101, associationTypes: [type(32)] };
    const next = { after: 'two+1', link: 'https://example.invalid/not-followed' };
    const contacts = { results: [agent, customer] };
    const areas = { results: [area] };
    const sibling = { toObjectId: 999, associationTypes: [type(12), type(24, 'Private neighbor')] };
    const reverse = { results: [sibling], paging: { next } };
    const last = { results: [buyer] };
    const pages = new Map<string, unknown>([
        ['deals/101/associations/contacts?limit=500', contacts],
        ['deals/101/associations/2-900001?limit=500', areas],
        ['contacts/201/associations/deals?limit=500', reverse],
        ['contacts/201/associations/deals?limit=500&after=two%2B1', last],
        ['contacts/202/associations/deals?limit=500', { results: [assigned] }],
        ['2-900001/301/associations/deals?limit=500', { results: [location] }],
    ]);
    const base = 'https://api.hubapi.com/crm/v4/objects/';
    const get = vi.fn<IntakeRelationshipGet['get']>(async (_, url) => {
        const body = pages.get(url.slice(base.length));
        if (!url.startsWith(base) || !body) throw new Error('Unavailable');
        return { target, visibility: 'complete', response: { url, status: 200, redirected: false,
            headers: new Headers({ 'content-type': 'application/json' }), json: async () => body } };
    });
    const transport = { isolated: true as const, boundTarget: target, get };
    const read = () => readHubSpotIntakeRelationships(pins, transport);
    return { read, pins, get, target, pages, base, contacts, areas, agent, customer, area, buyer, assigned,
        location, reverse, last, next, type };
}

it('returns six typed edges that compose with independently supplied initial readback', async () => {
    const f = fixture();
    const result = await f.read();
    if (result.status !== 'partial') throw new Error('Expected relationship evidence');
    expect(f.get.mock.calls).toEqual([...f.pages.keys()].map(path =>
        [f.target, f.base + path, { method: 'GET', redirect: 'error', cache: 'no-store' }]));
    expect(result.links).toHaveLength(6);
    expect(JSON.stringify(result)).not.toMatch(/999|Private neighbor|example.invalid/);
    const scope = { requestId: 'request-one', state: 'CO' } as const;
    const partner = { ...scope, agentId: '202', revision: 'assignment-one' };
    const area = { areaId: '301', city: 'Boulder' };
    const regionalOwner = { ...scope, environment: 'dev-test', account: 'sample', purpose: 'colorado-stand-in',
        region: 'BETH', ownerId: '401' } as const;
    const fields = { firstname: 'Alex', lastname: 'Example', email: 'alex@example.test', mobilephone: '',
        vpcs_destination_state: 'co', vpcs_customer_intake_bucket: 'chose_an_agent' };
    const plan = planAgentForm(Object.entries(fields), {
        ...scope, verified: true, service: 'agent', bucket: 'chose_an_agent', expected: f.target, observed: f.target,
        regionalOwner, original: { ...partner, verified: true, area },
    }, { ...scope, verified: true, service: 'agent', assignment: { ...partner, status: 'eligible' },
        area: { ...scope, ...area, verified: true } }, { outcome: 'new' });
    const person = { requestId: 'request-one', customerKey: 'person', contactId: '201' };
    const expected = {
        ...person, currentIdentityRevision: 'r1', identityEvidence: { ...person, target: f.target, source: 'independent-server',
            coverage: 'complete', resolution: 'verified-existing', revision: 'r1', distinctIdentities: 1, unresolved: 0, conflicts: 0 },
        dealId: '101', ownerByRegion: { BETH: '401' },
        original: { ...area, target: f.target, assignmentRevision: 'assignment-one', state: 'CO', agentId: '202',
            region: 'BETH', title: 'Alex Example - Boulder, CO', retainedBinding: JSON.stringify({
                identity: f.target, requestId: 'request-one', optIn: null, regionalOwner, fields,
            }) },
    };
    expect(verifyInitialAgentReadback(plan, expected, {
        source: 'independent-readback', target: result.target, requestId: result.requestId, assignmentRevision: 'assignment-one',
        coverage: { customers: 'complete', deals: 'complete', ...result.coverage }, links: result.links,
        customers: [{ stableKey: 'person', contactId: '201' }],
        deals: [{ requestId: 'request-one', dealId: '101', title: 'Alex Example - Boulder, CO', service: 'agent',
            owner: '401', pipeline: 'Customer transactions', stage: 'New Lead', agentStatus: 'Pending', state: 'CO' }],
    })).toBe('verified');
});

it.each(['customer', 'agent', 'reverse-customer', 'reverse-agent', 'default', 'extra-role', 'category',
    'area', 'inverse-area', 'area-label', 'extra-area', 'competing', 'extra-on-next', 'wrong-deal', 'unsafe-id',
    'duplicate', 'cursor-loop', 'incomplete', 'missing-reverse'])('holds %s graph', async fault => {
    const f = fixture();
    if (fault === 'customer') f.customer.associationTypes[1]!.typeId = 22;
    if (fault === 'agent') f.agent.associationTypes[0]!.typeId = 21;
    if (fault === 'reverse-customer') f.buyer.associationTypes[1]!.typeId = 24;
    if (fault === 'reverse-agent') f.assigned.associationTypes[1]!.typeId = 23;
    if (fault === 'default') f.assigned.associationTypes.shift();
    if (fault === 'extra-role') f.agent.associationTypes.push(f.type(21, 'Other'));
    if (fault === 'category') f.customer.associationTypes[1]!.category = 'HUBSPOT_DEFINED';
    if (fault === 'area') f.area.associationTypes[0]!.typeId = 32;
    if (fault === 'inverse-area') f.location.associationTypes.push(f.type(32));
    if (fault === 'area-label') f.area.associationTypes[0]!.label = 'Extra';
    if (fault === 'extra-area') f.areas.results.push({ ...f.area, toObjectId: 302 });
    if (fault === 'competing') f.contacts.results.push({ ...f.agent, toObjectId: 203 });
    if (fault === 'extra-on-next') {
        Object.assign(f.contacts, { paging: { next: f.next } });
        f.pages.set('deals/101/associations/contacts?limit=500&after=two%2B1',
            { results: [{ ...f.agent, toObjectId: 203 }] });
    }
    if (fault === 'wrong-deal') f.location.toObjectId = 102;
    if (fault === 'unsafe-id') f.agent.toObjectId = Number.MAX_SAFE_INTEGER + 1;
    if (fault === 'duplicate') f.reverse.results.push(f.buyer);
    if (fault === 'cursor-loop') Object.assign(f.last, { paging: { next: f.next } });
    if (fault === 'incomplete') Object.assign(f.last, { paging: {} });
    if (fault === 'missing-reverse') f.last.results.length = 0;
    expect(await f.read()).toEqual({ status: 'held' });
});

it.each(['collision', 'self', 'target', 'partial', 'redirect', 'visibility', 'drift', 'unavailable'])(
    'holds %s without exposing remote answers', async fault => {
        const f = fixture();
        if (fault === 'self') f.pins.agentId = f.pins.customerId;
        if (fault === 'collision') f.pins.forward.agent = f.pins.forward.customer;
        const get = f.get.getMockImplementation()!;
        f.get.mockImplementationOnce(async (...args) => {
            const result = await get(...args);
            if (fault === 'target') result.target = { ...result.target, account: 'other' };
            if (fault === 'partial') Object.assign(result.response, { status: 206 });
            if (fault === 'redirect') Object.assign(result.response, { redirected: true });
            if (fault === 'visibility') Object.assign(result, { visibility: 'partial' });
            if (fault === 'drift') f.pins.agentId = '203';
            if (fault === 'unavailable') throw new Error('Private neighbor');
            return result;
        });
        expect(await f.read()).toEqual({ status: 'held' });
        if (fault === 'self' || fault === 'collision') expect(f.get).not.toHaveBeenCalled();
    });

function nullDirections() {
    const f = fixture();
    for (const row of [f.customer, f.agent, f.area, f.buyer, f.assigned, f.location, ...f.reverse.results]) {
        for (const type of row.associationTypes) {
            Object.assign(type, { fromObjectTypeId: null, toObjectTypeId: null });
        }
    }
    return f;
}

it('preserves the six typed edges when both optional direction hints are explicitly null', async () => {
    const expected = await fixture().read();
    expect(expected.status).toBe('partial');
    expect(await nullDirections().read()).toEqual(expected);
});

it.each(['missing', 'partial', 'reversed', 'wrong-area', 'extra', 'wrong-role', 'mixed'])(
    'holds %s evidence on a five-field association response', async fault => {
        const f = nullDirections();
        const role = f.customer.associationTypes[1]!;
        if (fault === 'mixed') {
            Reflect.deleteProperty(f.location.associationTypes[0]!, 'fromObjectTypeId');
            Reflect.deleteProperty(f.location.associationTypes[0]!, 'toObjectTypeId');
        }
        if (fault === 'missing') Reflect.deleteProperty(role, 'fromObjectTypeId');
        if (fault === 'partial') Object.assign(role, { toObjectTypeId: '0-1' });
        if (fault === 'reversed') Object.assign(role, { fromObjectTypeId: '0-1', toObjectTypeId: '0-3' });
        if (fault === 'wrong-area') Object.assign(f.location.associationTypes[0]!,
            { fromObjectTypeId: '2-999999', toObjectTypeId: '0-3' });
        if (fault === 'extra') Object.assign(role, { other: null });
        if (fault === 'wrong-role') role.typeId = f.pins.forward.agent;
        expect(await f.read()).toEqual({ status: 'held' });
    });
