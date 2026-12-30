import { createAgentAdmissionStorage, recoverAgentAdmissionStorage, type AdmissionPort } from '../agentAdmissionStorage';
import { expect, it, vi } from 'vitest';
import { planSelectedAgentForm } from '../selectedAgentForm';
import { agentAdmissionReceipt, recoverAgentAdmission } from '../agentAdmissionReceipt';

vi.mock('server-only', () => ({}));

const attempt = 'aaaaaaaa-0000-4000-8000-000000000001';

function fixture(requestId = 'bbbbbbbb-0000-4000-8000-000000000002') {
    const target = { environment: 'dev-test', account: 'sample', form: 'isolated-copy', revision: 'draft-v2' } as const;
    const scope = { requestId, state: 'CO' } as const;
    const region = { ...scope, environment: 'dev-test', account: 'sample', purpose: 'colorado-stand-in', region: 'BETH' } as const;
    const regionalOwner = { ...region, ownerId: '42001' };
    const transaction = { areaId: 'city-one', city: 'Boulder' };
    const binding = { contact: 'agent-one', areaId: 'coverage-one' };
    const selection = { ...scope, verified: true, identity: target, assignmentRevision: 'assignment-one',
        directoryVersion: 'directory-one', regionalOwner, transaction, binding } as const;
    const originalSelection = JSON.stringify(selection);
    const choice = { alias: 'sample-agent', area: 'North', state: 'CO' };
    const reviewed = JSON.stringify({ choice, originalSelection });
    const resolve = Object.defineProperty(() => binding, 'matchesTarget', {
        value: (env: string, account: string, version: string) =>
            env === 'dev-test' && account === 'sample' && version === 'directory-one',
    });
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
    const fields = { firstname: 'Alex', lastname: 'Example', email: 'alex@example.test', mobilephone: '+1 (303) 555-0100',
        vpcs_destination_state: 'co', vpcs_customer_intake_bucket: 'chose_an_agent' };
    const callback = Object.entries({ ...fields, submission_attempt_id: attempt, measurement_version: 2 });
    const reference = '1234567890abcdef1234567890abcdef';
    const field = 'synthetic_join';
    const reservation = { source: 'independent-server', status: 'reserved', requestId, target,
        field, reference, reservedAtMs: 1100, expiresAtMs: 2000 } as const;
    const draft = { kind: 'isolated-colorado-contact-answers', target,
        heldOriginal: { form: 'held', revision: 'original-v1' } } as const;
    const capability = { ...draft, source: 'independent-server', correlation: 'round-trip',
        fields: ['firstname', 'lastname', 'email', 'mobilephone', field] } as const;
    const approval = { attempt, reviewed, href: '/sample', choice, form, current, callback,
        requestId, target, reference, reservedAtMs: 1100, expiresAtMs: 2000 };
    const person = { requestId, customerKey: 'person', contactId: 'customer' };
    const identityEvidence = { ...person, target, source: 'independent-server', coverage: 'complete',
        resolution: 'verified-existing', revision: 'i1', distinctIdentities: 1, unresolved: 0, conflicts: 0 };
    const customer = { ...person, currentIdentityRevision: 'i1', identityEvidence };
    const submissionKey = 'conversion-one';
    const reserved = planSelectedAgentForm(Object.entries(fields), selection, form, current, { outcome: 'new' });
    if (reserved.kind !== 'plan') throw new Error('Invalid reservation fixture');
    const retainedBinding = JSON.stringify(reserved.binding);
    const record = JSON.stringify({ requestId, attempt, reviewed, retainedBinding });
    const pin = { target, requestId, submissionKey, originalSelection, retainedBinding,
        customerBinding: JSON.stringify(identityEvidence) };
    const raw = { conversionId: submissionKey, submittedAt: 1600, pageUrl: '', values: [
        { name: 'firstname', value: 'Alex' }, { name: 'lastname', value: 'Example' },
        { name: 'email', value: 'alex@example.test' }, { name: 'mobilephone', value: '+1 (303) 555-0100' },
        { name: field, value: reference },
    ] };
    const audit = { requestId, target, submissionKey, receivedAt: '1970-01-01T00:00:01.600Z',
        originalNative: JSON.stringify(raw) };
    const pair = { requestId, conversionId: submissionKey };
    const admission = { source: 'independent-server', coverage: 'complete', status: 'accepted',
        target, byRequest: [pair], byConversion: [pair], originalSelection, optIn: false };
    const window = { target, requestId, field, fromMs: 1100, throughMs: 1900, maxPages: 1 };

    // A new worker sees serialized evidence and independent readers only.
    const saved = structuredClone({ pin, customer, audit, context: { draft, approval }, window, reservation });
    const readPage = vi.fn(async () => ({ target, after: null, body: { results: [raw] } }));

    const authority = { directory, capability: () => capability };
    const row = agentAdmissionReceipt(saved.context, authority, record);
    if (row === 'hold') throw new Error('Invalid receipt fixture');

    const fresh = { draft, form, current };
    const recover = (read: unknown) => recoverAgentAdmission(read, attempt, fresh, saved.pin, saved.customer, saved.audit,
        authority, saved.window, saved.reservation, {
            isolated: true, boundTarget: target, coverage: { target, fromMs: 1100, throughMs: 1900, coverage: 'complete' },
            readPage, readAdmission: async () => admission,
        });

    const config = { target, objectType: '2-900000000000000001', uiDomain: 'app-na2.hubspot.com',
        schemaRevision: 'sample-schema', uniqueDealProperty: 'sample_deal_request' } as const;
    const time = '2026-01-01T00:00:00Z';
    const created = { id: '900000000000000002', archived: false, createdAt: time, updatedAt: time, properties: row };
    const observed = JSON.parse(JSON.stringify(created));
    const reply = (url: string, status: number, data: unknown) => ({ url, status, redirected: false,
        headers: new Headers({ 'content-type': 'application/json' }), json: async () => structuredClone(data) });
    const post = vi.fn<AdmissionPort['post']>(async url => reply(url, 201, created));
    const get = vi.fn<AdmissionPort['get']>(async url => ({ binding: config, version: 'one',
        consistency: 'strong', response: reply(url, 200, observed) }));
    const markers: string[] = [];
    const receipts: string[] = [];
    const dispatch = {
        createOnce: vi.fn(async (id: string, ref: string, marker: string) => {
            if (id !== requestId || ref !== attempt || markers.length) return null;
            markers.push(marker);
            return marker;
        }),
        readMarker: async () => ({ coverage: 'complete' as const, records: [...markers] }),
    };
    const acknowledgments = {
        createOnce: vi.fn(async (_id: string, value: string) => {
            if (receipts.length) return null;
            receipts.push(value);
            return value;
        }),
        readMarker: async () => ({ coverage: 'complete' as const, records: [...receipts] }),
    };
    const port: AdmissionPort = { dispatch, acknowledgments, authenticated: true, isolated: true, restricted: true, unique: true,
        immutable: true, uniqueAttempt: true, boundTarget: target, uniqueDealProperty: config.uniqueDealProperty,
        bound: config, post, get };
    const open = () => createAgentAdmissionStorage(config, 'one', port, saved.context, authority, record);
    const restart = () => {
        const { post: omitted, ...read } = port;
        expect(omitted).toBe(post);
        return recoverAgentAdmissionStorage(config, 'one', {
            ...read, dispatch: { readMarker: dispatch.readMarker }, acknowledgments: { readMarker: acknowledgments.readMarker },
        }, saved.context, authority, record);
    };
    const store = open();
    if (store === 'hold') throw new Error('Invalid storage fixture');
    return { restart, dispatch, acknowledgments, markers, receipts, open, store, port, post, get, observed, row, reply, recover, saved };
}

it('encodes exactly three properties and reads the same primary key before reporting a reservation', async () => {
    const f = fixture();
    expect(await Promise.all([f.store.createOnce(), f.store.createOnce()])).toEqual(['reserved', 'hold']);
    const url = 'https://api.hubapi.com/crm/v3/objects/2-900000000000000001';
    expect(f.post).toHaveBeenCalledExactlyOnceWith(url, { method: 'POST', redirect: 'error', cache: 'no-store',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ properties: f.row }) });
    expect(f.get).toHaveBeenCalledExactlyOnceWith(url + '/' + f.row.intake_row_key +
        '?idProperty=intake_row_key&properties=intake_row_key%2Cattempt%2Cpayload',
    { method: 'GET', redirect: 'error', cache: 'no-store' });
});

it.each(['collision', 'uncertain'])('compares read-only after %s without issuing a second insert', async outcome => {
    const f = fixture();
    if (outcome === 'collision') f.post.mockImplementationOnce(async url => f.reply(url, 409, {}));
    else f.post.mockRejectedValueOnce(new Error('Lost reply'));
    expect(await f.store.createOnce()).toBe(outcome);
    expect(await f.store.createOnce()).toBe('hold');
    const restarted = f.restart();
    if (restarted === 'hold') throw new Error('Missing comparison');
    const read = await restarted.reconcile();
    expect(read).toBe('hold-unbound-match');
    expect(await f.recover(read)).toBe('hold');
    expect(Object.keys(restarted)).toEqual(['reconcile']);
    expect(f.post).toHaveBeenCalledOnce();
});

it.each(['intake_row_key', 'attempt', 'payload'])('holds changed %s even after 201', async key => {
    const f = fixture();
    f.observed.properties[key] += 'x';
    expect(await f.store.createOnce()).toBe('uncertain');
    expect(await f.store.reconcile()).toBe('hold');
    expect(f.post).toHaveBeenCalledOnce();
});

it.each(['authenticated', 'uniqueAttempt', 'immutable', 'unique', 'restricted', 'isolated', 'uniqueDealProperty'])(
    'requires independent %s before insert', async key => {
        const f = fixture();
        Object.assign(f.port, { [key]: false });
        expect(await f.store.createOnce()).toBe('hold');
        expect(f.post).not.toHaveBeenCalled();
    });

it('holds a changed form and an unavailable direct read', async () => {
    const f = fixture();
    Object.assign(f.saved.context.draft.target, { revision: 'changed' });
    expect(await f.store.createOnce()).toBe('hold');
    expect(f.post).not.toHaveBeenCalled();
    const g = fixture();
    g.get.mockRejectedValue(new Error('Unknown'));
    expect(await g.store.createOnce()).toBe('uncertain');
    expect(await g.store.reconcile()).toBe('hold');
    expect(await g.store.createOnce()).toBe('hold');
    expect(g.post).toHaveBeenCalledOnce();
});

it('does not dispatch again from a fresh instance', async () => {
    const f = fixture();
    expect(await f.store.createOnce()).toBe('reserved');
    const other = f.open();
    if (other === 'hold') throw new Error();
    expect(await other.createOnce()).toBe('hold');
    expect(f.post).toHaveBeenCalledOnce();
});

it.each(['id', 'createdAt', 'updatedAt'])('rejects changed physical %s across restart', async field => {
    const f = fixture();
    expect(await f.store.createOnce()).toBe('reserved');
    f.observed[field] = field === 'id' ? '999' :
        field === 'createdAt' ? '2025-01-01T00:00:00Z' : '2026-01-01T00:00:01Z';
    const other = f.restart();
    if (other === 'hold') throw new Error();
    expect(await other.reconcile()).toBe('hold');
});

it('excludes concurrent instances and preserves a 201 through a failed direct read', async () => {
    const f = fixture();
    const other = f.open();
    if (other === 'hold') throw new Error();
    f.get.mockRejectedValueOnce(new Error('Interrupted'));
    expect(await Promise.all([f.store.createOnce(), other.createOnce()])).toEqual(['uncertain', 'hold']);
    expect(f.receipts).toHaveLength(1);
    f.observed.id = '999';
    const restarted = f.restart();
    if (restarted === 'hold') throw new Error();
    expect(await restarted.reconcile()).toBe('hold');
    expect(f.post).toHaveBeenCalledOnce();
});

it('requires exact custody readback before dispatch or recovery', async () => {
    const f = fixture();
    f.dispatch.createOnce.mockImplementationOnce(async (_id, _ref, marker) => marker);
    expect(await f.store.createOnce()).toBe('hold');
    expect(await f.store.reconcile()).toBe('hold');
    expect(f.post).not.toHaveBeenCalled();
    expect(f.get).not.toHaveBeenCalled();
});

it('never repeats an uncertain POST after restart', async () => {
    const f = fixture();
    f.post.mockRejectedValueOnce(new Error('Lost reply'));
    expect(await f.store.createOnce()).toBe('uncertain');
    const other = f.open();
    if (other === 'hold') throw new Error();
    expect(await other.createOnce()).toBe('hold');
    expect(f.post).toHaveBeenCalledOnce();
});

it.each(['id', 'createdAt', 'updatedAt'])('keeps a matching payload unbound after journal failure and changed %s', async field => {
    const f = fixture();
    f.acknowledgments.createOnce.mockRejectedValueOnce(new Error('Journal unavailable'));
    expect(await f.store.createOnce()).toBe('uncertain');
    expect(f.receipts).toHaveLength(0);
    f.observed[field] = field === 'id' ? '999' :
        field === 'createdAt' ? '2025-01-01T00:00:00Z' : '2026-01-01T00:00:01Z';
    const reader = f.restart();
    if (reader === 'hold') throw new Error();
    const read = await reader.reconcile();
    expect(read).toBe('hold-unbound-match');
    expect(await f.recover(read)).toBe('hold');
    const fresh = f.open();
    if (fresh === 'hold') throw new Error();
    expect(await fresh.createOnce()).toBe('hold');
    expect(f.post).toHaveBeenCalledOnce();
});

it('releases a verified record after restart with an exact retained acknowledgment', async () => {
    const f = fixture();
    expect(await f.store.createOnce()).toBe('reserved');
    const reader = f.restart();
    if (reader === 'hold') throw new Error();
    expect(await f.recover(await reader.reconcile())).toMatchObject({ dealRequestId: f.saved.pin.requestId });
    expect(f.post).toHaveBeenCalledOnce();
});
