import { expect, it, vi } from 'vitest';
import { isDeepStrictEqual } from 'node:util';
import { consumeInterruptedSubmission, reconcileInterruptedSubmission } from '../interruptedSubmission';
import { createReservedSubmissionReader } from '../reservedSubmissionAdapter';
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

async function seed() {
    const requestId = 'request-one';
    const conversionId = 'conversion-one';
    const attempt = 'aaaaaaaa-0000-4000-8000-000000000001';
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

function restart(serialized: string, markers: string[] = []) {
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
    const claims: string[] = [];
    const transport: DurableClaimTransport = {
        custody: {
            async createOnce(key, value) {
                if (key !== row.requestId || markers.length) return null;
                markers.push(value);
                throw new Error('lost custody acknowledgment');
            },
            async readMarker() { return { coverage: 'complete', records: markers.slice() }; },
        },
        async inspect() { return { ...index, purpose: 'dedicated-request-claims', unique: true, immutable: true, writable: true }; },
        // Initial insertion is unavailable after the lost marker acknowledgment.
        async create() { return null; },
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
    const scan = () => recoverPendingAgents(window, store, { lookup }, resolve, index, transport, 1000, native, option);
    const reader = createReservedSubmissionReader({
        target, requestId: row.requestId, fromMs: row.reservedAtMs, throughMs: window.throughMs,
        maxPages: window.maxPages, field: option.field,
    }, retained, { ...native, coverage: option.coverage });
    const { pin, customer, current } = match;
    return { scan, reader, native, index, transport, markers, claims, page,
        original: { index, native: pin, customer, current } };
}

// Independently authored initial Deal snapshot. Coverage is not the transaction endpoint.
function readback() {
    const requestId = 'request-one';
    const deal = ['deal', 'deal-one'];
    const links = [
        { to: ['contact', 'customer'], role: 'customer', reverse: 'customer-referral' },
        { to: ['contact', 'agent-one'], role: 'assigned-agent', reverse: 'assigned-referral' },
        { to: ['area', 'city-one'], role: 'transaction-area', reverse: 'transaction-referral' },
    ].flatMap(({ to, role, reverse }) => [
        { requestId, from: deal, role, to }, { requestId, from: to, role: reverse, to: deal },
    ]);
    return {
        source: 'independent-readback', requestId, assignmentRevision: 'assignment-one',
        target: { environment: 'dev-test', account: 'sample', form: 'intro', revision: 'form-v1' },
        coverage: { customers: 'complete', deals: 'complete', forward: 'complete', reverse: 'complete' },
        customers: [{ stableKey: 'person', contactId: 'customer' }],
        deals: [{ requestId, dealId: 'deal-one', service: 'agent', owner: '42001', title: 'Alex Example - Boulder, CO',
            pipeline: 'Customer transactions', stage: 'New Lead', agentStatus: 'Pending', state: 'CO' }],
        links,
    };
}

async function interrupted() {
    const serialized = await seed();
    const first = restart(serialized);
    const page = structuredClone(first.page);
    expect(await first.scan()).toEqual(['hold']);
    expect(first.native.readPage.mock.calls).toEqual([[null], ['next']]);
    expect(first.markers).toHaveLength(1);
    expect(first.claims).toEqual([]);

    const f = restart(serialized, JSON.parse(JSON.stringify(first.markers)));
    const markerInsert = vi.spyOn(f.transport.custody, 'createOnce');
    const claimInsert = vi.spyOn(f.transport, 'create');
    expect(await f.scan()).toEqual(['hold']);
    expect(claimInsert).not.toHaveBeenCalled();
    const requestId = 'request-one';
    const key = { requestId, index: f.index };
    const custody = await f.transport.custody.readMarker(requestId);
    const evidence = first.markers[0]!;
    expect(custody.records).toEqual([evidence]);
    const occupied = JSON.parse(evidence);
    expect(occupied.native).toStrictEqual(f.original.native);
    const claim = await f.transport.read(key);
    expect(claim.records).toEqual([]);
    type Args = Parameters<typeof reconcileInterruptedSubmission>;
    const base = { source: 'independent-server', coverage: 'complete', requestId, evidence } as const;
    const absent: Args[1] = { custody, claim, outcome: {
        ...base, status: 'settled-no-effect', claim: 'absent', deals: [],
    } };
    // Synthetic provider. Compare and consume in the same synchronous section
    // as recording the exact interrupted payload. No other test path inserts it.
    type Consume = NonNullable<Parameters<typeof consumeInterruptedSubmission>[1]>;
    let issued: Parameters<Consume>[0] | undefined;
    let revision = 'assignment-one';
    const take = vi.fn<Args[3]>(async request => {
        if (issued || request.requestId !== requestId || request.evidence !== evidence ||
            request.claim !== 'absent' || f.claims.length) return null;
        issued = structuredClone(request);
        return { ...request, status: 'exclusive' };
    });
    const consume = vi.fn<Consume>(async request => {
        if (!issued || !isDeepStrictEqual(request, issued) || f.claims.length ||
            revision !== JSON.parse(occupied.claim.originalSelection).assignmentRevision ||
            f.markers.length !== 1 || f.markers[0] !== issued.evidence) return null;
        f.claims.push(issued.evidence);
        return { ...request, status: 'consumed' };
    });
    const recover = (authority = take) => reconcileInterruptedSubmission(f.original, absent, f.reader, authority);
    return { f, page, markerInsert, claimInsert, requestId, key, custody, evidence, occupied, base,
        take, consume, recover, revoke: () => { revision = 'assignment-two'; } };
}

it('carries one interrupted pending reservation through exclusive recovery and independent confirmation', async () => {
    const { f, page, markerInsert, claimInsert, requestId, key, custody, evidence, occupied, base,
        take, consume, recover } = await interrupted();
    const results = await Promise.all([recover(), recover()]);
    const proposals = results.filter(value => value !== 'hold');
    expect(proposals).toStrictEqual([{ kind: 'propose-completion', requestId, winner: occupied.claim }]);
    expect(f.claims).toEqual([]);
    const apply = () => consumeInterruptedSubmission(proposals[0], consume);
    expect((await Promise.all([apply(), apply()])).sort()).toEqual(['consumed', 'hold']);
    expect(await apply()).toBe('hold');
    expect(consume).toHaveBeenCalledOnce();
    expect(consume.mock.calls[0]![0]).toStrictEqual(take.mock.calls[0]![0]);
    type Args = Parameters<typeof reconcileInterruptedSubmission>;
    const recorded = await f.transport.read(key);
    const observed = readback();
    const before = structuredClone(observed);
    const committed: Args[1] = { custody, claim: recorded, outcome: {
        ...base, status: 'committed', observed,
        commit: { source: 'independent-commit', status: 'committed', requestId, ...occupied.claim },
        expected: {
            ...f.original.customer, dealId: 'deal-one', ownerByRegion: { BETH: '42001' },
            original: { retainedBinding: f.original.native.retainedBinding, target: f.original.native.target,
                assignmentRevision: 'assignment-one', agentId: 'agent-one', areaId: 'city-one', city: 'Boulder',
                state: 'CO', region: 'BETH', title: 'Alex Example - Boulder, CO' },
        },
    } };
    take.mockClear();
    const confirm = () => reconcileInterruptedSubmission(f.original, committed, f.reader, take);
    expect(await confirm()).toBe('verified');
    expect(await confirm()).toBe('verified');
    expect(take).not.toHaveBeenCalled();
    expect(await f.scan()).toEqual(['hold']);
    expect(markerInsert).not.toHaveBeenCalled();
    expect(claimInsert).not.toHaveBeenCalled();
    expect(f.claims).toEqual([evidence]);
    expect(f.markers).toEqual([evidence]);
    expect(observed).toStrictEqual(before);
    expect(f.page).toStrictEqual(page);
});

it.each(['copy', 'key', 'payload', 'forged', 'missing', 'revoked', 'local-drift', 'lost'])(
    'prevents an unbound or repeated operation after %s', async fault => {
        const { f, recover, consume, revoke, evidence, claimInsert } = await interrupted();
        const fake = vi.fn<Parameters<typeof reconcileInterruptedSubmission>[3]>(async request =>
            ({ ...request, status: 'exclusive' }));
        const proposal = await recover(fault === 'forged' ? fake : undefined);
        if (typeof proposal === 'string') throw new Error('Missing proposal');
        const candidate = fault === 'copy' ? structuredClone(proposal) :
            fault === 'key' ? { ...proposal, requestId: 'other' } :
            fault === 'payload' ? { ...proposal, winner: { ...proposal.winner, retained: 'other' } } : proposal;
        if (fault === 'revoked') revoke();
        if (fault === 'local-drift') f.original.current.assignment.revision = 'assignment-two';
        if (fault === 'lost') {
            const operation = consume.getMockImplementation()!;
            consume.mockImplementationOnce(async request => {
                await operation(request);
                throw new Error('lost recovery acknowledgment');
            });
        }
        expect(await consumeInterruptedSubmission(candidate, fault === 'missing' ? null : consume)).toBe('hold');
        expect(await consumeInterruptedSubmission(candidate, consume)).toBe('hold');
        expect(consume).toHaveBeenCalledTimes(['forged', 'revoked', 'lost'].includes(fault) ? 1 : 0);
        expect(f.claims).toEqual(fault === 'lost' ? [evidence] : []);
        expect(f.markers).toEqual([evidence]);
        expect(claimInsert).not.toHaveBeenCalled();
    });
