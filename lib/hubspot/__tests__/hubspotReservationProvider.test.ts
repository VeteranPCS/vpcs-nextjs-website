import { expect, it, vi } from 'vitest';
import { createHubSpotReservationProvider, type ReservationGet } from '../hubspotReservationProvider';
import { recoverPendingAgents } from '../pendingReservations';
import { reserveAgentSubmission } from '../submissionHandoff';

vi.mock('server-only', () => ({}));

function resolver() {
    return Object.defineProperty(() => ({ contact: 'agent-one', areaId: 'coverage-one' }), 'matchesTarget', {
        value: (env: string, account: string, version: string) =>
            env === 'dev-test' && account === 'sample' && version === 'directory-one',
    });
}

async function setup() {
    const requestId = 'aaaaaaaa-0000-4000-8000-000000000001';
    const attempt = 'bbbbbbbb-0000-4000-8000-000000000002';
    const target = { environment: 'dev-test', account: 'sample', form: 'intro', revision: 'form-v1' } as const;
    const scope = { requestId, state: 'CO' };
    const region = { ...scope, environment: 'dev-test', account: 'sample', purpose: 'colorado-stand-in', region: 'BETH' } as const;
    const regionalOwner = { ...region, ownerId: '42001' };
    const transaction = { areaId: 'city-one', city: 'Boulder' };
    const binding = { contact: 'agent-one', areaId: 'coverage-one' };
    const selection = { ...scope, verified: true, identity: target, assignmentRevision: 'assignment-one',
        directoryVersion: 'directory-one', regionalOwner, transaction, binding };
    const originalSelection = JSON.stringify(selection);
    const choice = { alias: 'sample-agent', area: 'North', state: 'CO' };
    const reviewed = JSON.stringify({ choice, originalSelection });
    const resolve = resolver();
    const directory = {
        snapshot: { targetVersion: 'directory-one', confirmAgentCard: () => ({
            ...choice, displayName: 'Sam Example', imageUrl: '/fictional.webp',
        }) },
        resolverForCard: () => resolve,
    };
    const current = { ...scope, verified: true, service: 'agent', directoryVersion: 'directory-one',
        coverageAreaId: 'coverage-one', assignment: { ...scope, agentId: 'agent-one', revision: 'assignment-one', status: 'eligible' },
        area: { ...scope, ...transaction, verified: true }, ownerEvidence: { ...region, source: 'independent-server',
            coverage: 'complete', matches: [{ ownerId: '42001', active: true, assignable: true }] } } as const;
    const form = { ...scope, verified: true, service: 'agent', observed: target, bucket: 'chose_an_agent', optIn: false } as const;
    const fields = { firstname: 'Alex', lastname: 'Example', email: 'alex@example.test',
        vpcs_destination_state: 'co', vpcs_customer_intake_bucket: 'chose_an_agent' };
    const callback = Object.entries({ ...fields, submission_attempt_id: attempt });
    let record = '';
    const store = {
        async createOnce(_key: string, _ref: string, value: string) { record = value; return value; },
        async readMarker() { return { coverage: 'complete' as const, records: [record] }; },
    };
    expect(await reserveAgentSubmission(store, callback, attempt, directory, '/sample', choice, reviewed, form, current))
        .toBe('reserved');

    const window = { target, version: 'snapshot-one', fromMs: 1000, throughMs: 2000, maxPages: 1 };
    const config = { target, objectType: '2-900000000000000001', schemaRevision: 'schema-one', properties: {
        request: 'sample_request', status: 'sample_status', reservedAt: 'sample_time', record: 'sample_record',
    } };
    const owner = { requestId, attempt, version: window.version, ownerId: '42001', objectId: '900000000000000002', reservedAtMs: 1100 };
    const body = { id: owner.objectId, archived: false, createdAt: '2025-01-01T00:00:00Z', updatedAt: '2025-01-01T00:00:00Z',
        properties: { sample_request: requestId, sample_status: 'pending', sample_time: '1100', sample_record: record,
            intake_row_key: 'r-' + requestId, hs_object_id: owner.objectId } };
    const url = 'https://api.hubapi.com/crm/v3/objects/' + config.objectType + '/' + requestId +
        '?idProperty=sample_request&properties=sample_request%2Csample_status%2Csample_time%2Csample_record%2Cintake_row_key';
    const response = { url, status: 200, redirected: false, headers: new Headers({ 'content-type': 'application/json' }),
        json: vi.fn(async () => body) };
    const result = { response, binding: structuredClone(config), consistency: 'strong' as const, version: window.version };
    const get = vi.fn<ReservationGet['get']>(async () => result);
    const transport = { isolated: true, restricted: true, unique: true, bound: structuredClone(config), get } as const;
    const build = () => createHubSpotReservationProvider(config, owner, transport);
    const provider = build();
    const read = () => provider.readPending(window, requestId);
    return { provider, build, read, config, owner, transport, window, body, record, requestId, response, result, get, url };
}

it('reads the exact reserved marker by pinned opaque request key with a minimal projection', async () => {
    const f = await setup();
    expect(await f.read()).toStrictEqual({ scope: f.window, coverage: 'complete', status: 'pending',
        requestId: f.requestId, reservedAtMs: 1100, records: [f.record] });
    expect(f.get).toHaveBeenCalledExactlyOnceWith(f.url, { method: 'GET', cache: 'no-store', redirect: 'error' });
    expect(f.url).not.toContain(f.owner.attempt);
    expect(f.url).not.toContain(f.owner.objectId);
});

it('feeds the existing scanner up to independent admission without inventing a match', async () => {
    const f = await setup();
    const unavailable = vi.fn(async (): Promise<never> => { throw new Error('unexpected operation'); });
    const lookup = vi.fn(async () => ({ coverage: 'complete' as const, matches: [] }));
    const result = await recoverPendingAgents(f.window, {
        ...f.provider, readCurrentPending: unavailable,
        readPage: async () => ({ scope: f.window, coverage: 'complete', after: null, next: null,
            rows: [{ requestId: f.requestId, reservedAtMs: 1100 }] }),
    }, { lookup }, resolver(), null, {
        inspect: unavailable, create: unavailable, read: unavailable,
        custody: { createOnce: unavailable, readMarker: unavailable },
    }, 1000, { isolated: true, boundTarget: f.window.target, readAdmission: unavailable, readPage: unavailable });
    expect(result).toEqual(['hold']);
    expect(lookup).toHaveBeenCalledExactlyOnceWith(f.requestId);
    expect(unavailable).not.toHaveBeenCalled();
});

it.each(['production', 'unrestricted', 'not-unique', 'object', 'collision', 'property', 'standard', 'schema', 'attempt'])(
    'rejects unsafe %s binding before GET', async fault => {
        const f = await setup();
        if (fault === 'production') Object.assign(f.config.target, { environment: 'production' });
        if (fault === 'unrestricted') Object.assign(f.transport, { restricted: false });
        if (fault === 'not-unique') Object.assign(f.transport, { unique: false });
        if (fault === 'object') f.config.objectType = 'contacts/../deals';
        if (fault === 'collision') f.config.properties.status = f.config.properties.record;
        if (fault === 'property') f.config.properties.request = 'key&other=1';
        if (fault === 'standard') f.config.properties.record = 'hs_object_id';
        if (fault === 'schema') f.transport.bound.schemaRevision = 'other';
        if (fault === 'attempt') f.owner.requestId = f.owner.attempt;
        if (!['schema', 'unrestricted', 'not-unique'].includes(fault)) Object.assign(f.transport.bound, f.config);
        expect(f.build).toThrow('Invalid reservation binding');
        expect(f.get).not.toHaveBeenCalled();
    });

it('rejects arbitrary request keys and stale windows before transport', async () => {
    const f = await setup();
    for (const key of ['../other', 'sample@example.test', f.owner.attempt]) {
        await expect(f.provider.readPending(f.window, key)).rejects.toThrow('Reservation unavailable');
    }
    f.window.throughMs = 1099;
    await expect(f.read()).rejects.toThrow();
    expect(f.get).not.toHaveBeenCalled();
});

it.each(['404', 'conflict', 'partial', 'unavailable', 'redirect', 'url', 'mime', 'consistency', 'version', 'target', 'drift'])(
    'holds %s without retry or exposing transport details', async fault => {
        const f = await setup();
        if (fault === '404') f.response.status = 404;
        if (fault === 'conflict') f.response.status = 409;
        if (fault === 'partial') f.response.status = 206;
        if (fault === 'unavailable') f.get.mockRejectedValueOnce(new Error(f.record));
        if (fault === 'redirect') f.response.redirected = true;
        if (fault === 'url') f.response.url += '&extra=1';
        if (fault === 'mime') f.response.headers.set('content-type', 'text/html');
        if (fault === 'consistency') Object.assign(f.result, { consistency: 'eventual' });
        if (fault === 'version') f.result.version = 'other';
        if (fault === 'target') Object.assign(f.result.binding.target, { account: 'other' });
        if (fault === 'drift') f.get.mockImplementationOnce(async () => { f.owner.objectId = '2'; return f.result; });
        await expect(f.read()).rejects.toThrow(/^Reservation unavailable$/);
        expect(f.response.json).not.toHaveBeenCalled();
        expect(f.get).toHaveBeenCalledOnce();
    });

it.each(['id', 'archive', 'primary', 'missing primary', 'request', 'status', 'time', 'missing', 'extra', 'attempt', 'nested', 'owner', 'body-drift'])(
    'holds wrong %s evidence', async fault => {
        const f = await setup();
        const p = f.body.properties;
        if (fault === 'id') f.body.id = '2';
        if (fault === 'archive') f.body.archived = true;
        if (fault === 'primary') p.intake_row_key = 'c-' + f.requestId;
        if (fault === 'missing primary') Reflect.deleteProperty(p, 'intake_row_key');
        if (fault === 'request') p.sample_request = 'other';
        if (fault === 'status') p.sample_status = 'complete';
        if (fault === 'time') p.sample_time = '1101';
        if (fault === 'missing') Reflect.deleteProperty(p, 'sample_record');
        if (fault === 'extra') Object.assign(p, { unexpected: 'other' });
        if (fault === 'attempt') p.sample_record = f.record.replace(f.owner.attempt, f.requestId);
        if (fault === 'nested') p.sample_record = f.record.replace('form-v1', 'other');
        if (fault === 'owner') p.sample_record = f.record.replaceAll('42001', '42002');
        if (fault === 'body-drift') f.response.json.mockImplementationOnce(async () => {
            f.config.schemaRevision = 'other';
            return f.body;
        });
        await expect(f.read()).rejects.toThrow(/^Reservation unavailable$/);
        expect(f.get).toHaveBeenCalledOnce();
    });

it.each(['invalid', '2025-02-29T00:00:00Z', '2025-04-31T12:00:00Z', '2025-01-02T24:00:00Z',
    '2025-01-02T10:30:60Z', '2025-01-02T10:30:00', '2025-01-02T10:30:00+01:00',
    '2025-01-02T10:30:00.0001Z'])('rejects invalid UTC metadata even with matching system copies (%s)', async value => {
    const f = await setup();
    f.body.updatedAt = value;
    Object.assign(f.body.properties, { hs_lastmodifieddate: value });
    await expect(f.read()).rejects.toThrow('Reservation unavailable');
});

it.each(['created', 'backward', 'created-copy', 'updated-copy'])('rejects inconsistent %s time', async fault => {
    const f = await setup();
    if (fault === 'created') f.body.createdAt = '2024-02-30T00:00:00Z';
    if (fault === 'backward') f.body.createdAt = '2025-01-01T00:00:00.001Z';
    if (fault === 'created-copy') Object.assign(f.body.properties, { hs_createdate: '2024-01-01T00:00:00Z' });
    if (fault === 'updated-copy') Object.assign(f.body.properties, { hs_lastmodifieddate: 'invalid' });
    await expect(f.read()).rejects.toThrow('Reservation unavailable');
});

function recordUrl(f: Awaited<ReturnType<typeof setup>>) {
    return 'https://app.hubspot.com/contacts/' + f.config.target.account +
        '/record/' + f.config.objectType + '/' + f.owner.objectId;
}

it('discards the exact pinned record URL and accepts chronological UTC system copies', async () => {
    const f = await setup();
    const expected = await f.read();
    f.get.mockClear();
    Object.assign(f.body, { url: recordUrl(f), createdAt: '2024-02-29T12:34:56.987Z', updatedAt: '2025-01-01T00:00:00.001Z' });
    Object.assign(f.body.properties, { hs_createdate: f.body.createdAt, hs_lastmodifieddate: f.body.updatedAt });
    expect(await f.read()).toStrictEqual(expected);
    expect(f.get).toHaveBeenCalledExactlyOnceWith(f.url, { method: 'GET', cache: 'no-store', redirect: 'error' });
});

it.each(['host', 'credentials', 'account', 'type', 'object', 'query', 'hash', 'scheme', 'path', 'extra', 'undefined'])(
    'rejects unsupported record metadata (%s) without following URLs', async fault => {
        const f = await setup();
        let url = recordUrl(f);
        if (fault === 'host') url = url.replace('hubspot.com', 'hubspot.com.invalid');
        if (fault === 'credentials') url = url.replace('app.', 'other@app.');
        if (fault === 'account') url = url.replace('/sample/', '/other/');
        if (fault === 'type') url = url.replace(f.config.objectType, '2-1');
        if (fault === 'object') url += '1';
        if (fault === 'query') url += '?other';
        if (fault === 'hash') url += '#other';
        if (fault === 'scheme') url = url.replace('https:', 'http:');
        if (fault === 'path') url = url.replace('/record/', '/other/../record/');
        if (fault === 'extra') Object.assign(f.body, { other: true });
        Object.assign(f.body, { url: fault === 'undefined' ? undefined : url });
        await expect(f.read()).rejects.toThrow(/^Reservation unavailable$/);
        expect(f.get).toHaveBeenCalledOnce();
    });

const regional = 'app-na2.hubspot.com';

async function regionalFixture(uiDomain: unknown = regional) {
    const f = await setup();
    for (const binding of [f.config, f.transport.bound, f.result.binding]) Object.assign(binding, { uiDomain });
    Object.assign(f.body, { url: recordUrl(f).replace('app.hubspot.com', regional) });
    return f;
}

it('accepts only the independently pinned regional metadata and keeps the original API GET', async () => {
    const f = await regionalFixture();
    expect(await f.build().readPending(f.window, f.requestId)).toStrictEqual({
        scope: f.window, coverage: 'complete', status: 'pending', requestId: f.requestId,
        reservedAtMs: 1100, records: [f.record],
    });
    expect(f.get).toHaveBeenCalledExactlyOnceWith(f.url, { method: 'GET', cache: 'no-store', redirect: 'error' });
});

it.each(['app-na1.hubspot.com', 'app-na2.hubspot.com.invalid', 'app-na2Xhubspot.com',
    'app-na2.hubspot.com:443', 'other@app-na2.hubspot.com', null])('rejects an unsupported UI pin %s', async host => {
    const f = await regionalFixture(host);
    expect(f.build).toThrow('Invalid reservation binding');
    expect(f.get).not.toHaveBeenCalled();
});

it('requires a matching independent transport pin before GET', async () => {
    const f = await regionalFixture();
    Reflect.deleteProperty(f.transport.bound, 'uiDomain');
    expect(f.build).toThrow('Invalid reservation binding');
    expect(f.get).not.toHaveBeenCalled();
});

it.each(['unbound', 'response-only', 'canonical', 'other-region', 'suffix', 'credentials', 'drift'])(
    'holds %s regional metadata', async fault => {
        const f = await regionalFixture();
        if (fault === 'unbound' || fault === 'response-only') {
            Reflect.deleteProperty(f.config, 'uiDomain');
            Reflect.deleteProperty(f.transport.bound, 'uiDomain');
            if (fault === 'unbound') Reflect.deleteProperty(f.result.binding, 'uiDomain');
        }
        if (fault === 'drift') Object.assign(f.result.binding, { uiDomain: 'app.hubspot.com' });
        const host = fault === 'canonical' ? 'app.hubspot.com' : fault === 'other-region' ? 'app-na1.hubspot.com' :
            fault === 'suffix' ? regional + '.invalid' : fault === 'credentials' ? 'other@' + regional : regional;
        Object.assign(f.body, { url: recordUrl(f).replace('app.hubspot.com', host) });
        await expect(f.build().readPending(f.window, f.requestId)).rejects.toThrow(/^Reservation unavailable$/);
        expect(f.get).toHaveBeenCalledOnce();
    });
