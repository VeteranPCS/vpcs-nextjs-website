import { expect, it, vi } from 'vitest';
import { createNativeReferralProvider } from '../nativeReferralProvider';
import { createHubSpotReferralRequestStore, type ReferralObjectWriter } from '../hubspotReferralRequestTransport';
import type { StartReader, StartWriter } from '../nativeStartReceipt';
import { createHubSpotSubmissionSource } from '../hubspotSubmissionPage';
import { createReservedSubmissionReader } from '../reservedSubmissionAdapter';

vi.mock('server-only', () => ({}));

function fixture(throughMs = 1900, startMs = 1750, afterGrantMs = startMs) {
    const target = { environment: 'dev-test', account: '900000001', form: 'aaaaaaaa-bbbb-4ccc-8ddd-000000000001', revision: 'copy' } as const;
    const deployment = { deployment: 'hubspot-dev-test', protection: 'protected', purpose: 'synthetic-only', target } as const;
    const heldOriginal = { form: 'aaaaaaaa-bbbb-4ccc-8ddd-000000000002', revision: 'held' };
    const published = { ...deployment, status: 'published', heldOriginal } as const;
    const requestId = 'bbbbbbbb-0000-4000-8000-000000000002';
    const attempt = 'aaaaaaaa-0000-4000-8000-000000000001';
    const reference = 'abcd'.repeat(8);
    const updatedAt = '2025-01-01T00:00:00.000Z';
    const binding = { published, requestId, attempt, updatedAt, audience: 'forms-definition:GET' } as const;
    const config: NonNullable<ReturnType<StartReader['inspect']>> = { ...deployment, objectType: '2-900001',
        schemaRevision: 'sample', binding: 'sample', uiDomain: 'app-na2.hubspot.com',
        unique: ['intake_row_key', 'attempt'], immutable: true };
    const window = { target, fromMs: 1100, throughMs };
    const scope = { ...deployment, ...window, audience: 'forms-submissions:GET', heldOriginal, limit: 1, maxPages: 1 } as const;
    const field = 'synthetic_join';
    const reservation = { source: 'independent-server', status: 'reserved', requestId, target, field,
        reference, reservedAtMs: 1100, expiresAtMs: 2000 } as const;
    const entries = Object.entries({ firstname: 'Alex', lastname: 'Example', email: 'sample@example.invalid',
        vpcs_current_base: 'Sample', vpcs_destination_base: 'Boulder', vpcs_destination_state: 'co',
        vpcs_customer_intake_bucket: 'chose_an_agent', vpcs_how_heard: 'other',
        vpcs_how_heard_details: 'Example', vpcs_additional_comments: 'Sample' });
    const originalSelection = JSON.stringify({ requestId, identity: target, verified: true, state: 'CO',
        binding: { contact: '202', areaId: '302' }, transaction: { areaId: '301', city: 'Boulder' },
        regionalOwner: { environment: 'dev-test', account: target.account, requestId, state: 'CO',
            purpose: 'colorado-stand-in', region: 'BETH', ownerId: '401' } });
    const retained = JSON.stringify({ reviewed: JSON.stringify({ originalSelection }), retainedAttempt: attempt });
    const record = JSON.stringify({ reservation, retained, blanks: { mobilephone: 'omitted' }, entries });
    const values = [...entries, [field, reference]].map(([name, value]) => ({ name, value }));
    const body = JSON.stringify({ fields: values.map(pair => ({ ...pair, objectTypeId: '0-1' })) });
    const marker = JSON.stringify({ approved: published, record, body, dispatchFromMs: 1400 });
    const pin = { binding: 'sample', requestId, attempt, reference, record, publication: JSON.stringify(published),
        payloadBytes: 32000, bodyBytes: 64000 };
    const rows = new Map<string, { id: string; properties: Record<string, string> }>();
    const reply = (url: string, status: number, raw: unknown) => ({ url, status, redirected: false,
        headers: new Headers({ 'content-type': 'application/json' }), json: async () => structuredClone(raw),
        text: async () => JSON.stringify(raw) });
    function insert(key: string, url: string, data: string) {
        if (rows.has(key)) throw Error('Duplicate');
        const row = { id: String(rows.size + 1), properties: JSON.parse(data).properties,
            archived: false, createdAt: updatedAt, updatedAt };
        rows.set(key, row);
        return reply(url, 201, row);
    }
    let now = startMs;
    function freshReader(): StartReader {
        let saved: string | null = null;
        return {
            inspect: () => config, current: () => true, nowMs: () => now,
            marker() { expect(this.inspect()).toBe(config); return saved; },
            async get(url) {
                const key = new URL(url).pathname.split('/').pop()!;
                const row = rows.get(key);
                if (key === 'm-' + requestId && row) saved = row.properties.payload!;
                return { scope: config, response: reply(url, row ? 200 : 404, row),
                    observation: { key, consistency: 'strong', coverage: 'complete', outcome: row ? 'present' : 'absent' } };
            },
        };
    }
    const reader = freshReader();
    const writer: ReferralObjectWriter = {
        granted: () => true,
        async postOnce(_, consumed, url, options) {
            return { scope: config, consumed, response: insert(consumed.key, url, options.body) };
        },
    };
    const store = createHubSpotReferralRequestStore(config, pin, 'sample', reader, writer, 1000);
    const start: StartWriter = {
        granted() { now = afterGrantMs; return true; },
        async postOnce(_, consumed, url, options) {
            expect(this).toBe(start);
            return { scope: config, consumed, response: insert(consumed.key, url, options.body) };
        },
    };
    const startInsert = vi.spyOn(start, 'postOnce');
    const definition = { id: target.form, updatedAt, archived: false,
        fieldGroups: [{ fields: [...values.map(v => v.name), 'mobilephone'].map(name => ({
            name, objectTypeId: '0-1', hidden: name === field || name === 'vpcs_customer_intake_bucket',
        })) }] };
    const conversionId = 'sample-conversion';
    const page = { results: [{ conversionId, submittedAt: 1800, pageUrl: '', values }] };
    const forms = {
        verifiedBinding() { expect(this).toBe(forms); return binding; },
        async definitionGet(url: string) { expect(this).toBe(forms); return { target, response: reply(url, 200, definition) }; },
        originals: { verifiedScope: () => scope,
            async authenticatedGet(url: string) { return { target, response: reply(url, 200, page) }; } },
    };
    const send = vi.fn(async (url: string) => reply(url, 200, { inlineMessage: 'Sample' }));
    const initial = { actor: 'sample', writer: start, custody: store.custody,
        anonymousFetch(url: string) { expect(this).toBe(initial); return send(url); } };
    const first = async () => {
        expect(await store.store.createOnce(requestId, attempt, record)).toBe(record);
        const { native } = await createNativeReferralProvider(scope, binding, config, pin, reader, forms, 1000, initial);
        expect(await native.custody.createOnce(requestId, attempt, marker)).toBe(marker);
        await native.custody.readMarker(requestId);
        return native;
    };
    const cold = () => {
        now = 3000;
        return createNativeReferralProvider(scope, binding, config, pin, freshReader(), forms, 1000);
    };
    const args = ['https://api.hsforms.com/submissions/v3/integration/submit/' + target.account + '/' + target.form,
        { method: 'POST', credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer',
            headers: { 'Content-Type': 'application/json' }, signal: new AbortController().signal, body },
        { requestId, marker }] as const;
    return { first, cold, args, rows, send, reader, start, startInsert, binding, marker, requestId, attempt, field, target, window,
        entries, originalSelection, reservation, conversionId };
}

it('records the actual dispatch once and recovers original answers independently after exit', async () => {
    const f = fixture();
    const initial = await f.first();
    const pending = initial.post(...f.args);
    expect(f.rows.size).toBe(3);
    expect((await pending).status).toBe(200);
    await expect(initial.post(...f.args)).rejects.toThrow();
    const { native, pages } = await f.cold();
    const { requestId, marker, conversionId, target, originalSelection } = f;
    expect((await native.custody.readMarker(requestId)).records).toEqual([marker]);
    expect(await native.readStart(requestId)).toStrictEqual({ coverage: 'complete',
        records: [{ requestId, marker, startedAtMs: 1750 }] });
    const pair = { requestId, conversionId };
    const source = createHubSpotSubmissionSource(target, pages, async () => ({
        source: 'independent-server', status: 'accepted', coverage: 'complete', target, originalSelection,
        optIn: null, byRequest: [pair], byConversion: [pair],
    }), 1);
    const original = createReservedSubmissionReader({ ...f.window, field: f.field, requestId, maxPages: 1 },
        f.reservation, { ...source, coverage: { ...f.window, coverage: 'complete' } });
    const response = await original.readOriginal({ requestId, target, submissionKey: conversionId });
    expect(response.matches[0]?.entries).toEqual(f.entries);
    expect(await native.custody.createOnce(requestId, f.attempt, marker)).toBeNull();
    await expect(native.post(...f.args)).rejects.toThrow();
    expect(f.send).toHaveBeenCalledOnce();
    expect(f.rows.size).toBe(3);
});

it.each(['marker', 'actor', 'attempt'])('holds %s drift before dispatch', async fault => {
    const f = fixture();
    const native = await f.first();
    if (fault === 'marker') f.reader.marker = () => 'other';
    if (fault === 'actor') f.start.granted = () => false;
    if (fault === 'attempt') Object.assign(f.binding, { attempt: f.requestId });
    await expect(native.post(...f.args)).rejects.toThrow();
    expect(f.send).not.toHaveBeenCalled();
});

it('never infers a start from a spent marker', async () => {
    const f = fixture();
    await f.first();
    const { native } = await f.cold();
    await native.custody.readMarker(f.requestId);
    await expect(native.readStart(f.requestId)).rejects.toThrow();
    expect(f.rows.size).toBe(2);
    expect(f.send).not.toHaveBeenCalled();
});

it('reacquires the independently stored start after a lost native response without regrant', async () => {
    const f = fixture();
    const first = await f.first();
    f.send.mockRejectedValueOnce(new Error('synthetic loss'));
    await expect(first.post(...f.args)).rejects.toThrow();
    const { native } = await f.cold();
    await native.custody.readMarker(f.requestId);
    expect((await native.readStart(f.requestId)).records).toEqual([
        { requestId: f.requestId, marker: f.marker, startedAtMs: 1750 },
    ]);
    await expect(native.post(...f.args)).rejects.toThrow();
    expect(f.send).toHaveBeenCalledOnce();
    expect(f.rows.size).toBe(3);
});

it.each([
    [1700, 1750, 1750],
    [1750, 1750, 1751],
    [2000, 1999, 2000],
    [2000, 2000, 2000],
    [1900, 1750, 1749],
])('holds cutoff %i, retained start %i and invocation %i without dispatch or receipt', async (through, start, invocation) => {
    const f = fixture(through, start, invocation);
    const native = await f.first();
    await expect(native.post(...f.args)).rejects.toThrow();
    expect(f.send).not.toHaveBeenCalled();
    expect(f.startInsert).not.toHaveBeenCalled();
    expect(f.rows.has('s-' + f.requestId)).toBe(false);
});

it.each([[1750, 1750], [2000, 1999]])('permits the last safe millisecond for cutoff %i and recovers later', async (through, start) => {
    const f = fixture(through, start);
    const initial = await f.first();
    expect((await initial.post(...f.args)).status).toBe(200);
    const { native } = await f.cold();
    await native.custody.readMarker(f.requestId);
    expect((await native.readStart(f.requestId)).records[0]?.startedAtMs).toBe(start);
    expect(f.send).toHaveBeenCalledOnce();
});
