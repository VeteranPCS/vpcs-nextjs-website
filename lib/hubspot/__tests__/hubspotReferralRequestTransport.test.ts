import { expect, it, vi } from 'vitest';
import { createHubSpotInitialReferralClaim, createHubSpotReferralRequestReader, createHubSpotReferralRequestStore,
    type ReferralObjectReader, type ReferralObjectWriter } from '../hubspotReferralRequestTransport';
import { planSelectedAgentForm } from '../selectedAgentForm';

vi.mock('server-only', () => ({}));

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
    const context = { requestId, state: 'CO' } as const;
    const transaction = { areaId: '301', city: 'Boulder' };
    const region = { ...context, environment: 'dev-test', account: target.account,
        purpose: 'colorado-stand-in', region: 'BETH' } as const;
    const selection = { ...context, regionalOwner: { ...region, ownerId: '401' }, verified: true, identity: target, assignmentRevision: 'r1', directoryVersion: 'v1',
        binding: { contact: '202', areaId: '302' }, transaction } as const;
    const originalSelection = JSON.stringify(selection);
    const entries = Object.entries({ firstname: 'Alex', lastname: 'Example', email: 'sample@example.invalid',
        vpcs_destination_state: 'co', vpcs_customer_intake_bucket: 'chose_an_agent' });
    const plan = planSelectedAgentForm(entries, selection, {
        ...context, observed: target, verified: true, service: 'agent', bucket: 'chose_an_agent',
    }, { ...context, verified: true, service: 'agent', directoryVersion: 'v1', coverageAreaId: '302',
        assignment: { ...context, agentId: '202', revision: 'r1', status: 'eligible' },
        ownerEvidence: { ...region, source: 'independent-server', coverage: 'complete',
            matches: [{ ownerId: '401', active: true, assignable: true }] },
        area: { ...context, ...transaction, verified: true } }, { outcome: 'new' });
    if (plan.kind !== 'plan') throw new Error('Synthetic plan held');
    const retained = JSON.stringify({ reviewed: JSON.stringify({ originalSelection }), retainedAttempt: attempt });
    const record = JSON.stringify({ reservation, retained, blanks: {}, entries });
    const body = JSON.stringify({ fields: [...entries, ['synthetic_join', reference]].map(([name, value]) =>
        ({ name, value, objectTypeId: '0-1' })) });
    const marker = JSON.stringify({ approved, record, body, dispatchFromMs: 1400 });
    const pin = { binding: 'sample', requestId, attempt, reference, record, publication: JSON.stringify(approved),
        payloadBytes: 32000, bodyBytes: 64000 };
    const person = { requestId, customerKey: 'person', contactId: '201' };
    const customer = { ...person, currentIdentityRevision: 'r1', identityEvidence: {
        ...person, target, source: 'independent-server', coverage: 'complete', resolution: 'verified-existing',
        revision: 'r1', distinctIdentities: 1, unresolved: 0, conflicts: 0 } } as const;
    const customerBinding = JSON.stringify(customer.identityEvidence);
    const claim = { originalSelection, retained: JSON.stringify(plan), customerBinding };
    const accepted = { source: 'independent-server', status: 'accepted', matches: 1, originalSelection,
        binding: plan.binding, customerBinding } as const;
    const sealed = { ...pin, claim };
    const holder = { ...claim, holderId: 'cccccccc-0000-4000-8000-000000000003' };
    const root = 'https://api.hubapi.com/crm/v3/objects/2-900001';
    const rows = new Map<string, { id: string; properties: Record<string,string>; archived: boolean;
        createdAt: string; updatedAt: string }>();
    const reply = (url: string, status: number, raw: unknown) => ({ url, status, redirected: false,
        headers: new Headers({ 'content-type': 'application/json' }), json: async () => structuredClone(raw) });
    const get = vi.fn<ReferralObjectReader['get']>(async url => {
        const key = new URL(url).pathname.split('/').pop()!;
        const row = rows.get(key);
        return { scope: verified, response: reply(url, row ? 200 : 404, row),
            observation: { key, consistency: 'strong', coverage: 'complete', outcome: row ? 'present' : 'absent' } };
    });
    const postOnce = vi.fn<ReferralObjectWriter['postOnce']>(async (_, ownership, url, init) => {
        const { properties } = JSON.parse(init.body);
        if (rows.has(ownership.key) || [...rows.values()].some(r => r.properties.attempt === ownership.attempt))
            throw new Error('collision');
        const row = { id: String(rows.size + 1), properties, archived: false,
            createdAt: '2025-01-01T00:00:00.000Z', updatedAt: '2025-01-01T00:00:00.000Z' };
        rows.set(ownership.key, row);
        return { scope: verified, consumed: ownership, response: reply(url, 201, row) };
    });
    const reader: ReferralObjectReader = { inspect: () => verified, current: () => true, get,
        proof: () => ({ reservation: pin, marker, claim, accepted, customer }) };
    const writer: ReferralObjectWriter = { granted: (_, actor) => actor === 'sample-actor', postOnce };
    const build = (input = pin) => createHubSpotReferralRequestStore(scope, input, 'sample-actor', reader, writer, 1000);
    const recover = (input = pin) => createHubSpotReferralRequestReader(scope, input, reader, 1000);
    const store = build();
    const reserve = () => store.store.createOnce(requestId, attempt, record);
    return { reserve, store, recover, build, sealed, holder, scope, verified, postOnce, get, root,
        requestId, attempt, record, marker, rows, writer, reader };
}

it('round trips r, m and c through the accepted store and a new read-only instance', async () => {
    const f = fixture();
    expect(await f.reserve()).toBe(f.record);
    expect(await f.store.custody.createOnce(f.requestId, f.attempt, f.marker)).toBe(f.marker);
    const claimed = await f.build(f.sealed).claims.createIfAbsent(f.requestId, f.holder);
    expect(claimed.status).toBe('created');
    expect(await f.recover(f.sealed).readClaim(f.requestId)).toEqual(f.holder);
    expect(await f.reserve()).toBeNull();
    expect(f.postOnce).toHaveBeenCalledTimes(3);
    for (const [i, role] of ['r','m','c'].entries()) {
        const primary = role + '-' + f.requestId;
        const attempt = role === 'r' ? f.attempt : role + '-' + f.attempt;
        const [, ownership, url, init] = f.postOnce.mock.calls[i]!;
        expect(ownership).toStrictEqual({ key: primary, actor: 'sample-actor', attempt, role });
        expect(url).toBe(f.root);
        expect(init).toStrictEqual({ method: 'POST', cache: 'no-store', redirect: 'error', credentials: 'omit',
            headers: { 'Content-Type': 'application/json' }, signal: expect.any(AbortSignal),
            body: JSON.stringify({ properties: { intake_row_key: primary, attempt,
                payload: f.rows.get(primary)!.properties.payload } }) });
    }
    for (const [url, options] of f.get.mock.calls) {
        expect(url).toMatch(new RegExp('^' + f.root + '/[rmc]-' + f.requestId +
            '[?]idProperty=intake_row_key&properties=intake_row_key%2Cattempt%2Cpayload$'));
        expect(options.method).toBe('GET');
    }
});

it.each(['404 alone', 'other key', 'other scope', 'partial', 'revoked', 'no grant'])(
    'never sends without %s checks', async fault => {
        const f = fixture();
        const read = f.get.getMockImplementation()!;
        f.get.mockImplementationOnce(async (...args) => {
            const result = await read(...args);
            if (fault === '404 alone') result.observation = null;
            if (fault === 'other key') result.observation!.key = 'other';
            if (fault === 'other scope') result.scope = { ...result.scope, objectType: '2-900002' };
            if (fault === 'partial') result.response.headers.set('Content-Range', 'items 0-0/2');
            if (fault === 'revoked') f.verified.schemaRevision = 'other';
            return result;
        });
        if (fault === 'no grant') f.writer.granted = () => false;
        expect(await f.reserve()).toBeNull();
        expect(f.postOnce).not.toHaveBeenCalled();
    });

it.each(['lost','conflict','actor','time','id','payload','redirect','drift','attempt'])(
    'holds %s without another POST', async fault => {
        const f = fixture();
        const send = f.postOnce.getMockImplementation()!;
        f.postOnce.mockImplementationOnce(async (...args) => {
            const result = await send(...args);
            const row = f.rows.get(args[1].key)!;
            if (fault === 'lost') throw new Error('private');
            if (fault === 'conflict') result.response = { ...result.response, status: 409 };
            if (fault === 'actor') result.consumed = null;
            if (fault === 'time') row.createdAt = '2025-02-30T00:00:00Z';
            if (fault === 'id') row.id = '001';
            if (fault === 'payload') row.properties.payload = 'different';
            if (fault === 'redirect') result.response = { ...result.response, redirected: true };
            if (fault === 'attempt') row.properties.attempt = 'other';
            if (fault === 'drift') result.response.json = async () => {
                const before = structuredClone(row);
                row.updatedAt = '2025-01-02T00:00:00.000Z';
                return before;
            };
            return result;
        });
        expect(await f.reserve()).toBeNull();
        expect(await f.reserve()).toBeNull();
        if (fault === 'lost') expect(await f.recover().store.readMarker(f.requestId))
            .toEqual({ coverage: 'complete', records: [f.record] });
        expect(f.postOnce).toHaveBeenCalledOnce();
    });

it('requires atomic ownership even when two instances independently observe vacancy', async () => {
    const f = fixture();
    const competing = f.build();
    const dispatch = f.postOnce.getMockImplementation()!;
    let consumed = false;
    const sent = vi.fn(dispatch);
    f.postOnce.mockImplementation(async (...args) => {
        if (consumed) throw new Error('grant unavailable');
        consumed = true;
        return sent(...args);
    });
    const results = await Promise.all([f.reserve(),
        competing.store.createOnce(f.requestId, f.attempt, f.record)]);
    expect(results.filter(Boolean)).toEqual([f.record]);
    expect(f.postOnce).toHaveBeenCalledTimes(2);
    expect(sent).toHaveBeenCalledOnce();
    expect(f.rows.size).toBe(1);
});

it('keeps provider failures private on an independent recovery read', async () => {
    const f = fixture();
    f.get.mockRejectedValueOnce(new Error('private synthetic provider diagnostic'));
    await expect(f.recover().store.readMarker(f.requestId)).rejects.toThrow(/^Referral transport held$/);
    expect(f.postOnce).not.toHaveBeenCalled();
});

async function initial() {
    const f = fixture();
    expect(await f.reserve()).toBe(f.record);
    expect(await f.store.custody.createOnce(f.requestId, f.attempt, f.marker)).toBe(f.marker);
    let authorized = true;
    const writer = { postOnce: f.postOnce, granted: vi.fn<ReferralObjectWriter['granted']>(
        (_, actor, role) => authorized && actor === 'deal-actor' && role === 'c') };
    const open = () => createHubSpotInitialReferralClaim(f.scope, f.sealed, 'deal-actor', f.reader, writer, 1000);
    return { ...f, open, revoke: () => { authorized = false; } };
}

it('issues one claim-backed continuation and never reissues from cold readback', async () => {
    const f = await initial();
    const op = f.open();
    expect(Object.keys(op).sort()).toEqual(['claims', 'close', 'consumeOnce']);
    expect((await op.claims.createIfAbsent(f.requestId, f.holder)).status).toBe('created');
    expect(f.postOnce.mock.calls[2]?.[1]).toMatchObject({ actor: 'deal-actor', role: 'c' });
    const [grant, duplicate] = await Promise.all([op.consumeOnce(f.requestId, f.holder),
        op.consumeOnce(f.requestId, f.holder)]);
    expect(grant).toStrictEqual({ requestId: f.requestId, winner: f.holder, grant: {
        source: 'durable-claim', status: 'initial-grant', holderId: f.holder.holderId,
        retained: f.holder.retained, customerBinding: f.holder.customerBinding,
    } });
    expect(duplicate).toBeNull();
    const recovered = await f.recover(f.sealed).readClaim(f.requestId);
    const cold = f.open();
    expect((await cold.claims.createIfAbsent(f.requestId, recovered)).status).toBe('uncertain');
    expect(await cold.consumeOnce(f.requestId, recovered)).toBeNull();
    expect(f.postOnce).toHaveBeenCalledTimes(3);
});

it.each(['closed', 'revoked', 'replaced'])('holds a %s initial claim without another insert', async fault => {
    const f = await initial();
    const op = f.open();
    expect((await op.claims.createIfAbsent(f.requestId, f.holder)).status).toBe('created');
    if (fault === 'closed') op.close();
    if (fault === 'revoked') f.revoke();
    if (fault === 'replaced') f.rows.get('c-' + f.requestId)!.id = '99';
    expect(await op.consumeOnce(f.requestId, f.holder)).toBeNull();
    expect(f.postOnce).toHaveBeenCalledTimes(3);
});
