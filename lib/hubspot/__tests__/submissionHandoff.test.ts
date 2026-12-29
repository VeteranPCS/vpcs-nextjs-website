import { expect, it, vi } from 'vitest';
import { createHubSpotSubmissionReader } from '../hubspotSubmissionReader';
import type { DurableClaimTransport } from '../durableClaim';
import { recoverAgentSubmission, reserveAgentSubmission, type SubmissionRecovery } from '../submissionHandoff';

vi.mock('server-only', () => ({}));

const attempt = 'aaaaaaaa-0000-4000-8000-000000000001';
const other = 'bbbbbbbb-0000-4000-8000-000000000002';

function fixture() {
    const requestId = 'request-one';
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
    const fields = { firstname: 'Alex', lastname: 'Example', email: 'alex@example.test',
        vpcs_destination_state: 'co', vpcs_customer_intake_bucket: 'chose_an_agent' };
    const callback = Object.entries({ ...fields, submission_attempt_id: attempt });
    const reservations = new Map<string, string>();
    const attempts = new Set<string>();
    const createOnce = vi.fn(async (key: string, ref: string, record: string) => {
        if (reservations.has(key) || attempts.has(ref)) return null;
        reservations.set(key, record);
        attempts.add(ref);
        return record;
    });
    const readMarker = async (key: string) => ({
        coverage: 'complete' as const, records: reservations.has(key) ? [reservations.get(key)!] : [],
    });
    const store = { createOnce, readMarker };
    const reserve = (pairs: [string, unknown][] = callback, ref = attempt) =>
        reserveAgentSubmission(store, pairs, ref, directory, '/sample', choice, reviewed, form, current);

    const person = { requestId, customerKey: 'person', contactId: 'customer' };
    const customer = { ...person, currentIdentityRevision: 'r1', identityEvidence: {
        ...person, target, source: 'independent-server', coverage: 'complete', resolution: 'verified-existing',
        revision: 'r1', unresolved: 0, conflicts: 0, distinctIdentities: 1,
    } };
    const conversionId = 'conversion-one';
    const pin = { requestId, target, submissionKey: conversionId, originalSelection,
        retainedBinding: JSON.stringify({ identity: target, requestId, optIn: false, regionalOwner,
            fields: { ...fields, mobilephone: '' } }), customerBinding: JSON.stringify(customer.identityEvidence) };
    const match = { attempt, reviewed, pin, current, customer };
    const lookup = vi.fn<SubmissionRecovery['lookup']>(async () => ({ coverage: 'complete', matches: [match] }));
    const pair = { requestId, conversionId };
    const values = Object.entries(fields).map(([name, value]) => ({ name, value }));
    const readPage = vi.fn(async () => ({ target, after: null, body: { results: [
        { conversionId, submittedAt: 1500, pageUrl: '', values },
    ] } }));
    const reader = createHubSpotSubmissionReader({ target, requestId, fromMs: 1000, throughMs: 2000, maxPages: 1 }, {
        isolated: true, boundTarget: target, readPage,
        readAdmission: async () => ({ source: 'independent-server', coverage: 'complete', status: 'accepted',
            target, byRequest: [pair], byConversion: [pair], originalSelection, optIn: false }),
    });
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
    // Deliberately supply no browser data or reservation write method during recovery.
    const recover = () => recoverAgentSubmission({ readMarker }, requestId, { lookup }, resolve, index, transport, 1000, reader);
    return { store, form, choice, directory, binding, reserve, recover, reservations, createOnce, callback, lookup, match, readPage, values, markers, claims, transport };
}

it('reserves before native acquisition and recovers after the browser disappears without regranting', async () => {
    const f = fixture();
    expect(await f.recover()).toBe('hold');
    expect(f.lookup).not.toHaveBeenCalled();
    expect(await f.reserve()).toBe('reserved');
    expect(f.readPage).not.toHaveBeenCalled();
    expect(f.markers).toHaveLength(0);
    f.callback.length = 0;
    const results = await Promise.all([f.recover(), f.recover()]);
    expect(f.readPage).toHaveBeenCalled();
    expect(results.filter(value => value !== 'hold')).toEqual([expect.objectContaining({ kind: 'propose-first-write' })]);
    expect(await f.recover()).toBe('hold');
    expect([f.createOnce.mock.calls.length, f.markers.length, f.claims.length]).toEqual([1, 1, 1]);
});

it('reserves once across conflicting answers and attempts, independently of analytics', async () => {
    const f = fixture();
    const measured = [...f.callback, ...Object.entries({ attempt_id: other, measurement_version: 2,
        form_instance_id: crypto.randomUUID(), view_id: crypto.randomUUID() })];
    const changed = Object.entries({ ...Object.fromEntries(f.callback), firstname: 'Other', submission_attempt_id: other });
    expect(await Promise.all([f.reserve(measured), f.reserve(changed, other)])).toEqual(['reserved', 'hold']);
    expect(await f.reserve()).toBe('hold');
    expect(f.reservations.size).toBe(1);
    const record = f.reservations.get('request-one')!;
    expect(record).not.toContain(other);
    expect(record).not.toContain('measurement_version');
    expect(await f.recover()).toMatchObject({ kind: 'propose-first-write' });
});

it('never substitutes analytics for a retained reference or strips admission fields', async () => {
    const f = fixture();
    expect(await f.reserve([...f.callback, ['attempt_id', other]], other)).toBe('hold');
    expect(await f.reserve([...f.callback, ['captchaToken', 'extra']])).toBe('hold');
    expect(await f.reserve([...f.callback, ['submission_attempt_id', attempt]])).toBe('hold');
    expect(f.createOnce).not.toHaveBeenCalled();
});

it('holds on missing, conflicting or ambiguous evidence and never resubmits', async () => {
    const f = fixture();
    expect(await f.reserve()).toBe('reserved');
    for (const matches of [[], [f.match, f.match], [{ ...f.match, attempt: other }],
        [{ ...f.match, pin: { ...f.match.pin, retainedBinding: '{}' } }]]) {
        f.lookup.mockResolvedValueOnce({ coverage: 'complete', matches });
        expect(await f.recover()).toBe('hold');
    }
    f.values[0]!.value = 'Changed';
    expect(await f.recover()).toBe('hold');
    expect(f.readPage).toHaveBeenCalledTimes(1);
    expect(f.markers).toHaveLength(0);
    expect(f.createOnce).toHaveBeenCalledTimes(1);
});

it('a lost reservation acknowledgment never authorizes a replay', async () => {
    const f = fixture();
    const create = f.createOnce.getMockImplementation()!;
    f.createOnce.mockImplementationOnce(async (...args) => { await create(...args); throw new Error('lost'); });
    expect(await f.reserve()).toBe('hold');
    expect(await f.reserve()).toBe('hold');
    f.lookup.mockResolvedValueOnce({ coverage: 'complete', matches: [] });
    expect(await f.recover()).toBe('hold');
    expect(f.claims).toHaveLength(0);
});

for (const stage of ['native', 'before-marker', 'marker', 'ack', 'readback'] as const) {
    it.each(['attempt', 'reviewed', 'current', 'duplicate', 'coverage', 'resolver-contact', 'resolver-area'])(
        'holds changed %s during ' + stage + ' and preserves spent custody', async field => {
            const f = fixture();
            expect(await f.reserve()).toBe('reserved');
            const evidence = { coverage: 'complete' as const, matches: [structuredClone(f.match)] };
            f.lookup.mockResolvedValueOnce(evidence);
            const match = evidence.matches[0]!;
            const mutate = vi.fn(() => {
                if (field === 'resolver-contact') f.binding.contact = 'other';
                if (field === 'resolver-area') f.binding.areaId = 'other';
                if (field === 'attempt') match.attempt = other;
                if (field === 'reviewed') match.reviewed = '{}';
                if (field === 'current') Object.assign(match, { current: { ...match.current,
                    assignment: { ...match.current.assignment, agentId: 'other' } } });
                if (field === 'duplicate') evidence.matches.push(structuredClone(match));
                if (field === 'coverage') Object.assign(evidence, { coverage: 'partial' });
            });
            const { custody } = f.transport;
            if (stage === 'native') {
                const page = f.readPage.getMockImplementation()!;
                f.readPage.mockImplementationOnce(async () => { mutate(); return page(); });
            } else if (stage === 'before-marker') {
                const read = custody.readMarker;
                custody.readMarker = async key => { mutate(); return read(key); };
            } else if (stage === 'marker') {
                const create = custody.createOnce;
                custody.createOnce = async (...args) => { const reply = await create(...args); mutate(); return reply; };
            } else if (stage === 'ack') {
                const create = f.transport.create;
                f.transport.create = async (...args) => { const reply = await create(...args); mutate(); return reply; };
                const read = f.transport.read;
                // Restoring the response on reconciliation must never undo observed drift.
                f.transport.read = async key => {
                    Object.assign(f.binding, { contact: 'agent-one', areaId: 'coverage-one' });
                    Object.assign(evidence, { coverage: 'complete', matches: [structuredClone(f.match)] });
                    return read(key);
                };
            } else {
                const read = f.transport.read;
                f.transport.read = async key => { const reply = await read(key); mutate(); return reply; };
            }
            const result = await f.recover();
            expect(mutate).toHaveBeenCalledOnce();
            if (stage === 'ack') expect(evidence).toStrictEqual({ coverage: 'complete', matches: [f.match] });
            expect(result).toBe('hold');
            const spent = stage !== 'native' && stage !== 'before-marker';
            expect(f.markers).toHaveLength(spent ? 1 : 0);
            const count = stage === 'ack' || stage === 'readback' ? 1 : 0;
            expect(f.claims).toHaveLength(count);
            if (spent) {
                expect(await f.recover()).toBe('hold');
                expect(f.markers).toHaveLength(1);
                expect(f.claims).toHaveLength(count);
            }
        });
}

it.each(['agent', 'owner', 'consent', 'callback', 'attempt', 'choice', 'directory'])(
    'holds %s drift at reservation acknowledgment even when restored during readback', async field => {
        const f = fixture();
        const { current } = f.match;
        const changes: Record<string, [object, string, unknown]> = {
            agent: [current.assignment, 'agentId', 'other'],
            owner: [current.ownerEvidence.matches[0], 'ownerId', '42002'],
            consent: [f.form, 'optIn', true],
            callback: [f.callback[0]!, '1', 'Other'],
            attempt: [f.callback.find(([key]) => key === 'submission_attempt_id')!, '1', other],
            choice: [f.choice, 'alias', 'other'],
            directory: [f.directory.snapshot, 'targetVersion', 'other'],
        };
        const [target, key, changed] = changes[field]!;
        const original = Reflect.get(target, key);
        const create = f.createOnce.getMockImplementation()!;
        f.createOnce.mockImplementationOnce(async (...args) => {
            const reply = await create(...args);
            Reflect.set(target, key, changed);
            return reply;
        });
        const read = f.store.readMarker;
        const restore = vi.spyOn(f.store, 'readMarker').mockImplementationOnce(async id => {
            Reflect.set(target, key, original);
            return read(id);
        });
        const result = await f.reserve();
        expect(restore).toHaveBeenCalledOnce();
        expect(result).toBe('hold');
        expect(await f.reserve()).toBe('hold');
        expect(f.reservations.size).toBe(1);
    });
