import { expect, it, vi } from 'vitest';
import { createNativeFormTransport, type NativeTransportPorts } from '../nativeFormTransport';
import { createHubSpotSubmissionSource } from '../hubspotSubmissionPage';

vi.mock('server-only', () => ({}));

function fixture() {
    const requestId = 'bbbbbbbb-0000-4000-8000-000000000002';
    const attempt = 'aaaaaaaa-0000-4000-8000-000000000001';
    const target = { environment: 'dev-test', account: '900000001',
        form: 'aaaaaaaa-bbbb-4ccc-8ddd-000000000001', revision: 'copy' } as const;
    const published = { deployment: 'hubspot-dev-test', protection: 'protected', purpose: 'synthetic-only',
        target, status: 'published', heldOriginal: { form: 'aaaaaaaa-bbbb-4ccc-8ddd-000000000002', revision: 'held' } } as const;
    const { deployment, protection, purpose, heldOriginal } = published;
    const scope = { deployment, protection, purpose, heldOriginal, target, audience: 'forms-submissions:GET',
        fromMs: 1100, throughMs: 2000, limit: 1, maxPages: 1 } as const;
    const approved = { published, requestId, attempt, updatedAt: '2025-01-01T00:00:00.000Z', audience: 'forms-definition:GET' } as const;
    const verified = structuredClone(approved);
    const reference = 'abcd'.repeat(8);
    const reservation = { source: 'independent-server', status: 'reserved', requestId, target, field: 'synthetic_join',
        reference, reservedAtMs: 1100, expiresAtMs: 2000 };
    const entries = Object.entries({ firstname: 'Sample', lastname: 'Example', email: 'sample@example.invalid',
        vpcs_destination_base: 'Boulder', vpcs_destination_state: 'co', vpcs_customer_intake_bucket: 'chose_an_agent',
        vpcs_current_base: 'Sample City', vpcs_how_heard: 'other', vpcs_how_heard_details: 'Example',
        vpcs_additional_comments: 'Sample note' });
    const values = [...entries, ['synthetic_join', reference]].map(([name, value]) => ({ name, value }));
    const body = JSON.stringify({ fields: values.map(value => ({ ...value, objectTypeId: '0-1' })) });
    const record = JSON.stringify({ reservation, retained: 'synthetic', blanks: { mobilephone: 'omitted' }, entries });
    const marker = JSON.stringify({ approved: published, record, body, dispatchFromMs: 1400 });
    const definition = { id: target.form, name: 'Sample copy', updatedAt: approved.updatedAt, archived: false,
        fieldGroups: [{ fields: [...values.map(v => v.name), 'mobilephone'].map(name =>
            ({ name, objectTypeId: '0-1', fieldType: 'single_line_text', hidden: name === 'synthetic_join' || name === 'vpcs_customer_intake_bucket' })) }] };
    const response = (url: string, data: unknown) => ({ url, redirected: false, status: 200,
        headers: new Headers({ 'content-type': 'application/json;charset=utf-8' }), text: async () => JSON.stringify(data), json: async () => data });
    const page = { results: [{ conversionId: 'sample-conversion', submittedAt: 1800, pageUrl: '', values }] };
    const url = 'https://api.hsforms.com/submissions/v3/integration/submit/' + target.account + '/' + target.form;
    const init = { method: 'POST', credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer',
        headers: { 'Content-Type': 'application/json' }, signal: new AbortController().signal, body } as const;
    const starts: Parameters<NativeTransportPorts['recordStart']>[0][] = [];
    const records: string[] = [];
    const definitionGet = vi.fn<NativeTransportPorts['definitionGet']>(async href => ({ target, response: response(href, definition) }));
    const authenticatedGet = vi.fn<NativeTransportPorts['definitionGet']>(async href => ({ target, response: response(href, page) }));
    const anonymousFetch = vi.fn<NativeTransportPorts['anonymousFetch']>(async href => response(href, { inlineMessage: 'Sample' }));
    const ports: NativeTransportPorts = {
        verifiedBinding: () => verified, nowMs: () => 1750, definitionGet, anonymousFetch,
        originals: { verifiedScope: () => scope, authenticatedGet },
        custody: {
            async createOnce(_, __, value) { if (records.length) return null; records.push(value); return value; },
            async readMarker() { return { coverage: 'complete', records: [...records] }; },
        },
        async recordStart(start) { starts.push(start); },
        async readStart() { return { coverage: 'complete', records: structuredClone(starts) }; },
    };
    const build = (ms = 1000) => createNativeFormTransport(scope, approved, ports, ms);
    const grant = async () => {
        const { native } = await build();
        expect(await native.custody.createOnce(requestId, attempt, marker)).toBe(marker);
        await native.custody.readMarker(requestId);
        return native;
    };
    return { requestId, marker, build, grant, url, init, ports, target, definition, verified, starts, response,
        anonymousFetch, authenticatedGet, definitionGet, page };
}

it('uses separate definition and original GETs, sends one anonymous request and records actual invocation synchronously', async () => {
    const f = fixture();
    const native = await f.grant();
    const local = { requestId: f.requestId, marker: f.marker };
    const pending = native.post(f.url, f.init, local);
    expect(f.starts).toStrictEqual([{ ...local, startedAtMs: 1750 }]);
    expect(f.definitionGet).toHaveBeenCalledWith('https://api.hubapi.com/marketing/v3/forms/' + f.target.form,
        { method: 'GET', cache: 'no-store', redirect: 'error', signal: expect.any(AbortSignal) });
    expect(f.anonymousFetch.mock.calls).toStrictEqual([[f.url, f.init]]);
    await expect(native.post(f.url, f.init, local)).rejects.toThrow();
    expect((await pending).status).toBe(200);
    const restarted = await f.build();
    await restarted.native.custody.readMarker(f.requestId);
    expect((await restarted.native.readStart(f.requestId)).records).toStrictEqual(f.starts);
    await expect(restarted.native.post(f.url, f.init, local)).rejects.toThrow();
    expect(f.anonymousFetch).toHaveBeenCalledOnce();
    const source = createHubSpotSubmissionSource(f.target, restarted.pages, vi.fn(), 1);
    expect(await source.readPage(null)).toStrictEqual({ target: f.target, after: null, body: f.page });
    expect(f.authenticatedGet).toHaveBeenCalledOnce();
});

it.each(['account', 'form', 'revision', 'held', 'draft', 'changed', 'archived', 'fields'])('holds %s before POST', async fault => {
    const f = fixture();
    if (fault === 'account') Object.assign(f.verified.published.target, { account: '900000002' });
    if (fault === 'form') Object.assign(f.verified.published.target, { form: f.verified.published.heldOriginal.form });
    if (fault === 'revision') Object.assign(f.verified.published.target, { revision: 'next' });
    if (fault === 'held') Object.assign(f.verified.published.heldOriginal, { form: f.target.form });
    if (fault === 'draft') Object.assign(f.verified.published, { status: 'draft' });
    if (fault === 'changed') Object.assign(f.definition, { updatedAt: '2026-01-01T00:00:00.000Z' });
    if (fault === 'archived') f.definition.archived = true;
    if (fault === 'fields') f.definition.fieldGroups[0]!.fields.pop();
    await expect(f.build()).rejects.toThrow('Native form transport unavailable');
    expect(f.anonymousFetch).not.toHaveBeenCalled();
});

it.each(['lost', 'missing', 'duplicate', 'recorder', 'expired', 'redirect', 'body', 'drift', 'url', 'marker'])(
    'holds %s with no reissue', async fault => {
        const f = fixture();
        if (fault === 'lost') f.anonymousFetch.mockRejectedValueOnce(new Error('private'));
        if (fault === 'missing') f.ports.recordStart = async () => {};
        if (fault === 'duplicate') f.ports.recordStart = async start => { f.starts.push(start, start); };
        if (fault === 'recorder') f.ports.recordStart = async () => { throw new Error('private'); };
        if (fault === 'expired') f.ports.nowMs = () => 2000;
        if (fault === 'redirect') f.anonymousFetch.mockResolvedValueOnce({ status: 200, url: f.url,
            redirected: true, headers: new Headers(), text: async () => '{}' });
        const native = await f.grant();
        if (fault === 'drift') Object.assign(f.verified.published.target, { revision: 'other' });
        await expect(native.post(fault === 'url' ? f.url + '?extra' : f.url,
            fault === 'body' ? { ...f.init, body: '{}' } : f.init,
            { requestId: f.requestId, marker: fault === 'marker' ? 'other' : f.marker })).rejects.toThrow('Native form transport unavailable');
        await expect(native.post(f.url, f.init, { requestId: f.requestId, marker: f.marker })).rejects.toThrow();
        expect(f.anonymousFetch).toHaveBeenCalledTimes(['expired', 'body', 'drift', 'url', 'marker'].includes(fault) ? 0 : 1);
        if (fault === 'lost') expect((await native.readStart(f.requestId)).records).toStrictEqual(f.starts);
    });

it('revocation of the verified publication also disables the original GET audience', async () => {
    const f = fixture();
    const { pages } = await f.build();
    const source = createHubSpotSubmissionSource(f.target, pages, vi.fn(), 1);
    Object.assign(f.verified.published, { status: 'draft' });
    await expect(source.readPage(null)).rejects.toThrow();
    expect(f.authenticatedGet).not.toHaveBeenCalled();
});

it.each(['partial', 'duplicate', 'synthetic_join', 'vpcs_customer_intake_bucket', 'deadline'])(
    'holds definition %s before granting a transport', async fault => {
        const f = fixture();
        if (fault === 'partial') Object.assign(f.definition, { partialResults: true });
        for (const field of f.definition.fieldGroups[0]!.fields) {
            if (field.name === fault) field.hidden = false;
        }
        f.definitionGet.mockImplementationOnce(async url => {
            const response = f.response(url, f.definition);
            if (fault === 'duplicate') response.text = async () =>
                JSON.stringify(f.definition).replace('"archived":false', '"archived":true,"archived":false');
            if (fault === 'deadline') {
                const until = performance.now() + 39;
                while (performance.now() < until) { /* simulate delayed event loop */ }
            }
            return { target: f.target, response };
        });
        await expect(f.build(fault === 'deadline' ? 5 : 1000)).rejects.toThrow();
        expect(f.anonymousFetch).not.toHaveBeenCalled();
    });

it.each(['range', 'duplicate'])('rejects original GET %s at the raw transport boundary', async fault => {
    const f = fixture();
    f.authenticatedGet.mockImplementationOnce(async url => {
        const response = f.response(url, f.page);
        if (fault === 'range') response.headers.set('Content-Range', 'items 0-0/2');
        else response.text = async () => JSON.stringify(f.page).replace('"submittedAt":1800',
            '"submittedAt":1200,"submitted\\u0041t":1800');
        return { target: f.target, response };
    });
    const { pages } = await f.build();
    const source = createHubSpotSubmissionSource(f.target, pages, vi.fn(), 1);
    await expect(source.readPage(null)).rejects.toThrow();
    expect(f.authenticatedGet).toHaveBeenCalledOnce();
});

it('rejects a duplicate POST response property without reissuing', async () => {
    const f = fixture();
    const native = await f.grant();
    f.anonymousFetch.mockResolvedValueOnce({ ...f.response(f.url, {}),
        text: async () => '{"inlineMessage":"first","inlineMessage":"second"}' });
    const post = () => native.post(f.url, f.init, { requestId: f.requestId, marker: f.marker });
    await expect(post()).rejects.toThrow();
    await expect(post()).rejects.toThrow();
    expect(f.anonymousFetch).toHaveBeenCalledOnce();
});
