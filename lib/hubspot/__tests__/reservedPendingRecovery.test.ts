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
    const retained = { source: 'independent-server', status: 'reserved', requestId, target: { ...target },
        field: 'synthetic_join', reference: '1234567890abcdef1234567890abcdef', reservedAtMs: 1100, expiresAtMs: 2000 };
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
    values.splice(1, 0, { name: retained.field, value: retained.reference });
    const admission = { source: 'independent-server', coverage: 'complete', status: 'accepted',
        target, byRequest: [pair], byConversion: [pair], originalSelection, optIn: false };
    const page = { target, after: 'next', body: { results: [{ conversionId, submittedAt: 1500, pageUrl: '', values }] } };
    return JSON.stringify({ record, match, admission, page, retained });
}

function restart(serialized: string) {
    const { record, match, admission, page, retained } = JSON.parse(serialized);
    const target = { environment: 'dev-test', account: 'sample', form: 'intro', revision: 'form-v1' } as const;
    const window: Parameters<typeof recoverPendingAgents>[0] = { target, fromMs: 1000, throughMs: 2000, maxPages: 2, version: 'snapshot-one' };
    const row = { requestId: String(match.pin.requestId), reservedAtMs: 1100 };
    const first = { scope: structuredClone(window), coverage: 'complete', after: null, next: 'more', rows: [row] };
    const last = { scope: structuredClone(window), coverage: 'complete', after: 'more', next: null, rows: [] as typeof row[] };
    const pending = { scope: structuredClone(window), coverage: 'complete', status: 'pending', ...row, records: [record] };
    const readPending = vi.fn(async () => pending);
    const readPage = vi.fn(async (_scope: typeof window, after: string | null) => after === null ? first : last);
    const lookup = vi.fn<SubmissionRecovery['lookup']>(async () => ({ coverage: 'complete', matches: [match] }));
    const original = { target, after: null, body: { results: [], paging: { next: { after: 'next' } } } };
    const native = { isolated: true as const, boundTarget: target,
        readPage: vi.fn(async (after: string | null) => after === null ? original : page),
        readAdmission: vi.fn(async () => admission) };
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
    const option: NonNullable<Parameters<typeof recoverPendingAgents>[8]> = {
        mode: 'synthetic', field: 'synthetic_join', version: 'snapshot-one', retained,
        coverage: { target: { ...target }, coverage: 'complete', fromMs: 1100, throughMs: 2000 },
    };
    const run = (enabled = true) => recoverPendingAgents(window, store, { lookup }, resolve,
        index, transport, 1000, native, enabled ? option : undefined);
    return { run, option, native, page, admission, match, markers, claims, readCurrentPending, transport, pending };
}

it('recovers the serialized reservation through guarded native pages and one claim without a browser', async () => {
    const f = restart(await seed());
    const original = structuredClone(f.page);
    expect(await f.run(false)).toEqual(['hold']);
    expect(f.markers).toHaveLength(0);
    f.native.readPage.mockClear();
    f.native.readAdmission.mockClear();
    const results = await Promise.all([f.run(), f.run()]);
    const proposals = results.flat().filter(result => result !== 'hold');
    expect(proposals).toHaveLength(1);
    const proposal = proposals[0];
    if (!proposal || proposal.kind !== 'propose-first-write') throw new Error('Expected one selected proposal');
    expect(proposal.initialDeal).toMatchObject({ ownerId: '42001', state: 'CO', stage: 'New Lead' });
    expect(JSON.parse(proposal.retained).referral).toMatchObject({
        title: 'Alex Example - Boulder, CO', agent: { id: 'agent-one' }, area: { id: 'city-one' },
    });
    expect(proposal.originalSelection).toBe(f.match.pin.originalSelection);
    expect(proposal.customerBinding).toBe(f.match.pin.customerBinding);
    expect(f.readCurrentPending).toHaveBeenCalledOnce();
    expect(f.native.readPage).toHaveBeenCalledTimes(4);
    expect(f.native.readAdmission).toHaveBeenCalledWith({ requestId: 'request-one', conversionId: 'conversion-one' });
    expect(await f.run()).toEqual(['hold']);
    expect(f.page).toStrictEqual(original);
    expect([f.markers.length, f.claims.length]).toEqual([1, 1]);
});

it.each(['missing-marker', 'duplicate', 'altered', 'extra', 'business', 'missing-proof', 'partial', 'time',
    'target', 'request', 'admission', 'customer', 'pin', 'version'])('holds %s without falling back', async fault => {
    const f = restart(await seed());
    const values = f.page.body.results[0].values;
    if (fault === 'missing-marker' || fault === 'missing-proof' || fault === 'request') values.splice(1, 1);
    if (fault === 'duplicate') values.push({ ...values[1] });
    if (fault === 'altered') values[1].value = 'b'.repeat(32);
    if (fault === 'extra') values.push({ name: 'attempt_id', value: 'other' });
    if (fault === 'business') values[0].value = 'Other';
    if (fault === 'missing-proof') Reflect.deleteProperty(f.option, 'retained');
    if (fault === 'partial') Object.assign(f.option.coverage, { coverage: 'partial' });
    if (fault === 'time') f.option.retained.reservedAtMs++;
    if (fault === 'target') f.option.retained.target.revision = 'other';
    if (fault === 'request') f.option.retained.requestId = 'another';
    if (fault === 'admission') f.admission.byConversion[0].requestId = 'another';
    if (fault === 'customer') f.match.customer.contactId = 'other';
    if (fault === 'pin') f.match.pin.submissionKey = 'another';
    if (fault === 'version') Object.assign(f.option, { version: 'other' });
    const result = await f.run();
    expect(result).toEqual(fault === 'missing-proof' || fault === 'version' ? 'hold' : ['hold']);
    expect([f.markers.length, f.claims.length]).toEqual([0, 0]);
});

it.each(['native', 'admission', 'marker', 'final'])('holds evidence drift at %s and preserves custody', async stage => {
    const f = restart(await seed());
    const change = () => { f.option.coverage.throughMs--; };
    if (stage === 'native') {
        const read = f.native.readPage.getMockImplementation()!;
        f.native.readPage.mockImplementationOnce(async after => { change(); return read(after); });
    } else if (stage === 'admission') {
        f.native.readAdmission.mockImplementationOnce(async () => { change(); return f.admission; });
    } else if (stage === 'marker') {
        const insert = f.transport.custody.createOnce;
        f.transport.custody.createOnce = async (...args) => {
            const reply = await insert(...args);
            change();
            return reply;
        };
    } else {
        const read = f.readCurrentPending.getMockImplementation()!;
        f.readCurrentPending.mockImplementationOnce(async (...args) => { change(); return read(...args); });
    }
    expect(await f.run()).toEqual(['hold']);
    const spent = stage === 'marker' || stage === 'final';
    const counts = [spent ? 1 : 0, stage === 'final' ? 1 : 0];
    expect([f.markers.length, f.claims.length]).toEqual(counts);
    if (spent) {
        f.option.coverage.throughMs = 2000;
        expect(await f.run()).toEqual(['hold']);
        expect([f.markers.length, f.claims.length]).toEqual(counts);
    }
});
