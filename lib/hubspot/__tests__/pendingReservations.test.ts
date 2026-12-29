import { expect, it, vi } from 'vitest';
import { recoverPendingAgents } from '../pendingReservations';
import type { DurableClaimTransport } from '../durableClaim';
import { reserveAgentSubmission, type SubmissionRecovery } from '../submissionHandoff';

vi.mock('server-only', () => ({}));

function resolver() {
    return Object.defineProperty(() => ({ contact: 'agent-one', areaId: 'coverage-one' }), 'matchesTarget', {
        value: (env: string, account: string, version: string) =>
            env === 'dev-test' && account === 'sample' && version === 'directory-one',
    });
}

async function seed(requestId = 'request-one', conversionId = 'conversion-one',
    attempt = 'aaaaaaaa-0000-4000-8000-000000000001') {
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

    const person = { requestId, customerKey: 'person', contactId: 'customer' };
    const customer = { ...person, currentIdentityRevision: 'r1', identityEvidence: {
        ...person, target, source: 'independent-server', coverage: 'complete', resolution: 'verified-existing',
        revision: 'r1', unresolved: 0, conflicts: 0, distinctIdentities: 1,
    } };
    const pin = { requestId, target, submissionKey: conversionId, originalSelection,
        retainedBinding: JSON.stringify({ identity: target, requestId, optIn: false, regionalOwner,
            fields: { ...fields, mobilephone: '' } }), customerBinding: JSON.stringify(customer.identityEvidence) };
    const match = { attempt, reviewed, pin, current, customer };
    const pair = { requestId, conversionId };
    const values = Object.entries(fields).map(([name, value]) => ({ name, value }));
    const admission = { source: 'independent-server', coverage: 'complete', status: 'accepted',
        target, byRequest: [pair], byConversion: [pair], originalSelection, optIn: false };
    const page = { target, after: null, body: { results: [{ conversionId, submittedAt: 1500, pageUrl: '', values }] } };
    return JSON.stringify({ record, match, admission, page });
}

function restart(serialized: string) {
    const { record, match, admission, page } = JSON.parse(serialized);
    const target = { environment: 'dev-test', account: 'sample', form: 'intro', revision: 'form-v1' } as const;
    const window: Parameters<typeof recoverPendingAgents>[0] = { target, fromMs: 1000, throughMs: 2000, maxPages: 2, version: 'snapshot-one' };
    const row = { requestId: String(match.pin.requestId), reservedAtMs: 1100 };
    const first = { scope: structuredClone(window), coverage: 'complete', after: null, next: 'more', rows: [row] };
    const last = { scope: structuredClone(window), coverage: 'complete', after: 'more', next: null, rows: [] as typeof row[] };
    const pending = { scope: structuredClone(window), coverage: 'complete', status: 'pending', ...row, records: [record] };
    const readPending = vi.fn(async () => pending);
    const readPage = vi.fn(async (_scope: typeof window, after: string | null) => after === null ? first : last);
    const lookup = vi.fn<SubmissionRecovery['lookup']>(async () => ({ coverage: 'complete', matches: [match] }));
    const native = { isolated: true as const, boundTarget: target, readPage: async () => page, readAdmission: async () => admission };
    const resolve = resolver();
    const index = { environment: 'dev-test', account: 'sample', objectType: 'claim',
        requestProperty: 'request', evidenceProperty: 'proof', revision: 'v1' };
    const markers: string[] = [];
    const claims: string[] = [];
    const transport: DurableClaimTransport = {
        custody: {
            async createOnce(_, value) { if (markers.length) return null; markers.push(value); return value; },
            async readMarker() { return { coverage: 'complete', records: markers.slice() }; },
        },
        async inspect() { return { ...index, purpose: 'dedicated-request-claims', unique: true, immutable: true, writable: true }; },
        async create(_, value) { if (claims.length) return null; claims.push(value); return value; },
        async read(key) { return { ...key, coverage: 'complete', records: claims.slice() }; },
    };
    const readCurrentPending = vi.fn(async (_scope: typeof window, _ids: readonly string[]) => ({
        scope: structuredClone(window), coverage: 'complete', rows: [structuredClone(pending)],
    }));
    const store = { readPage, readPending, readCurrentPending };
    const run = () => recoverPendingAgents(window, store, { lookup }, resolve,
        index, transport, 1000, native);
    return { run, store, readCurrentPending, window, transport, native, first, last, pending, page, lookup, readPage, readPending, markers, claims };
}

it('discovers a later page after serialized restart without browser context', async () => {
    const f = restart(await seed());
    f.last.rows.push(f.first.rows.pop()!);
    expect(await f.run()).toEqual([expect.objectContaining({ kind: 'propose-first-write' })]);
    expect(f.readPage.mock.calls.map(call => call[1])).toEqual([null, 'more']);
    expect(await f.run()).toEqual(['hold']);
    expect([f.markers.length, f.claims.length]).toEqual([1, 1]);
});

it('allows only one proposal across two workers reading the same pending snapshot', async () => {
    const f = restart(await seed());
    const results = (await Promise.all([f.run(), f.run()])).flat();
    expect(results).toContain('hold');
    expect(results).toContainEqual(expect.objectContaining({ kind: 'propose-first-write' }));
    expect(f.lookup).toHaveBeenCalledTimes(2);
    expect([f.markers.length, f.claims.length]).toEqual([1, 1]);
});

it.each(['duplicate', 'target', 'revision', 'window', 'version', 'partial', 'loop', 'limit', 'cursor', 'time'])(
    'rejects %s before releasing any earlier page', async fault => {
        const f = restart(await seed());
        if (fault === 'duplicate') f.last.rows.push(f.first.rows[0]!);
        if (fault === 'target') f.last.scope.target.account = 'other';
        if (fault === 'revision') f.last.scope.target.revision = 'other';
        if (fault === 'window') f.last.scope.throughMs++;
        if (fault === 'version') f.last.scope.version = 'other';
        if (fault === 'partial') f.last.coverage = 'partial';
        if (fault === 'loop' || fault === 'limit') Object.assign(f.last, { next: fault === 'loop' ? 'more' : 'third' });
        if (fault === 'cursor') f.last.after = 'wrong';
        if (fault === 'time') f.first.rows[0]!.reservedAtMs = 999;
        expect(await f.run()).toBe('hold');
        expect(f.readPending).not.toHaveBeenCalled();
        expect(f.lookup).not.toHaveBeenCalled();
    });

it.each(['completed', 'target', 'stale', 'different-time', 'early', 'late'])(
    'holds %s evidence before custody', async fault => {
        const f = restart(await seed());
        if (fault === 'completed') f.pending.status = 'complete';
        if (fault === 'target') f.pending.scope.target.form = 'other';
        if (fault === 'stale') f.pending.scope.version = 'other';
        if (fault === 'different-time') f.pending.reservedAtMs++;
        if (fault === 'early') f.page.body.results[0].submittedAt = 1099;
        if (fault === 'late') f.page.body.results[0].submittedAt = 2001;
        expect(await f.run()).toEqual(['hold']);
        expect([f.markers.length, f.claims.length]).toEqual([0, 0]);
    });

it('holds a stale row independently and continues to the eligible reservation', async () => {
    const f = restart(await seed());
    f.first.rows.unshift({ requestId: 'another', reservedAtMs: 1100 });
    expect(await f.run()).toEqual(['hold', expect.objectContaining({ kind: 'propose-first-write' })]);
    expect(f.lookup).toHaveBeenCalledOnce();
    expect([f.markers.length, f.claims.length]).toEqual([1, 1]);
});

for (const stage of ['native', 'marker', 'claim', 'readback'] as const) {
    it.each(['complete', 'excluded', 'records', 'account', 'time', 'request', 'version', 'coverage', 'cutoff'])(
        'holds pending %s drift during ' + stage + ' even after restoration', async fault => {
            const f = restart(await seed());
            const original = structuredClone(f.pending);
            const cutoff = f.window.throughMs;
            const change = vi.fn(() => {
                if (fault === 'complete' || fault === 'excluded') f.pending.status = fault;
                if (fault === 'records') f.pending.records.push('extra');
                if (fault === 'account') f.pending.scope.target.account = 'other';
                if (fault === 'time') f.pending.reservedAtMs++;
                if (fault === 'request') f.pending.requestId = 'other';
                if (fault === 'version') f.pending.scope.version = 'other';
                if (fault === 'coverage') f.pending.coverage = 'partial';
                if (fault === 'cutoff') f.window.throughMs = 1499;
            });
            const restore = () => {
                Object.assign(f.pending, original);
                f.window.throughMs = cutoff;
            };
            const { custody } = f.transport;
            const inspect = f.transport.inspect;
            const marker = custody.createOnce;
            const readMarker = custody.readMarker;
            const create = f.transport.create;
            const read = f.transport.read;
            if (stage === 'native') {
                f.native.readPage = async () => { change(); return f.page; };
                f.transport.inspect = async () => { restore(); return inspect(); };
            } else if (stage === 'marker') {
                custody.createOnce = async (...args) => { const reply = await marker(...args); change(); return reply; };
                custody.readMarker = async key => { if (f.markers.length) restore(); return readMarker(key); };
            } else if (stage === 'claim') {
                f.transport.create = async (...args) => { const reply = await create(...args); change(); return reply; };
                f.transport.read = async key => { restore(); return read(key); };
            } else {
                f.transport.read = async key => { const reply = await read(key); change(); return reply; };
                f.transport.inspect = async () => { restore(); return inspect(); };
            }
            const result = await f.run();
            expect(change).toHaveBeenCalledOnce();
            expect(result).toEqual(['hold']);
            const counts = [stage === 'native' ? 0 : 1, stage === 'claim' || stage === 'readback' ? 1 : 0];
            expect([f.markers.length, f.claims.length]).toEqual(counts);
            if (stage === 'marker' || stage === 'claim') {
                expect(f.pending).toEqual(original);
                expect(f.window.throughMs).toBe(cutoff);
                expect(await f.run()).toEqual(['hold']);
                expect([f.markers.length, f.claims.length]).toEqual(counts);
            }
        });
}

it('keeps a changed pending proof held across overlapping workers', async () => {
    const f = restart(await seed());
    f.native.readPage = async () => { f.pending.status = 'excluded'; return f.page; };
    expect(await Promise.all([f.run(), f.run()])).toEqual([['hold'], ['hold']]);
    expect([f.markers.length, f.claims.length]).toEqual([0, 0]);
});

it.each(['unchanged', 'excluded', 'complete', 'conflict', 'cutoff', 'version', 'restored', 'rejected'])(
    'rechecks earlier proposals through a stale second page (%s)', async fault => {
        const f = restart(await seed());
        const second = { requestId: 'another', reservedAtMs: 1200 };
        f.last.rows.push(second);
        const saved = structuredClone(f.pending);
        const originalWindow = structuredClone(f.window);
        const stale = { ...saved, ...second, status: 'complete' };
        f.readPending.mockResolvedValueOnce(f.pending).mockImplementationOnce(async () => {
            if (fault === 'excluded' || fault === 'complete') f.pending.status = fault;
            if (fault === 'conflict') f.pending.records.push('conflict');
            if (fault === 'cutoff') f.window.throughMs = 1499;
            if (fault === 'version') f.window.version = 'changed';
            if (fault === 'restored' || fault === 'rejected') f.pending.status = 'excluded';
            if (fault === 'rejected') throw new Error('unavailable');
            return stale;
        });
        if (fault === 'restored' || fault === 'rejected') {
            f.last.rows.push({ requestId: 'third', reservedAtMs: 1300 });
            f.readPending.mockImplementationOnce(async () => {
                Object.assign(f.pending, saved);
                return { ...stale, requestId: 'third' };
            });
        }
        const results = await f.run();
        expect(f.readPending).toHaveBeenCalledTimes(1 + f.last.rows.length);
        expect(results).toEqual([fault === 'unchanged' ? expect.objectContaining({ kind: 'propose-first-write' }) : 'hold',
            ...f.last.rows.map(() => 'hold')]);
        expect([f.markers.length, f.claims.length]).toEqual([1, 1]);
        Object.assign(f.pending, saved);
        Object.assign(f.window, originalWindow);
        expect(await f.run()).toEqual(['hold', ...f.last.rows.map(() => 'hold')]);
        expect([f.markers.length, f.claims.length]).toEqual([1, 1]);
    });

it.each(['pending', 'complete', 'excluded'])('rechecks detached first-page proof after a later row (%s)', async status => {
    const f = restart(await seed());
    const second = { requestId: 'another', reservedAtMs: 1200 };
    f.last.rows.push(second);
    f.readPending.mockResolvedValueOnce(structuredClone(f.pending)).mockImplementationOnce(async () => {
        f.pending.status = status;
        return { ...structuredClone(f.pending), ...second, status: 'complete' };
    });
    expect(await f.run()).toEqual([status === 'pending' ? expect.objectContaining({ kind: 'propose-first-write' }) : 'hold', 'hold']);
    expect(f.readCurrentPending).toHaveBeenCalledExactlyOnceWith(f.window, ['request-one']);
    f.pending.status = 'pending';
    expect(await f.run()).toEqual(['hold', 'hold']);
    expect(f.readCurrentPending).toHaveBeenCalledOnce();
    expect([f.markers.length, f.claims.length]).toEqual([1, 1]);
});

it('holds an unsupported store before custody', async () => {
    const f = restart(await seed());
    Reflect.deleteProperty(f.store, 'readCurrentPending');
    expect(await f.run()).toBe('hold');
    expect([f.markers.length, f.claims.length]).toEqual([0, 0]);
});

it.each(['missing', 'partial', 'duplicate', 'unavailable', 'record', 'time', 'version', 'target', 'scope-drift'])(
    'holds on %s final group evidence without reopening custody', async fault => {
        const f = restart(await seed());
        f.readPending.mockResolvedValueOnce(structuredClone(f.pending));
        f.readCurrentPending.mockImplementationOnce(async () => {
            const row = structuredClone(f.pending);
            const scope = structuredClone(f.window);
            if (fault === 'unavailable') throw new Error('unavailable');
            if (fault === 'record') row.records = ['different'];
            if (fault === 'time') row.reservedAtMs++;
            if (fault === 'version') scope.version = 'other';
            if (fault === 'target') scope.target.account = 'other';
            if (fault === 'scope-drift') f.window.throughMs--;
            return { scope, coverage: fault === 'partial' ? 'partial' : 'complete',
                rows: fault === 'missing' ? [] : fault === 'duplicate' ? [row, row] : [row] };
        });
        expect(await f.run()).toEqual(['hold']);
        f.window.throughMs = 2000;
        expect(await f.run()).toEqual(['hold']);
        expect(f.readCurrentPending).toHaveBeenCalledOnce();
        expect([f.markers.length, f.claims.length]).toEqual([1, 1]);
    });

it.each(['complete', 'missing', 'excluded'])('checks two winners in one current group (%s)', async mode => {
    const f = restart(await seed());
    const second = restart(await seed('request-two', 'conversion-two', 'bbbbbbbb-0000-4000-8000-000000000002'));
    const id = second.pending.requestId;
    f.last.rows.push({ requestId: id, reservedAtMs: second.pending.reservedAtMs });
    f.readPending.mockResolvedValueOnce(structuredClone(f.pending)).mockResolvedValueOnce(structuredClone(second.pending));
    f.lookup.mockResolvedValueOnce(await f.lookup('request-one')).mockResolvedValueOnce(await second.lookup(id));
    vi.spyOn(f.native, 'readAdmission').mockResolvedValueOnce(await f.native.readAdmission())
        .mockResolvedValueOnce(await second.native.readAdmission());
    f.page.body.results.push(second.page.body.results[0]);
    const { custody, create, read } = f.transport;
    f.transport.custody = {
        createOnce: (key, value) => (key === id ? second.transport.custody : custody).createOnce(key, value),
        readMarker: key => (key === id ? second.transport.custody : custody).readMarker(key),
    };
    f.transport.create = (key, value) => (key.requestId === id ? second.transport.create : create)(key, value);
    f.transport.read = key => (key.requestId === id ? second.transport.read : read)(key);
    f.readCurrentPending.mockImplementationOnce(async () => {
        if (mode === 'excluded') second.pending.status = 'excluded';
        const rows = mode === 'missing' ? [f.pending] : [f.pending, second.pending];
        return structuredClone({ scope: f.window, coverage: 'complete', rows });
    });
    const proposal = expect.objectContaining({ kind: 'propose-first-write' });
    expect(await f.run()).toEqual(mode === 'complete' ? [proposal, proposal] : ['hold', 'hold']);
    expect(f.readCurrentPending).toHaveBeenCalledExactlyOnceWith(f.window, ['request-one', id]);
    expect([f.markers.length, f.claims.length, second.markers.length, second.claims.length]).toEqual([1, 1, 1, 1]);
});
