import { expect, it, vi } from 'vitest';
import { planSelectedAgentForm } from '../selectedAgentForm';
import { createHubSpotSubmissionReader } from '../hubspotSubmissionReader';
import type { ClaimLookupGet } from '../hubspotClaimLookup';
import { recoverHubSpotCommittedSubmission } from '../hubspotCommittedRecovery';
import type { DealReadGet } from '../hubspotDealReadback';
import type { InitialReadEvidence } from '../hubspotInitialReadback';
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
    const selection = {
        ...scope, verified: true, identity: target, directoryVersion: 'directory-one', assignmentRevision: 'assignment-one',
        binding: { contact: '202', areaId: '302' }, transaction: area, regionalOwner,
    } as const;
    const current = {
        ...scope, verified: true, service: 'agent', directoryVersion: 'directory-one', coverageAreaId: '302',
        assignment: { ...partner, status: 'eligible' }, area: { ...scope, ...area, verified: true },
        ownerEvidence: { ...scope, environment: 'dev-test', account: 'sample', region: 'BETH',
            purpose: 'colorado-stand-in', source: 'independent-server', coverage: 'complete',
            matches: [{ ownerId: '401', active: true, assignable: true }] },
    } as const;
    const plan = planSelectedAgentForm(Object.entries(fields), selection, {
        ...scope, verified: true, service: 'agent', bucket: 'chose_an_agent', observed: target,
    }, current, { outcome: 'new' });
    if (plan.kind !== 'plan') throw new Error('Invalid synthetic request');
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
    const { requestId } = scope;
    const index = { environment: 'dev-test', account: 'sample', objectType: '2-999', revision: 'schema1',
        requestProperty: 'sample_request', evidenceProperty: 'sample_original' };
    const pin = { requestId, target, submissionKey: 'original-one', originalSelection: JSON.stringify(selection),
        retainedBinding: expected.original.retainedBinding, customerBinding: JSON.stringify(expected.identityEvidence) };
    const winner = { holderId: 'prior', originalSelection: pin.originalSelection,
        customerBinding: pin.customerBinding, retained: JSON.stringify(plan) };
    const marker = JSON.stringify({ index, native: pin, claim: winner });
    const custody = { coverage: 'complete' as const, records: [marker] };
    const body = { id: '501', archived: false, properties: {
        sample_request: requestId, sample_original: marker, intake_row_key: 'c-' + requestId,
    } };
    const responseClaim = { status: 200, redirected: false, headers: new Headers({ 'content-type': 'application/json' }),
        url: 'https://api.hubapi.com/crm/v3/objects/2-999/request-one?idProperty=sample_request&properties=sample_request%2Csample_original%2Cintake_row_key',
        json: async () => body };
    const receipt = { index, requestId, coverage: 'complete', consistency: 'strong' } as const;
    const claimGet = vi.fn<ClaimLookupGet['get']>(async () => ({ receipt, response: responseClaim }));
    const readMarker = vi.fn<ClaimLookupGet['readMarker']>(async () => structuredClone(custody));
    const claims: ClaimLookupGet = { authenticated: true, isolated: true, boundIndex: index, readMarker,
        inspect: async () => ({ ...index, purpose: 'dedicated-request-claims', unique: true, writable: true, immutable: true }),
        get: claimGet };
    const pair = { requestId, conversionId: 'original-one' };
    const admission = { source: 'independent-server', status: 'accepted', coverage: 'complete', target,
        byRequest: [pair], byConversion: [pair], originalSelection: pin.originalSelection, optIn: null };
    const values = Object.entries(fields).map(([name, value]) => ({ name, value }));
    const readPage = vi.fn(async () => ({ target, after: null, body: {
        results: [{ conversionId: 'original-one', submittedAt: 1500, pageUrl: '', values }],
    } }));
    const native = createHubSpotSubmissionReader({ target, requestId, fromMs: 1000, throughMs: 2000, maxPages: 1 },
        { isolated: true, boundTarget: target, readPage, readAdmission: async () => admission });
    const original = { index, native: pin, current, customer: {
        ...person, currentIdentityRevision: 'r1', identityEvidence: expected.identityEvidence,
    } };
    const settlement = { source: 'independent-server', status: 'committed', coverage: 'complete', requestId,
        evidence: marker, expected, commit: { ...winner, source: 'independent-commit', status: 'committed', requestId },
    } as const;
    const run = () => recoverHubSpotCommittedSubmission(original, settlement, { deal, relationships: pins, lifecycle },
        evidence, claims, native, deals, transport);
    return { run, readMarker, responseClaim, claimGet, receipt, body, get, readDeal, readPage, settlement, evidence,
        admission, values, current, initial, scalar, assigned, last, response, custody };
}

it('verifies the occupied request from the native receipt and the observed graph alone', async () => {
    const f = fixture();
    expect(await f.run()).toBe('verified');
    expect(f.claimGet).toHaveBeenCalledOnce();
    expect(f.readMarker).toHaveBeenCalledTimes(2);
    expect(f.readDeal).toHaveBeenCalledTimes(2);
    expect(f.get).toHaveBeenCalledTimes(6);
    expect(f.readPage).toHaveBeenCalledOnce();
    expect(await f.run()).toBe('verified');
});

it.each(['404', 'unsettled', 'unknown', 'other-request', 'claim-key', 'holder', 'custody', 'scalar',
    'missing-edge', 'wrong-edge', 'stage', 'lifecycle-404', 'assignment', 'coverage', 'native', 'admission',
    'injected-graph', 'drift'])('holds %s evidence', async fault => {
    const f = fixture();
    if (fault === '404') f.responseClaim.status = 404;
    if (fault === 'unknown') Object.assign(f.receipt, { consistency: 'unknown' });
    if (fault === 'unsettled') Object.assign(f.settlement, { status: 'pending' });
    if (fault === 'other-request') Object.assign(f.settlement.commit, { requestId: 'other' });
    if (fault === 'claim-key') Object.assign(f.body.properties, { sample_request: 'other' });
    if (fault === 'holder') Object.assign(f.settlement.commit, { holderId: 'other' });
    if (fault === 'custody') f.readMarker.mockResolvedValueOnce(f.custody).mockResolvedValueOnce({ coverage: 'complete', records: [] });
    if (fault === 'scalar') f.scalar.properties.dealname = 'Other';
    if (fault === 'missing-edge') f.last.results.length = 0;
    if (fault === 'wrong-edge') f.assigned.associationTypes[1]!.typeId = 23;
    if (fault === 'stage') f.initial.properties.dealstage = 'other';
    if (fault === 'lifecycle-404') f.response.status = 404;
    if (fault === 'assignment') Object.assign(f.current.assignment, { revision: 'other' });
    if (fault === 'coverage') Object.assign(f.evidence.coverage, { deals: 'partial' });
    if (fault === 'native') f.values[0]!.value = 'Other';
    if (fault === 'admission') f.admission.byConversion = [];
    if (fault === 'injected-graph') Object.assign(f.settlement, { observed: {} });
    if (fault === 'drift') f.response.json.mockImplementationOnce(async () => {
        Object.assign(f.settlement.commit, { status: 'pending' });
        return f.initial;
    });
    expect(await f.run()).toBe('hold');
});
