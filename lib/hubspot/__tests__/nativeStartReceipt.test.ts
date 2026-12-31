import { expect, it, vi } from 'vitest';
import { nativeStartReceipt, type StartReader, type StartWriter } from '../nativeStartReceipt';
import type { ReferralObjectReader } from '../hubspotReferralRequestTransport';
import type { NativeTransportPorts } from '../nativeFormTransport';

vi.mock('server-only', () => ({}));

// Reuse the existing synthetic INT514 reservation and marker. No form dispatch.
function fixture() {
    const requestId = 'bbbbbbbb-0000-4000-8000-000000000002';
    const attempt = 'aaaaaaaa-0000-4000-8000-000000000001';
    const reference = 'abcd'.repeat(8);
    const target = { environment: 'dev-test', account: '900000001', form: 'aaaaaaaa-bbbb-4ccc-8ddd-000000000001', revision: 'copy' } as const;
    const scope: ReturnType<ReferralObjectReader['inspect']> = {
        deployment: 'hubspot-dev-test', protection: 'protected', purpose: 'synthetic-only', binding: 'sample',
        target, objectType: '2-900001', schemaRevision: 'v1', uiDomain: 'app-na2.hubspot.com',
        unique: ['intake_row_key', 'attempt'], immutable: true,
    };
    const verified = structuredClone(scope);
    const approved = { deployment: scope.deployment, protection: scope.protection, purpose: scope.purpose,
        status: 'published', target, heldOriginal: { form: 'aaaaaaaa-bbbb-4ccc-8ddd-000000000002', revision: 'held' } };
    const reservation = { source: 'independent-server', status: 'reserved', requestId, target, field: 'synthetic_join',
        reference, reservedAtMs: 1100, expiresAtMs: 2000 };
    const entries = Object.entries({ firstname: 'Alex', lastname: 'Example', email: 'sample@example.invalid',
        vpcs_destination_state: 'co', vpcs_customer_intake_bucket: 'chose_an_agent' });
    const originalSelection = 'synthetic';
    const retained = JSON.stringify({ reviewed: JSON.stringify({ originalSelection }), retainedAttempt: attempt });
    const record = JSON.stringify({ reservation, retained, blanks: {}, entries });
    const body = JSON.stringify({ fields: [...entries, ['synthetic_join', reference]].map(([name, value]) =>
        ({ name, value, objectTypeId: '0-1' })) });
    const marker = JSON.stringify({ approved, record, body, dispatchFromMs: 1400 });
    const pin = { binding: 'sample', requestId, attempt, reference, record, publication: JSON.stringify(approved),
        payloadBytes: 32000, bodyBytes: 64000 };

    const stamp = '2026-12-30T00:00:00.000Z';
    const row = (id: string, properties: Record<string, string>) => ({
        id, properties, createdAt: stamp, updatedAt: stamp, archived: false,
    });
    const receiptKey = 's-' + requestId;
    const m = row('2', { intake_row_key: 'm-' + requestId, attempt: 'm-' + attempt, payload: marker });
    let receipt: ReturnType<typeof row> | undefined;
    const reply = (url: string, status: number, raw: unknown) => ({ url, status, redirected: false,
        headers: new Headers({ 'content-type': 'application/json' }), json: async () => structuredClone(raw) });
    const get = vi.fn<StartReader['get']>(async url => {
        const key = new URL(url).pathname.split('/').pop()!;
        const item = key === receiptKey ? receipt : key === m.properties.intake_row_key ? m : undefined;
        return { scope: verified, response: reply(url, item ? 200 : 404, item),
            observation: { key, consistency: 'strong', coverage: 'complete', outcome: item ? 'present' : 'absent' } };
    });
    const reader: StartReader = { inspect: () => verified, current: () => true, get, nowMs: () => 1800, marker: () => marker };
    const postOnce = vi.fn<StartWriter['postOnce']>(async (_, consumed, url, init) => {
        if (receipt) throw Error('duplicate');
        receipt = row('3', JSON.parse(init.body).properties);
        return { scope: verified, consumed, response: reply(url, 201, receipt) };
    });
    const writer: StartWriter = { granted: () => true, postOnce };
    const start = Object.freeze({ requestId, marker, startedAtMs: 1750 });
    const build = (first = false): Pick<NativeTransportPorts, 'recordStart' | 'readStart'> =>
        nativeStartReceipt(scope, pin, reader, 1000, first ? { actor: 'initial', writer } : undefined);
    return { build, reader, writer, start, requestId, postOnce, get, receiptKey, attempt, m, saved: () => receipt! };
}

it('starts one insert synchronously and reconstructs the exact invocation after exit', async () => {
    const f = fixture();
    const first = f.build(true);
    const pending = first.recordStart(f.start);
    expect(f.postOnce).toHaveBeenCalledOnce();
    await expect(first.recordStart(f.start)).rejects.toThrow();
    await pending;
    const properties = f.saved().properties;
    expect(Object.keys(properties).sort()).toEqual(['attempt', 'intake_row_key', 'payload']);
    expect(properties).toMatchObject({ intake_row_key: f.receiptKey, attempt: 's-' + f.attempt });
    expect(properties.payload).not.toContain('sample@example.invalid');
    const cold = f.build();
    expect(await cold.readStart(f.requestId)).toEqual({ coverage: 'complete', records: [f.start] });
    await expect(cold.recordStart(f.start)).rejects.toThrow();
    expect(f.postOnce).toHaveBeenCalledOnce();
});

it('never synthesizes a start from the marker', async () => {
    const f = fixture();
    await expect(f.build().readStart(f.requestId)).rejects.toThrow();
    expect(f.postOnce).not.toHaveBeenCalled();
});

it.each(['early','future','fraction','crossed','wrong-marker','denied'])('holds %s before insert', async fault => {
    const f = fixture();
    const start = { ...f.start, startedAtMs: Number(f.start.startedAtMs) };
    if (fault === 'early') start.startedAtMs = 1399;
    if (fault === 'future') start.startedAtMs = 1801;
    if (fault === 'fraction') start.startedAtMs = 1700.1;
    if (fault === 'crossed') start.requestId += 'x';
    if (fault === 'wrong-marker') start.marker += ' ';
    if (fault === 'denied') f.writer.granted = () => false;
    await expect(f.build(true).recordStart(start)).rejects.toThrow();
    expect(f.postOnce).not.toHaveBeenCalled();
});

it.each(['id','time','attempt','ambiguous','marker','partial','changed','ownership'])('holds %s readback', async fault => {
    const f = fixture();
    const get = f.get.getMockImplementation()!;
    f.get.mockImplementation(async (url, options) => {
        const result = await get(url, options);
        if (url.includes(f.receiptKey)) {
            const saved = f.saved();
            if (fault === 'id') saved.id = '99';
            if (fault === 'time') saved.properties.payload = saved.properties.payload!.replace('1750','1751');
            if (fault === 'attempt') saved.properties.attempt = f.attempt;
            if (fault === 'ambiguous') result.observation = null;
            if (fault === 'partial') result.response.headers.set('content-range','bytes 1-2/3');
            if (fault === 'changed') saved.updatedAt = 'invalid';
        }
        return result;
    });
    if (fault === 'marker') f.m.properties.payload += ' ';
    if (fault === 'ownership') {
        const post = f.postOnce.getMockImplementation()!;
        f.postOnce.mockImplementation(async (...args) => ({ ...await post(...args), consumed: null }));
    }
    const first = f.build(true);
    await expect(first.recordStart(f.start)).rejects.toThrow();
    await expect(first.recordStart(f.start)).rejects.toThrow();
    expect(f.postOnce).toHaveBeenCalledOnce();
});

it('rejects late inserts but retains independent observation after expiry', async () => {
    const f = fixture();
    let now = 2000;
    f.reader.nowMs = () => now;
    await expect(f.build(true).recordStart(f.start)).rejects.toThrow();
    expect(f.postOnce).not.toHaveBeenCalled();
    const existing = fixture();
    now = 1800;
    existing.reader.nowMs = () => now;
    await existing.build(true).recordStart(existing.start);
    now = 2000;
    expect((await existing.build().readStart(existing.requestId)).records).toEqual([existing.start]);
});

it.each(['time','marker','key'])('rejects changed %s on cold read without write authority', async fault => {
    const f = fixture();
    await f.build(true).recordStart(f.start);
    const row = f.saved().properties;
    if (fault === 'time') row.payload = row.payload!.replace('1750','1751');
    if (fault === 'key') row.intake_row_key = 's-other';
    if (fault === 'marker') {
        const substitute = f.start.marker.replace('1400','1401');
        f.reader.marker = () => substitute;
        f.m.properties.payload = substitute;
    }
    await expect(f.build().readStart(f.requestId)).rejects.toThrow();
    expect(f.postOnce).toHaveBeenCalledOnce();
});

it('reconciles a lost acknowledgment through independent reads only', async () => {
    const f = fixture();
    const post = f.postOnce.getMockImplementation()!;
    f.postOnce.mockImplementation(async (...args) => { await post(...args); throw Error('lost'); });
    const first = f.build(true);
    await expect(first.recordStart(f.start)).rejects.toThrow();
    await expect(first.recordStart(f.start)).rejects.toThrow();
    expect((await f.build().readStart(f.requestId)).records).toEqual([f.start]);
    expect(f.postOnce).toHaveBeenCalledOnce();
});
