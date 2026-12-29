import { expect, it, vi } from 'vitest';
import { planAgentForm } from '../agentForm';
import type { DealReadGet } from '../hubspotDealReadback';
import { readHubSpotInitialReadback, type InitialReadEvidence } from '../hubspotInitialReadback';
import { type IntakeRelationshipGet, type IntakeRelationshipPins } from '../hubspotIntakeRelationships';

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
    const areaEdge = { toObjectId: 301, associationTypes: [type(31)] };
    const buyer = { toObjectId: 101, associationTypes: [type(12), type(23, 'Reverse')] };
    const assigned = { toObjectId: 101, associationTypes: [type(12), type(24, 'Reverse')] };
    const location = { toObjectId: 101, associationTypes: [type(32)] };
    const next = { after: 'two+1', link: 'https://example.invalid/not-followed' };
    const contacts = { results: [agent, customer] };
    const areas = { results: [areaEdge] };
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
    const scope = { requestId: 'request-one', state: 'CO' } as const;
    const partner = { ...scope, agentId: '202', revision: 'assignment-one' };
    const area = { areaId: '301', city: 'Boulder' };
    const regionalOwner = { ...scope, environment: 'dev-test', account: 'sample', purpose: 'colorado-stand-in',
        region: 'BETH', ownerId: '401' } as const;
    const fields = { firstname: 'Alex', lastname: 'Example', email: 'alex@example.test', mobilephone: '',
        vpcs_destination_state: 'co', vpcs_customer_intake_bucket: 'chose_an_agent' };
    const plan = planAgentForm(Object.entries(fields), {
        ...scope, verified: true, service: 'agent', bucket: 'chose_an_agent', expected: target, observed: target,
        regionalOwner, original: { ...partner, verified: true, area },
    }, { ...scope, verified: true, service: 'agent', assignment: { ...partner, status: 'eligible' },
        area: { ...scope, ...area, verified: true } }, { outcome: 'new' });
    const person = { requestId: 'request-one', customerKey: 'person', contactId: '201' };
    const expected = {
        ...person, currentIdentityRevision: 'r1', identityEvidence: { ...person, target: target, source: 'independent-server',
            coverage: 'complete', resolution: 'verified-existing', revision: 'r1', distinctIdentities: 1, unresolved: 0, conflicts: 0 },
        dealId: '101', ownerByRegion: { BETH: '401' },
        original: { ...area, target: target, assignmentRevision: 'assignment-one', state: 'CO', agentId: '202',
            region: 'BETH', title: 'Alex Example - Boulder, CO', retainedBinding: JSON.stringify({
                identity: target, requestId: 'request-one', optIn: null, regionalOwner, fields,
            }) },
    };
    const requestProperty = 'sample_request';
    const deal = { target: { ...target }, requestProperty, expected: {
        dealId: '101', requestId: 'request-one', owner: '401', title: 'Alex Example - Boulder, CO',
    } };
    const lifecycle = { target: { ...target }, service: 'agent' as const, pipeline: 'sample-pipe', stage: 'sample-stage' };
    const evidence: InitialReadEvidence = {
        source: 'independent-readback', target: { ...target }, requestId: 'request-one',
        coverage: { customers: 'complete', deals: 'complete' },
        customers: [{ stableKey: 'person', contactId: '201' }], deals: [{ dealId: '101', service: 'agent' }],
        assignment: { revision: 'assignment-one', agentId: '202', status: 'eligible' },
    };
    const scalar = { id: '101', archived: false, properties: {
        sample_request: 'request-one', dealname: 'Alex Example - Boulder, CO', hubspot_owner_id: '401',
    } };
    const initial = { id: '101', archived: false, properties: {
        sample_request: 'request-one', dealname: 'Alex Example - Boulder, CO', hubspot_owner_id: '401',
        pipeline: 'sample-pipe', dealstage: 'sample-stage', vpcs_agent_acceptance_status: 'pending',
        vpcs_destination_state: 'co',
    } };
    const root = 'https://api.hubapi.com/crm/v3/objects/deals/';
    const projection = 'properties=sample_request%2Cdealname%2Chubspot_owner_id';
    const byRequest = root + 'request-one?idProperty=sample_request&' + projection;
    const byId = root + '101?' + projection + '%2Cpipeline%2Cdealstage%2Cvpcs_agent_acceptance_status%2Cvpcs_destination_state';
    const response = { status: 200, redirected: false, url: byId, headers: new Headers({ 'content-type': 'application/json' }),
        json: vi.fn(async () => initial) };
    const final = { target: { ...target }, response };
    const readDeal = vi.fn<DealReadGet['get']>(async (_, url) => {
        if (url === byId) return final;
        if (url !== byRequest) throw new Error('Unexpected GET');
        return { target, response: { ...response, status: 200, redirected: false, url,
            headers: new Headers({ 'content-type': 'application/json' }), json: async () => scalar } };
    });
    const deals = { isolated: true as const, boundTarget: target, uniqueDealProperty: requestProperty, get: readDeal };
    const read = () => readHubSpotInitialReadback(plan, expected, { deal, lifecycle, relationships: pins },
        evidence, deals, transport);
    return { read, deal, evidence, lifecycle, initial, final, target, pins, expected, scalar,
        get, readDeal, byRequest, byId, assigned, last, contacts };
}

it('combines both real partial readers and the known-ID lifecycle GET with independent proof', async () => {
    const f = fixture();
    expect(await f.read()).toBe('verified');
    expect(f.readDeal.mock.calls).toEqual([f.byRequest, f.byId].map(url =>
        [f.target, url, { method: 'GET', redirect: 'error', cache: 'no-store' }]));
    expect(f.get).toHaveBeenCalledTimes(6);
    expect(f.final.response.json).toHaveBeenCalledOnce();
});

it.each(['sample_request', 'dealname', 'hubspot_owner_id', 'pipeline', 'dealstage',
    'vpcs_agent_acceptance_status', 'vpcs_destination_state'])('requires exact observed %s', async field => {
    for (const value of [undefined, 'other']) {
        const f = fixture();
        if (value === undefined) Reflect.deleteProperty(f.initial.properties, field);
        else Object.assign(f.initial.properties, { [field]: value });
        expect(await f.read()).toBe('unverified');
    }
});

it.each(['partial', 'redirect', 'account', 'response-id', 'system-id', 'archived', 'same-region', 'accepted',
    'scalar', 'inverse', 'extra-agent', 'missing-link', 'drift', 'error'])('holds %s reads', async fault => {
    const f = fixture();
    if (fault === 'partial') f.final.response.status = 206;
    if (fault === 'redirect') f.final.response.redirected = true;
    if (fault === 'account') Object.assign(f.final.target, { account: 'other' });
    if (fault === 'response-id') f.initial.id = '102';
    if (fault === 'system-id') Object.assign(f.initial.properties, { hs_object_id: '102' });
    if (fault === 'archived') f.initial.archived = true;
    if (fault === 'same-region') f.initial.properties.vpcs_destination_state = 'wy';
    if (fault === 'accepted') f.initial.properties.vpcs_agent_acceptance_status = 'accepted';
    if (fault === 'scalar') f.scalar.properties.sample_request = 'other';
    if (fault === 'inverse') f.assigned.associationTypes.pop();
    if (fault === 'extra-agent') f.contacts.results.push({ ...f.contacts.results[0]!, toObjectId: 203 });
    if (fault === 'missing-link') f.last.results.length = 0;
    if (fault === 'drift') f.final.response.json.mockImplementationOnce(async () => {
        f.evidence.assignment.revision = 'other';
        return f.initial;
    });
    if (fault === 'error') f.final.response.json.mockRejectedValueOnce(new Error('unavailable'));
    expect(await f.read()).toBe('unverified');
});

it.each(['customer', 'deal', 'coverage', 'missing', 'service', 'mapping', 'revision', 'agent', 'assignment',
    'target', 'form', 'identity', 'request', 'owner'])('rejects independent %s mismatch', async fault => {
    const f = fixture();
    if (fault === 'customer') f.evidence.customers[0].contactId = '202';
    if (fault === 'deal') Object.assign(f.evidence, { deals: [...f.evidence.deals, ...f.evidence.deals] });
    if (fault === 'coverage') Object.assign(f.evidence.coverage, { deals: 'partial' });
    if (fault === 'missing') Reflect.deleteProperty(f.evidence, 'customers');
    if (fault === 'service') Object.assign(f.evidence.deals[0], { service: 'lender' });
    if (fault === 'mapping') Reflect.deleteProperty(f.lifecycle, 'pipeline');
    if (fault === 'revision') f.evidence.assignment.revision = 'other';
    if (fault === 'agent') f.evidence.assignment.agentId = '203';
    if (fault === 'assignment') Object.assign(f.evidence.assignment, { status: 'ineligible' });
    if (fault === 'target') f.pins.target.account = 'other';
    if (fault === 'form') Object.assign(f.lifecycle.target, { revision: 'other' });
    if (fault === 'identity') f.expected.currentIdentityRevision = 'stale';
    if (fault === 'request') f.evidence.requestId = 'other';
    if (fault === 'owner') f.deal.expected.owner = '402';
    expect(await f.read()).toBe('unverified');
});
