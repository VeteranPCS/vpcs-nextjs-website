import { createDevTestReferralRoutes, type DevTestReferralRuntime } from '../devTestReferralRoutes';
import { POST as reserveClosed } from '../../../app/api/v1/hubspot/agent-reservations/route';
import { POST as confirmClosed } from '../../../app/api/v1/hubspot/agent-confirmations/route';
import type { DealReadGet } from '../hubspotDealReadback';
import type { InitialReadEvidence } from '../hubspotInitialReadback';
import type { IntakeRelationshipGet, IntakeRelationshipPins } from '../hubspotIntakeRelationships';
import type { SelectedAgentClaim } from '../claimSelectedAgent';
import { sources } from '../websiteAgentFields';
import { expect, it, vi } from 'vitest';
import { buildAgentCardLink, resolveAgentCardLink } from '../agentCardLink';
import { prepareWebsiteAgentAnswers } from '../websiteAgentAnswers';

vi.mock('server-only', () => ({}));

const choice = { alias: 'aspen', state: 'CO', area: 'Boulder' };
const aspen = { alias: 'aspen', displayName: 'Sam Example', imageUrl: '/aspen.webp' };
const birch = { ...aspen, alias: 'birch', displayName: 'Jo Example' };
const cards = { directory: { CO: { Boulder: [birch, aspen], South: [aspen] } }, matchingAreas: [] };
const href = buildAgentCardLink(cards, choice);
const scope = { requestId: 'bbbbbbbb-0000-4000-8000-000000000002', state: 'CO' } as const;
const identity = { environment: 'dev-test', account: '900000001', form: 'aaaaaaaa-bbbb-4ccc-8ddd-000000000001', revision: 'v1' } as const;
const region = { ...scope, environment: 'dev-test', account: '900000001', purpose: 'colorado-stand-in', region: 'BETH' } as const;
const regionalOwner = { ...region, ownerId: '401' };
const transaction = { areaId: '301', city: 'Boulder' };
const binding = { contact: '202', areaId: 'coverage-one' };
const directoryVersion = 'directory-one';
const originalSelection = JSON.stringify({ ...scope, verified: true, identity, assignmentRevision: 'assignment-one',
    directoryVersion, regionalOwner, transaction, binding });
const reviewed = JSON.stringify({ choice, originalSelection });
const current = { ...scope, verified: true, service: 'agent', directoryVersion,
    coverageAreaId: binding.areaId, assignment: { ...scope, agentId: binding.contact, revision: 'assignment-one', status: 'eligible' },
    area: { ...scope, ...transaction, verified: true }, ownerEvidence: { ...region, source: 'independent-server',
        coverage: 'complete', matches: [{ ownerId: '401', active: true, assignable: true }] } } as const;
const form = { ...scope, verified: true, service: 'agent', observed: identity, bucket: 'chose_an_agent' } as const;
const directory = {
    snapshot: { targetVersion: directoryVersion, confirmAgentCard(link: string, confirmed: typeof choice) {
        return { ...aspen, ...resolveAgentCardLink(cards, link, confirmed) };
    } },
    resolverForCard: () => Object.defineProperty(() => binding, 'matchesTarget', {
        value: (env: string, account: string, version: string) =>
            env === identity.environment && account === identity.account && version === directoryVersion,
    }),
};
const retainedAttempt = 'aaaaaaaa-0000-4000-8000-000000000001';
const server = { directory, reviewed, form, current, retainedAttempt, evidence: { outcome: 'new' } } as const;

const full = {
    firstName: 'Alex', lastName: 'Example', email: 'alex@example.test', state: 'CO',
    currentBase: 'North / A', destinationBase: 'Elsewhere, WY', howDidYouHear: 'Other',
    tellusMore: 'Résumé night', additionalComments: 'First line\nSecond line', submission_attempt_id: retainedAttempt,
};

async function fixture(phoneOnly = false, sourceLabel = 'Other') {
    const website = { ...full, howDidYouHear: sourceLabel, ...(phoneOnly && { email: '', phone: '3035550100' }) };
    const args: Parameters<typeof prepareWebsiteAgentAnswers> = [href, choice, Object.entries(website), server];
    const candidate = await prepareWebsiteAgentAnswers(...args);
    if (typeof candidate === 'string') throw new Error();
    const { answers } = JSON.parse(candidate.retained);
    const action = { ...answers, submission_attempt_id: retainedAttempt };
    const requestId = scope.requestId;
    const submissionKey = 'conversion-one';
    const reference = '1234567890abcdef1234567890abcdef';
    const blanks = { mobilephone: 'omitted', vpcs_how_heard: 'empty', vpcs_how_heard_details: 'omitted',
        vpcs_additional_comments: 'empty' } as const;
    const pin = { requestId, submissionKey, target: identity, retained: candidate.retained, reference, blanks };
    const field = 'synthetic_join';
    const profile = { source: 'independent-server', coverage: 'complete', target: identity, requestId, originalSelection,
        fields: ['firstname', 'lastname', 'email', 'vpcs_current_base', 'vpcs_destination_state',
            'vpcs_destination_base', 'vpcs_customer_intake_bucket', 'mobilephone', 'vpcs_how_heard',
            'vpcs_how_heard_details', 'vpcs_additional_comments', field],
        options: Object.fromEntries(sources), blanks: { ...blanks } };
    const values = Object.entries({
        firstname: full.firstName, lastname: full.lastName, email: full.email, vpcs_current_base: full.currentBase,
        vpcs_destination_state: 'co', vpcs_destination_base: full.destinationBase,
        vpcs_customer_intake_bucket: 'chose_an_agent', vpcs_how_heard: 'other',
        vpcs_how_heard_details: full.tellusMore,
        vpcs_additional_comments: website.additionalComments, [field]: reference,
    }).map(([name, value]) => ({ name, value }));
    const window = { target: identity, requestId, field, fromMs: 1100, throughMs: 1900, maxPages: 1 };
    const reservation = { source: 'independent-server', status: 'reserved', target: identity, requestId,
        field, reference, reservedAtMs: 1100, expiresAtMs: 2000 } as const;
    const pair = { requestId, conversionId: submissionKey };
    const admission = { source: 'independent-server', status: 'accepted', target: identity, coverage: 'complete',
        byRequest: [pair], byConversion: [pair], originalSelection, optIn: null };
    const readPage = vi.fn(async () => ({ target: identity, after: null, body: {
        results: [{ conversionId: submissionKey, submittedAt: 1600, pageUrl: '', values }],
    } }));
    const inspect = vi.fn<() => unknown>(() => profile);

    const origin = 'https://example.test';
    const common = { website: args, action, inspect, reservation, blanks, retained: candidate.retained };
    const g = graph();
    const { dealId, ...relationships } = g.pins;
    const configured = { relationships, lifecycle: g.lifecycle, uniqueDealProperty: g.deal.requestProperty };
    const { person, expected } = g;
    const customer = { ...person, identityEvidence: expected.identityEvidence, currentIdentityRevision: 'r1' };
    const accepted = { source: 'independent-server', status: 'accepted', matches: 1, originalSelection,
        customerBinding: JSON.stringify(customer.identityEvidence), binding: JSON.parse(expected.original.retainedBinding) } as const;
    const source = { isolated: true, boundTarget: identity, readPage, readAdmission: async () => admission,
        coverage: { target: identity, fromMs: 1100, throughMs: 1900, coverage: 'complete' } } as const;
    const records: string[] = [];
    let winner: SelectedAgentClaim | undefined;
    let committed = false;
    const create = vi.fn(async (owned: SelectedAgentClaim, command: { body: string }) => {
        if (committed || owned !== winner || JSON.parse(command.body).properties.sample_request !== requestId)
            throw new Error();
        committed = true;
    });
    const published = { deployment: 'hubspot-dev-test', protection: 'protected', purpose: 'synthetic-only',
        status: 'published', target: identity,
        heldOriginal: { form: 'aaaaaaaa-bbbb-4ccc-8ddd-000000000002', revision: 'held' } } as const;
    const markers: string[] = [];
    const starts: { requestId: string; marker: string; startedAtMs: number }[] = [];
    const nativePost = vi.fn<DevTestReferralRuntime['native']['post']>(async url => ({
        status: 200, url, redirected: false, headers: new Headers({ 'content-type': 'application/json' }),
        json: async () => ({ inlineMessage: 'Sample' }),
    }));
    const runtime: DevTestReferralRuntime = {
        native: {
            inspectPublished: () => published, nowMs: () => 1400, timeoutMs: 1000,
            post(url, init, local) {
                starts.push({ ...local, startedAtMs: this.nowMs() });
                return nativePost(url, init, local);
            },
            async readStart() { return { coverage: 'complete', records: structuredClone(starts) }; },
            custody: {
                async createOnce(id, ref, marker) {
                    if (id !== requestId || ref !== retainedAttempt || markers.length) return null;
                    markers.push(marker);
                    return marker;
                },
                async readMarker() { return { coverage: 'complete', records: markers }; },
            },
        },
        origin, target: identity, gate: () => ({ origin, target: identity, environment: 'hubspot-dev-test' }),
        current: () => true,
        store: {
            async createOnce(id, ref, record) {
                if (id !== requestId || ref !== retainedAttempt || records.length) return null;
                records.push(record);
                return record;
            },
            async readMarker() { return { coverage: 'complete', records }; },
        },
        admit: async () => common,
        resolve: async () => ({
            ...common, pin, window, source, customer, accepted, configured, verified: structuredClone(configured),
            work: committed ? 'committed' : 'initial',
            claims: { async createIfAbsent(id, claim) {
                if (winner) return { status: 'exists' };
                winner = claim;
                return { status: 'created', requestId: id, claim };
            } },
            consumeAndCreate: create,
            async readCommit() {
                if (!committed || !winner || dealId !== expected.dealId) return null;
                return { winner, commit: { ...winner, requestId, source: 'independent-commit', status: 'committed' },
                    expected, pins: { deal: g.deal, lifecycle: g.lifecycle, relationships: g.pins },
                    evidence: g.evidence, deals: g.deals, associations: g.transport };
            },
        }),
    };
    const request = (path: string, data: unknown) => new Request(origin + '/api/v1/hubspot/agent-' + path, {
        method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(data),
    });
    const wire = Object.entries({
        firstname: website.firstName, lastname: website.lastName, email: website.email,
        ...(phoneOnly && { mobilephone: '3035550100' }),
        vpcs_destination_base: website.destinationBase, vpcs_destination_state: 'co',
        vpcs_customer_intake_bucket: 'chose_an_agent', vpcs_current_base: website.currentBase,
        ...(sourceLabel && { vpcs_how_heard: sourceLabel.toLowerCase() }),
        vpcs_how_heard_details: website.tellusMore, vpcs_additional_comments: website.additionalComments,
        submission_attempt_id: retainedAttempt,
    });
    const reserve = (data: unknown = wire) => createDevTestReferralRoutes(runtime).reserve(request('reservations', data));
    const confirm = (data: unknown = { requestRef: reference }) =>
        createDevTestReferralRoutes(runtime).confirm(request('confirmations', data));
    return { published, markers, starts, nativePost, wire, reserve, confirm, request, runtime, records, create, reference, values, profile, g, args, admission };
}

function graph() {
    const target = { environment: 'dev-test', account: '900000001', form: 'aaaaaaaa-bbbb-4ccc-8ddd-000000000001', revision: 'v1' } as const;
    const pins: IntakeRelationshipPins = {
        target: { ...target }, requestId: 'bbbbbbbb-0000-4000-8000-000000000002', dealId: '101', customerId: '201', agentId: '202', areaId: '301',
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
    const scope = { requestId: 'bbbbbbbb-0000-4000-8000-000000000002', state: 'CO' } as const;
    const area = { areaId: '301', city: 'Boulder' };
    const regionalOwner = { ...scope, environment: 'dev-test', account: '900000001', purpose: 'colorado-stand-in',
        region: 'BETH', ownerId: '401' } as const;
    const fields = { firstname: 'Alex', lastname: 'Example', email: 'alex@example.test', mobilephone: '',
        vpcs_destination_state: 'co', vpcs_customer_intake_bucket: 'chose_an_agent', vpcs_destination_base: 'Elsewhere, WY' };
    const person = { requestId: 'bbbbbbbb-0000-4000-8000-000000000002', customerKey: 'person', contactId: '201' };
    const expected = {
        ...person, currentIdentityRevision: 'r1', identityEvidence: { ...person, target: target, source: 'independent-server',
            coverage: 'complete', resolution: 'verified-existing', revision: 'r1', distinctIdentities: 1, unresolved: 0, conflicts: 0 },
        dealId: '101', ownerByRegion: { BETH: '401' },
        original: { ...area, target: target, assignmentRevision: 'assignment-one', state: 'CO', agentId: '202',
            region: 'BETH', title: 'Alex Example - Boulder, CO', retainedBinding: JSON.stringify({
                identity: target, requestId: 'bbbbbbbb-0000-4000-8000-000000000002', optIn: null, regionalOwner, fields,
            }) },
    };
    const requestProperty = 'sample_request';
    const deal = { target: { ...target }, requestProperty, expected: {
        dealId: '101', requestId: 'bbbbbbbb-0000-4000-8000-000000000002', owner: '401', title: 'Alex Example - Boulder, CO',
    } };
    const lifecycle = { target: { ...target }, service: 'agent' as const, pipeline: 'sample-pipe', stage: 'sample-stage' };
    const evidence: InitialReadEvidence = {
        source: 'independent-readback', target: { ...target }, requestId: 'bbbbbbbb-0000-4000-8000-000000000002',
        coverage: { customers: 'complete', deals: 'complete' },
        customers: [{ stableKey: 'person', contactId: '201' }], deals: [{ dealId: '101', service: 'agent' }],
        assignment: { revision: 'assignment-one', agentId: '202', status: 'eligible' },
    };
    const scalar = { id: '101', archived: false, properties: {
        sample_request: 'bbbbbbbb-0000-4000-8000-000000000002', dealname: 'Alex Example - Boulder, CO', hubspot_owner_id: '401',
    } };
    const initial = { id: '101', archived: false, properties: {
        sample_request: 'bbbbbbbb-0000-4000-8000-000000000002', dealname: 'Alex Example - Boulder, CO', hubspot_owner_id: '401',
        pipeline: 'sample-pipe', dealstage: 'sample-stage', vpcs_agent_acceptance_status: 'pending',
        vpcs_destination_state: 'co',
    } };
    const root = 'https://api.hubapi.com/crm/v3/objects/deals/';
    const projection = 'properties=sample_request%2Cdealname%2Chubspot_owner_id';
    const byRequest = root + 'bbbbbbbb-0000-4000-8000-000000000002?idProperty=sample_request&' + projection;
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

    return { person, pins, expected, deal, lifecycle, evidence, deals, transport, initial, assigned };
}

it('keeps both route exports closed without independent server authority', async () => {
    const f = await fixture();
    expect((await reserveClosed(f.request('reservations', []))).status).toBe(503);
    expect((await confirmClosed(f.request('confirmations', {}))).status).toBe(503);
});

it('reserves full answers once and verifies one Boulder Deal after browser loss and replay', async () => {
    const f = await fixture();
    const response = await f.reserve();
    expect(response.status).toBe(201);
    expect(await response.text()).toBe(JSON.stringify({ status: 'reserved', requestRef: f.reference }));
    expect((await f.reserve()).status).toBe(409);
    expect(f.records[0]).toContain('Résumé night');
    expect(f.create).not.toHaveBeenCalled();
    const replies = await Promise.all([f.confirm(), f.confirm()]);
    expect(replies.map(r => r.status).sort()).toEqual([200, 409]);
    expect(await (await f.confirm()).json()).toEqual({ status: 'verified' });
    expect(f.create).toHaveBeenCalledOnce();
    expect(JSON.parse(f.create.mock.calls[0]![1].body).properties.dealname).toBe('Alex Example - Boulder, CO');
    f.g.assigned.associationTypes.pop();
    expect((await f.confirm()).status).toBe(409);
    expect(f.create).toHaveBeenCalledOnce();
});

it('holds phone only, unsupported profile, altered answers and browser claims', async () => {
    const f = await fixture(true);
    expect((await f.reserve()).status).toBe(409);
    const g = await fixture();
    expect((await g.reserve([...g.wire, ['vpcs_destination_state', 'co']])).status).toBe(409);
    g.profile.fields.pop();
    expect((await g.reserve()).status).toBe(409);
    expect(g.records).toHaveLength(0);
    const h = await fixture();
    expect((await h.confirm()).status).toBe(409);
    expect((await h.reserve()).status).toBe(201);
    expect((await h.confirm({ requestRef: h.reference, success: true })).status).toBe(409);
    h.values.find(v => v.name === 'vpcs_current_base')!.value = 'Changed';
    expect((await h.confirm()).status).toBe(409);
    expect(h.create).not.toHaveBeenCalled();
});

it('does not issue a second operation after an uncertain dispatch', async () => {
    const f = await fixture();
    await f.reserve();
    f.create.mockRejectedValueOnce(new Error('Lost reply'));
    expect((await f.confirm()).status).toBe(409);
    expect((await f.confirm()).status).toBe(409);
    expect(f.create).toHaveBeenCalledOnce();
});

it('holds a revoked gate before reservation and never dispatches for an ambiguous conversion', async () => {
    const f = await fixture();
    f.runtime.gate = () => null;
    expect((await f.reserve()).status).toBe(503);
    expect(f.records).toHaveLength(0);
    const g = await fixture();
    expect((await g.reserve()).status).toBe(201);
    g.admission.byRequest.push(g.admission.byRequest[0]!);
    expect((await g.confirm()).status).toBe(409);
    expect(g.create).not.toHaveBeenCalled();
});

it.each(['', 'Google'])('rejects hidden source details before reservation for "%s"', async source => {
    const f = await fixture(false, source);
    expect((await f.reserve()).status).toBe(409);
    expect(f.records).toHaveLength(0);
});

it('accepts only the reviewed ordered wire body and requestRef confirmation', async () => {
    const f = await fixture();
    expect((await f.reserve(f.args[2])).status).toBe(409);
    expect((await f.reserve([...f.wire].reverse())).status).toBe(409);
    expect((await f.reserve()).status).toBe(201);
    expect((await f.confirm({ reference: f.reference })).status).toBe(409);
    expect(f.create).not.toHaveBeenCalled();
    expect(await (await f.confirm()).text()).toBe('{"status":"verified"}');
});

it('posts only the canonical Contact fields and join once after separate custody, then requires native evidence', async () => {
    const f = await fixture();
    const send = f.nativePost.getMockImplementation()!;
    f.nativePost.mockImplementationOnce(async (url, init, local) => {
        expect(f.records).toHaveLength(1);
        expect(f.markers).toHaveLength(1);
        expect(init.signal.aborted).toBe(false);
        return send(url, init, local);
    });
    expect((await f.reserve()).status).toBe(201);
    const [url, init] = f.nativePost.mock.calls[0]!;
    expect(url).toBe('https://api.hsforms.com/submissions/v3/integration/submit/900000001/aaaaaaaa-bbbb-4ccc-8ddd-000000000001');
    expect(init).toStrictEqual({
        method: 'POST', credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer',
        headers: { 'Content-Type': 'application/json' }, signal: expect.any(AbortSignal), body: expect.any(String),
    });
    expect(JSON.parse(init.body)).toStrictEqual({ fields: [
        ...f.wire.slice(0, -1).map(([name, value]) => ({ name, value, objectTypeId: '0-1' })),
        { name: 'synthetic_join', value: f.reference, objectTypeId: '0-1' },
    ] });
    expect(f.create).not.toHaveBeenCalled();
    f.values.pop();
    expect((await f.confirm()).status).toBe(409);
    expect((await f.reserve()).status).toBe(409);
    expect(f.nativePost).toHaveBeenCalledOnce();
    expect(f.create).not.toHaveBeenCalled();
});

it.each(['missing', 'held', 'revision', 'expired', 'denied', 'changed marker', 'bad readback'])(
    'never posts with %s evidence', async mode => {
        const f = await fixture();
        const port = f.runtime.native;
        if (mode === 'missing') port.inspectPublished = () => null;
        if (mode === 'held') Object.assign(f.published.heldOriginal, { form: identity.form });
        if (mode === 'revision') port.inspectPublished = () => ({ ...f.published, target: { ...identity, revision: 'v2' } });
        if (mode === 'expired') port.nowMs = () => 2000;
        if (mode === 'denied') port.custody.createOnce = async () => null;
        if (mode === 'changed marker') port.custody.readMarker = async () => ({ coverage: 'complete', records: ['other'] });
        if (mode === 'bad readback') f.runtime.store.readMarker = async () => ({ coverage: 'complete', records: [] });
        expect((await f.reserve()).status).toBe(409);
        expect(f.nativePost).not.toHaveBeenCalled();
        if (mode === 'bad readback') expect(f.markers).toHaveLength(0);
    });

it.each(['lost', 'redirect', 'timeout', 'error', 'empty', 'ambiguous'])('holds %s and never automatically repeats native submission', async fault => {
    const f = await fixture();
    const send = f.nativePost.getMockImplementation()!;
    f.runtime.native.timeoutMs = 50;
    f.nativePost.mockImplementationOnce(async (url, init, local) => {
        if (fault === 'lost') throw new Error('Unavailable');
        if (fault === 'timeout') return new Promise(() => {});
        const reply = await send(url, init, local);
        if (fault === 'empty') return { ...reply, json: async () => ({}) };
        if (fault === 'redirect') return { ...reply, redirected: true };
        if (fault === 'error') return { ...reply, status: 500 };
        return { ...reply, json: async () => ({ errors: ['unknown'] }) };
    });
    expect((await f.reserve()).status).toBe(409);
    expect((await f.reserve()).status).toBe(409);
    expect(f.nativePost).toHaveBeenCalledOnce();
    expect(f.markers).toHaveLength(1);
    expect(f.create).not.toHaveBeenCalled();
});

it('holds publication drift during the reservation read before spending dispatch custody', async () => {
    const f = await fixture();
    f.runtime.store.readMarker = async () => {
        Object.assign(f.published.heldOriginal, { revision: 'changed-original' });
        return { coverage: 'complete', records: f.records };
    };
    expect((await f.reserve()).status).toBe(409);
    expect(f.records).toHaveLength(1);
    expect(f.markers).toHaveLength(0);
    expect(f.nativePost).not.toHaveBeenCalled();
});

it('holds an original conversion at 1600 before dispatch at 1750 even after restart', async () => {
    const f = await fixture();
    f.runtime.native.nowMs = () => 1750;
    expect((await f.reserve()).status).toBe(201);
    f.runtime.native.nowMs = () => 3000;
    expect((await f.confirm()).status).toBe(409);
    expect(f.create).not.toHaveBeenCalled();
    expect(f.nativePost).toHaveBeenCalledOnce();
});

it('recovers an exact timestamp boundary from the single spent marker after a lost reply', async () => {
    const f = await fixture();
    f.runtime.native.nowMs = () => 1600;
    f.nativePost.mockRejectedValueOnce(new Error());
    expect((await f.reserve()).status).toBe(409);
    expect(f.markers).toHaveLength(1);
    expect(JSON.parse(f.markers[0]!).dispatchFromMs).toBe(1600);
    f.runtime.native.nowMs = () => 3000;
    expect((await f.confirm()).status).toBe(200);
    expect((await f.confirm()).status).toBe(200);
    expect(f.create).toHaveBeenCalledOnce();
    expect(f.nativePost).toHaveBeenCalledOnce();
});

it.each([undefined, 1099, 2000, '1400'])('holds a missing or invalid saved dispatch bound %s', async time => {
    const f = await fixture();
    expect((await f.reserve()).status).toBe(201);
    f.markers[0] = JSON.stringify({ ...JSON.parse(f.markers[0]!), dispatchFromMs: time });
    expect((await f.confirm()).status).toBe(409);
    expect(f.create).not.toHaveBeenCalled();
});

it.each([1750, 2000])('cannot recover a 1600 conversion after custody readback delayed to %i', async delayed => {
    const f = await fixture();
    let now = 1400;
    f.runtime.native.nowMs = () => now;
    const read = f.runtime.native.custody.readMarker;
    f.runtime.native.custody.readMarker = async id => {
        const result = await read(id);
        now = Math.max(now, delayed);
        return result;
    };
    expect((await f.reserve()).status).toBe(delayed === 2000 ? 409 : 201);
    expect(f.starts.map(start => start.startedAtMs)).toEqual(delayed === 2000 ? [] : [1750]);
    now = 3000;
    expect((await f.confirm()).status).toBe(409);
    expect(f.markers).toHaveLength(1);
    expect(f.nativePost).toHaveBeenCalledTimes(delayed === 2000 ? 0 : 1);
    expect(f.create).not.toHaveBeenCalled();
});


it.each(['missing', 'duplicate', 'marker', 'request', 'before grant', 'expired'])(
    'rejects %s transport evidence on cold recovery despite a spent grant', async fault => {
        const f = await fixture();
        expect((await f.reserve()).status).toBe(201);
        const start = f.starts[0]!;
        if (fault === 'missing') f.starts.pop();
        if (fault === 'duplicate') f.starts.push(start);
        if (fault === 'marker') start.marker += ' ';
        if (fault === 'request') start.requestId = 'other';
        if (fault === 'before grant') start.startedAtMs = 1399;
        if (fault === 'expired') start.startedAtMs = 2000;
        f.runtime.native.nowMs = () => 3000;
        expect((await f.confirm()).status).toBe(409);
        expect(f.nativePost).toHaveBeenCalledOnce();
        expect(f.create).not.toHaveBeenCalled();
    });

it('requires independent start readback even with a positive native response', async () => {
    const f = await fixture();
    f.runtime.native.readStart = async () => ({ coverage: 'complete', records: [] });
    expect((await f.reserve()).status).toBe(409);
    expect((await f.confirm()).status).toBe(409);
    expect(f.nativePost).toHaveBeenCalledOnce();
    expect(f.create).not.toHaveBeenCalled();
});
