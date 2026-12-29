import { expect, it, vi } from 'vitest';
import { createAgentChoice } from '../agentChoice';
import {
    attestConfirmedAgentCard, bindConfirmedAgentReview, bindConfirmedSelection, confirmReviewedAgentIntake,
    prefillConfirmedSelection,
} from '../bindConfirmedSelection';
import { splitCustomerCallback } from '../customerCallback';
import { confirmManualIntake } from '../confirmSelectedAgent';
import { withdrawnAgentContext } from '../selectedAgentForm';
import { planManualIntake } from '../manualIntake';
import { claimNativeAgent, claimNativeAgentReview, type DurableClaimTransport } from '../durableClaim';
import { createHubSpotSubmissionReader } from '../hubspotSubmissionReader';
import { readNativeSubmission, readNativeAgentReview, type NativeAgentReview } from '../nativeSubmission';

vi.mock('server-only', () => ({}));

function fixture(overrides: { submittedAt?: number; receivedAt?: string; contactId?: string } = {}) {
    const target = { environment: 'dev-test', account: 'isolated', form: 'agent', revision: 'r1' } as const;
    const requestId = 'exercise-one';
    const conversionId = 'conversion-one';
    const receivedAt = overrides.receivedAt ?? '2026-03-06T15:00:00Z';
    const submittedAt = overrides.submittedAt ?? Date.parse(receivedAt);
    const trusted = { target: { ...target }, requestId, fromMs: submittedAt - 1000, throughMs: submittedAt + 1000, maxPages: 2 };
    const region = { account: 'isolated', environment: 'dev-test', purpose: 'colorado-stand-in',
        region: 'BETH', requestId, state: 'CO' } as const;
    const regionalOwner = { ...region, ownerId: '41001' };
    const scope = { requestId, state: 'CO' };
    const transaction = { areaId: 'city', city: 'Boulder' };
    const binding = { contact: 'agent', areaId: 'coverage' };
    const selection = { ...scope, verified: true, identity: target, directoryVersion: 'v1',
        assignmentRevision: 'a1', transaction, binding, regionalOwner } as const;
    const originalSelection = JSON.stringify(selection);
    const current = { ...scope, verified: true, service: 'agent', coverageAreaId: 'coverage', directoryVersion: 'v1',
        assignment: { ...scope, agentId: 'agent', revision: 'a1', status: 'eligible' },
        area: { ...scope, verified: true, ...transaction },
        ownerEvidence: { ...region, source: 'independent-server', coverage: 'complete',
            matches: [{ ownerId: '41001', active: true, assignable: true }] } } as const;
    const form = { ...scope, verified: true, service: 'agent', bucket: 'chose_an_agent', observed: target, optIn: false } as const;
    const person = { requestId, customerKey: 'person', contactId: overrides.contactId ?? 'customer' };
    const customer = { ...person, currentIdentityRevision: 'i1', identityEvidence: {
        ...person, target, source: 'independent-server', coverage: 'complete', resolution: 'verified-new-native',
        distinctIdentities: 1, conflicts: 0, unresolved: 0, revision: 'i1',
    } };
    const fields = { firstname: 'Sam', lastname: 'Example', email: 'sam@example.test', mobilephone: '',
        vpcs_destination_state: 'co', vpcs_customer_intake_bucket: 'chose_an_agent' } as const;
    const entries = Object.entries(fields);
    const lookup = { requestId, target, submissionKey: conversionId };
    const pin = { ...lookup, originalSelection, customerBinding: JSON.stringify(customer.identityEvidence),
        retainedBinding: JSON.stringify({ identity: target, requestId, regionalOwner, fields, optIn: false }) };
    const evidence = { source: 'independent-server', target: { ...target }, status: 'accepted', coverage: 'complete',
        byRequest: [{ requestId, conversionId }], byConversion: [{ requestId, conversionId }],
        originalSelection, optIn: false };
    const row = { conversionId, submittedAt, pageUrl: 'https://example.invalid/?agent=other',
        values: [{ name: 'firstname', value: ' Sam ' }, { name: 'lastname', value: 'Example' },
            { name: 'email', value: 'Sam@example.test' }, { name: 'vpcs_destination_state', value: 'co' },
            { name: 'vpcs_customer_intake_bucket', value: 'chose_an_agent' }] };
    const first = { target: { ...target }, after: null,
        body: { results: [row], paging: { next: { after: 'cursor-2', link: 'https://example.invalid/never-follow' } } } };
    const last = { target: { ...target }, after: 'cursor-2', body: { results: [{ ...structuredClone(row), conversionId: 'other' }] } };
    const readPage = vi.fn(async (after: string | null): Promise<unknown> => after === null ? first : last);
    const readAdmission = vi.fn(async () => evidence);
    const source = { boundTarget: { ...target }, isolated: true as const, readAdmission, readPage };
    const reader = createHubSpotSubmissionReader(trusted, source);
    const read = () => readNativeSubmission(reader, pin, customer, entries, selection, form, current, { outcome: 'new' });

    // Synthetic marker and claim only. No provider or Deal writer.
    const index = { environment: 'dev-test', account: 'isolated', objectType: 'claim',
        requestProperty: 'key', evidenceProperty: 'evidence', revision: 'v1' };
    const markers: string[] = [];
    const claims: string[] = [];
    const transport: DurableClaimTransport = {
        custody: {
            async createOnce(_, value) { if (markers.length) return null; markers.push(value); return value; },
            async readMarker() { return { coverage: 'complete', records: markers.slice() }; },
        },
        async inspect() { return { ...index, purpose: 'dedicated-request-claims', unique: true, immutable: true, writable: true }; },
        async create(_, value) { if (claims.length) return null; claims.push(value); return value; },
        async read(query) { return { ...query, coverage: 'complete', records: claims.slice() }; },
    };
    const latest = { ...current, assignment: { ...current.assignment, status: 'ineligible' } } as const;
    const receipt = { verified: true, receivedAt, requestId } as const;
    const calendar = { verified: true as const, from: '2026-03-06', through: '2026-03-17', holidays: ['2026-03-09'] };
    const dueAt = receivedAt.startsWith('2026-03-12') ? '2026-03-13T21:00:00.000Z' : '2026-03-10T21:00:00.000Z';
    const retained = { source: 'independent-server', status: 'accepted', matches: 1,
        binding: { identity: target, requestId, regionalOwner, fields, optIn: false },
        customerBinding: pin.customerBinding, originalSelection, receivedAt, calendar: structuredClone(calendar),
        region: 'BETH', dueAt } as const;
    const accepted = { ...retained, originalStatus: 'eligible', currentStatus: 'ineligible' } as const;
    function routes(attempt: string | null, outside = false) {
        const measurement = attempt ? Object.entries({
            measurement_version: 2, form_instance_id: 'aaaaaaaa-aaaa-4000-8000-000000000001',
            view_id: 'aaaaaaaa-aaaa-4000-8000-000000000002', attempt_id: attempt,
        }) : [];
        const callback = splitCustomerCallback([...entries, ...measurement]);
        expect(callback.business).toEqual(entries);
        expect(callback.measurement?.attempt_id ?? null).toBe(attempt);
        const input = [callback.business, selection, form, latest, { outcome: 'new' }] as const;
        const proof = { source: 'independent-server', matches: 1, agentStatus: 'active',
            coverage: 'outside-coverage', asOf: receivedAt, selection: structuredClone(selection) } as const;
        const intent: NativeAgentReview = outside
            ? { kind: 'outside-coverage', input: [...input, receipt, calendar, proof],
                accepted: { ...retained, originalCoverage: 'outside-coverage' } }
            : { kind: 'withdrawal', input: [...input, receipt, calendar], accepted };
        return {
            intent,
            review: () => readNativeAgentReview(reader, pin, customer, intent),
            fallback: () => claimNativeAgentReview(index, transport, 1000, reader, pin, customer, intent),
            assigned: () => claimNativeAgent(index, transport, 1000, reader, pin, customer, ...input),
            restored: () => claimNativeAgent(index, transport, 1000, reader, pin, customer, entries,
                selection, form, current, { outcome: 'new' }),
        };
    }
    return { read, readPage, reader, routes, latest, transport, receipt, calendar, dueAt, accepted, selection, form,
        entries, requestId, target, transaction, customer, markers, claims, index, pin, current };
}

function cardReview(f: ReturnType<typeof fixture>) {
    const display = { alias: 'sample-agent', areaName: 'North', areaKey: 'north',
        displayName: 'Jordan Example', state: 'CO', requestKey: f.requestId, contextKey: 'sample' };
    const confirmed = createAgentChoice().review(display)!(display)!(display)!;
    const reviewed = JSON.stringify({ choice: confirmed, originalSelection: f.pin.originalSelection });
    const href = '/sample-north';
    const resolve = vi.fn(() => ({ ...f.selection.binding }));
    const matchesTarget = vi.fn((environment: string, account: string, version: string) =>
        environment === 'dev-test' && account === 'isolated' && version === 'v1');
    Object.defineProperty(resolve, 'matchesTarget', { value: matchesTarget });
    const snapshot = { targetVersion: 'v1', confirmAgentCard: vi.fn(() =>
        ({ ...confirmed, displayName: display.displayName, imageUrl: '/sample.webp' })) };
    const directory = { snapshot, resolverForCard: vi.fn(() => resolve) };
    const attest = () => attestConfirmedAgentCard(directory, href, confirmed, reviewed, f.form, f.current);
    const receipt = attest();
    if (!receipt) throw new Error('Missing original card evidence');
    expect(snapshot.confirmAgentCard).toHaveBeenCalledWith(href, confirmed, 'v1');
    expect(directory.resolverForCard).toHaveBeenCalledWith(href);
    expect(resolve).toHaveBeenCalledWith(confirmed, 'v1');
    const review = (intent: NativeAgentReview, choice = confirmed, saved = reviewed, proof: string | null = receipt) =>
        bindConfirmedAgentReview(choice, saved, proof, f.index, f.transport, 1000, f.reader, f.pin, f.customer, intent);
    const assigned = (resolver = resolve) => bindConfirmedSelection(confirmed, reviewed, resolver, f.index, f.transport,
        1000, f.reader, f.pin, f.customer, f.entries, f.form, f.current, { outcome: 'new' });
    return { snapshot, resolve, attest, confirmed, reviewed, receipt, review, assigned, directory, href, matchesTarget };
}

it('verifies the same private target for prefill, receipt and assigned submission', async () => {
    const f = fixture();
    const c = cardReview(f);
    expect(prefillConfirmedSelection(c.directory, c.href, c.confirmed, c.reviewed, f.form, f.current))
        .toMatchObject({ display: { destination: 'Boulder, CO' } });
    expect(JSON.parse(c.receipt)).toMatchObject({
        target: { environment: 'dev-test', account: 'isolated' }, directoryVersion: 'v1',
    });
    expect(await c.assigned()).toMatchObject({ kind: 'propose-first-write' });
    expect(c.matchesTarget.mock.calls).toEqual(Array(3).fill(['dev-test', 'isolated', 'v1']));
});

it.each(['other account', 'missing', 'nonboolean', 'getter'])(
    'holds the same local card and version before native reads for %s target proof', async problem => {
        const f = fixture();
        const c = cardReview(f);
        const resolver = vi.fn(() => ({ ...f.selection.binding }));
        const other = vi.fn((environment: string, account: string, version: string) =>
            environment === 'dev-test' && account === 'another-sandbox' && version === 'v1');
        const getter = vi.fn(() => () => true);
        if (problem === 'other account') Object.defineProperty(resolver, 'matchesTarget', { value: other });
        if (problem === 'nonboolean') Object.defineProperty(resolver, 'matchesTarget', { value: () => 'true' });
        if (problem === 'getter') Object.defineProperty(resolver, 'matchesTarget', { get: getter });
        const directory = { snapshot: c.snapshot, resolverForCard: () => resolver };
        const args = [directory, c.href, c.confirmed, c.reviewed, f.form, f.current] as const;
        expect(prefillConfirmedSelection(...args)).toBeNull();
        const receipt = attestConfirmedAgentCard(...args);
        expect(receipt).toBeNull();
        expect(await c.assigned(resolver)).toBe('hold');
        expect(await c.review(f.routes(null).intent, c.confirmed, c.reviewed, receipt)).toBe('hold');
        if (problem === 'other account') expect(other.mock.calls).toEqual(Array(3).fill(['dev-test', 'isolated', 'v1']));
        expect(getter).not.toHaveBeenCalled();
        expect(resolver).not.toHaveBeenCalled();
        expect(f.readPage).not.toHaveBeenCalled();
        expect([f.markers.length, f.claims.length]).toEqual([0, 0]);
    });

it('requires original eligible coverage and separate proof of current ineligibility', async () => {
    const f = fixture();
    const c = cardReview(f);
    const { intent } = f.routes(null);
    c.snapshot.targetVersion = 'v2';
    expect(c.attest()).toBeNull();
    c.snapshot.targetVersion = 'v1';
    c.resolve.mockReturnValueOnce({ contact: 'agent', areaId: 'wrong' });
    expect(c.attest()).toBeNull();
    c.resolve.mockImplementation(() => { throw new Error('No current grant'); });
    expect(c.attest()).toBeNull();
    expect(await c.assigned()).toBe('hold');
    for (const status of ['unknown', 'eligible', null]) {
        const changed = structuredClone(intent);
        Object.assign(changed.input[3]!.assignment, { status });
        expect(await c.review(changed)).toBe('hold');
    }
    for (const outside of [false, true]) {
        const changed = f.routes(null, outside).intent;
        if (changed.kind === 'withdrawal') Reflect.deleteProperty(changed.accepted, 'originalStatus');
        else Reflect.deleteProperty(changed.input[7], 'coverage');
        expect(await c.review(changed)).toBe('hold');
    }
    expect(f.readPage).not.toHaveBeenCalled();
    expect([f.markers.length, f.claims.length]).toEqual([0, 0]);
});

it('holds mismatched public or private card evidence before native lookup', async () => {
    const f = fixture();
    const c = cardReview(f);
    const { intent } = f.routes(null);
    for (const answer of [{ ...c.confirmed, alias: 'other' }, { ...c.confirmed, area: 'South' }]) {
        expect(await c.review(intent, answer)).toBe('hold');
        const swapped = JSON.stringify({ choice: answer, originalSelection: f.pin.originalSelection });
        expect(await c.review(intent, answer, swapped)).toBe('hold');
    }
    const original = JSON.parse(c.receipt);
    for (const proof of [null, c.reviewed, JSON.stringify({ ...original, directoryVersion: 'v2' }),
        JSON.stringify({ ...original, target: undefined }),
        JSON.stringify({ ...original, target: { ...original.target, account: 'another-sandbox' } }),
        JSON.stringify({ ...original, binding: { ...original.binding, contact: 'other' } })]) {
        expect(await c.review(intent, c.confirmed, c.reviewed, proof)).toBe('hold');
    }
    for (const patch of [{ service: 'lender' }, { directoryVersion: 'v2' }, { area: null }]) {
        const changed = structuredClone(intent);
        Object.assign(changed.input[3]!, patch);
        expect(await c.review(changed)).toBe('hold');
    }
    expect(f.readPage).not.toHaveBeenCalled();
    expect([f.markers.length, f.claims.length]).toEqual([0, 0]);
});

it('cannot take a queue claim after the same request already won the assigned path', async () => {
    const f = fixture();
    const c = cardReview(f);
    expect(await c.assigned()).toMatchObject({ kind: 'propose-first-write' });
    expect(await c.review(f.routes(null).intent)).toBe('hold');
    expect([f.markers.length, f.claims.length]).toEqual([1, 1]);
});

it.each(['withdrawal', 'outside-coverage'])('checks exact offset-equivalent instants for %s', async kind => {
    const f = fixture({ submittedAt: Date.parse('2026-03-12T15:00:00.673Z'),
        receivedAt: '2026-03-12T11:00:00.673-04:00' });
    const route = f.routes(null, kind === 'outside-coverage');
    if (route.intent.kind === 'outside-coverage') {
        Object.assign(route.intent.input[7], { asOf: '2026-03-12T15:00:00.673Z' });
    }
    expect(await route.fallback()).toMatchObject({ kind: 'propose-manual-queue', dueAt: f.dueAt });
    const winner = JSON.parse(f.markers[0]!).claim;
    expect(JSON.parse(winner.originalSelection).requiredSubmittedAt).toBe(Date.parse('2026-03-12T15:00:00.673Z'));
});

it('rejects a reader that does not retain a timestamp for the matching conversion', async () => {
    const f = fixture();
    const original = f.reader.readOriginal;
    vi.spyOn(f.reader, 'readOriginal').mockImplementation(lookup => original(lookup));
    expect(await f.routes(null).fallback()).toBe('hold');
    expect(f.readPage.mock.calls).toEqual([[null], ['cursor-2']]);
    expect([f.markers.length, f.claims.length]).toEqual([0, 0]);
});

it.each(['withdrawal', 'outside-coverage'])('rejects a stale receipt or customer collision before %s custody', async kind => {
    for (const conflict of ['later day', 'one millisecond', 'same contact', 'fraction']) {
        const f = fixture({
            submittedAt: Date.parse('2026-03-12T15:00:00Z') + (conflict === 'later day' ? 4 * 86400000 :
                conflict === 'one millisecond' ? 1 : 0),
            receivedAt: conflict === 'fraction' ? '2026-03-12T15:00:00.0001Z' : '2026-03-12T15:00:00Z',
            contactId: conflict === 'same contact' ? 'agent' : 'customer',
        });
        const initial = await f.read();
        if (conflict === 'same contact') expect(initial).toBe('hold');
        else expect(initial).toMatchObject({ status: 'accepted' });
        const route = f.routes(null, kind === 'outside-coverage');
        expect.soft(await route.fallback(), conflict).toBe('hold');
        expect.soft([f.markers.length, f.claims.length], conflict).toEqual([0, 0]);
    }
});

const attempts = ['aaaaaaaa-aaaa-4000-8000-000000000003', 'aaaaaaaa-aaaa-4000-8000-000000000004', null];

it('accepts the original two-page admission while the selected Agent is eligible, without claiming it', async () => {
    const f = fixture();
    expect(await f.read()).toStrictEqual(expect.objectContaining({ binding: f.accepted.binding, status: 'accepted' }));
    expect(f.readPage.mock.calls).toEqual([[null], ['cursor-2']]);
    expect([f.markers.length, f.claims.length]).toEqual([0, 0]);
});

it('carries the existing owner through verified withdrawal into the manual plan', () => {
    const f = fixture();
    const context = withdrawnAgentContext(f.selection, f.form, f.latest, f.accepted);
    expect.soft(context?.envelope.regionalOwner).toEqual(f.selection.regionalOwner);
    // Also isolate the downstream planner even if the directory bridge stops first.
    const { area, assignment } = f.latest;
    const latest = { area, assignment, requestId: f.requestId, state: 'CO', service: 'agent', verified: true } as const;
    const envelope = { ...f.form, expected: f.target, regionalOwner: f.selection.regionalOwner,
        original: { requestId: f.requestId, state: 'CO', agentId: 'agent', revision: 'a1', area: f.transaction, verified: true } } as const;
    expect(planManualIntake(f.entries, envelope, latest, { outcome: 'new' }, f.receipt, f.calendar)).toMatchObject({
        kind: 'plan', binding: f.accepted.binding, dueAt: f.dueAt, referral: { agent: null, route: 'intake' },
    });
});

it.each(['withdrawal', 'outside-coverage'])('claims one regional queue with no assigned Deal after %s', async kind => {
    const f = fixture();
    const c = cardReview(f);
    c.snapshot.confirmAgentCard.mockImplementation(() => { throw new Error('Card withdrawn'); });
    const outside = kind === 'outside-coverage';
    const first = f.routes(attempts[0]!, outside);
    expect.soft(await first.review()).toBeTypeOf('function');
    expect.soft(f.readPage.mock.calls).toEqual([[null], ['cursor-2']]);
    const results = [];
    for (const attempt of attempts) {
        const route = f.routes(attempt, outside);
        expect(await route.assigned()).toBe('hold');
        results.push(await c.review(route.intent));
    }
    expect(c.snapshot.confirmAgentCard).toHaveBeenCalledTimes(1);
    expect(c.resolve).toHaveBeenCalledTimes(1);
    expect(await c.assigned()).toBe('hold');
    expect(await first.restored()).toBe('hold');
    expect.soft([f.markers.length, f.claims.length]).toEqual([1, 1]);
    expect(results).toEqual([expect.objectContaining({ kind: 'propose-manual-queue', requestId: f.requestId,
        state: 'CO', bucket: 'chose_an_agent', dueAt: f.dueAt,
        owner: { region: 'BETH', role: 'regional-intake', ownerId: '41001' } }), 'hold', 'hold']);
    const winner = JSON.parse(f.markers[0]!).claim;
    const commit = { ...JSON.parse(f.claims[0]!).claim, requestId: f.requestId,
        source: 'independent-commit', status: 'committed' };
    const expected = { ...f.customer, ownerByRegion: { BETH: '41001' }, intent: first.intent };
    const observed = { source: 'independent-readback', requestId: f.requestId, target: f.target,
        coverage: { customers: 'complete', queue: 'complete', assignments: 'complete', deals: 'complete' },
        customers: [{ stableKey: 'person', contactId: 'customer' }], deals: [], assignments: [],
        queue: [{ requestId: f.requestId, contactId: 'customer', service: 'agent', bucket: 'chose_an_agent',
            owner: '41001', state: 'CO', status: 'unassigned', area: f.transaction,
            ...(outside && { review: { reason: 'outside-coverage', requestedAgentId: 'agent', coverageAreaId: 'coverage',
                directoryVersion: 'v1', assignmentRevision: 'a1' } }),
            receivedAt: f.receipt.receivedAt, dueAt: f.dueAt }] };
    expect(confirmManualIntake(winner, commit, expected, observed)).toBe('verified');
    const confirm = (answer = c.confirmed, proof: string | null = c.receipt) =>
        confirmReviewedAgentIntake(answer, c.reviewed, proof, winner, commit, expected, observed);
    expect(confirm()).toBe('verified');
    expect(confirm({ ...c.confirmed, area: 'South' })).toBe('hold');
    expect(confirm(c.confirmed, null)).toBe('hold');
    const attested = JSON.parse(c.receipt);
    expect(confirm(c.confirmed, JSON.stringify({ ...attested, target: undefined }))).toBe('hold');
    attested.target.account = 'another-sandbox';
    expect(confirm(c.confirmed, JSON.stringify(attested))).toBe('hold');
    const saved = JSON.parse(winner.originalSelection);
    for (const requiredSubmittedAt of [undefined, saved.requiredSubmittedAt + 1]) {
        const originalSelection = JSON.stringify({ ...saved, requiredSubmittedAt });
        expect(confirmManualIntake({ ...winner, originalSelection }, { ...commit, originalSelection },
            expected, observed)).toBe('hold');
    }
    const collision = structuredClone(expected);
    collision.contactId = collision.identityEvidence.contactId = 'agent';
    const customerBinding = JSON.stringify(collision.identityEvidence);
    Object.assign(collision.intent.accepted, { customerBinding });
    const changed = structuredClone(observed);
    changed.customers[0]!.contactId = changed.queue[0]!.contactId = 'agent';
    expect(confirmManualIntake({ ...winner, customerBinding }, { ...commit, customerBinding },
        collision, changed)).toBe('hold');
    for (const patch of [{ assignments: ['agent'] }, { deals: ['deal'] }, { queue: [] }]) {
        expect(confirmManualIntake(winner, commit, expected, { ...observed, ...patch })).toBe('hold');
    }
    Object.assign(f.latest.ownerEvidence.matches[0], { active: false });
    expect(confirm()).toBe('hold');
    expect(confirmManualIntake(winner, commit, expected, observed)).toBe('hold');
    Object.assign(f.latest.ownerEvidence.matches[0], { active: true });
    observed.queue[0]!.owner = expected.ownerByRegion.BETH = '41002';
    expect(confirmManualIntake(winner, commit, expected, observed)).toBe('hold');
});

it.each(['swapped', 'inactive', 'missing'])('rejects %s regional ownership on both routes regardless of analytics', async mode => {
    const f = fixture();
    const evidence = f.latest.ownerEvidence;
    if (mode === 'swapped') Object.assign(evidence.matches[0], { ownerId: '41002' });
    if (mode === 'inactive') Object.assign(evidence.matches[0], { active: false });
    if (mode === 'missing') Reflect.deleteProperty(f.latest, 'ownerEvidence');
    for (const attempt of attempts) {
        const route = f.routes(attempt);
        expect(await route.assigned()).toBe('hold');
        expect(await route.fallback()).toBe('hold');
    }
    expect([f.markers.length, f.claims.length]).toEqual([0, 0]);
});

it.each(['owner drift', 'spent marker'])('stops fallback custody on %s without an assigned fallback', async when => {
    const f = fixture();
    const custody = f.transport.custody;
    const change = () => Object.assign(f.latest.ownerEvidence.matches[0], { active: false });
    if (when === 'owner drift') {
        const read = custody.readMarker;
        vi.spyOn(custody, 'readMarker').mockImplementationOnce(async key => {
            const saved = await read(key);
            change();
            return saved;
        });
    } else {
        const insert = custody.createOnce;
        vi.spyOn(custody, 'createOnce').mockImplementationOnce(async (key, original) => {
            const saved = await insert(key, original);
            change();
            return saved;
        });
    }
    const route = f.routes(null);
    expect(await route.fallback()).toBe('hold');
    expect(f.latest.ownerEvidence.matches[0].active).toBe(false);
    expect(await route.assigned()).toBe('hold');
    expect([f.markers.length, f.claims.length]).toEqual([when === 'owner drift' ? 0 : 1, 0]);
});

it('never downgrades a Dev Test withdrawal to unpinned regional routing', async () => {
    const f = fixture();
    const original = structuredClone(f.selection);
    Reflect.deleteProperty(original, 'regionalOwner');
    Reflect.deleteProperty(f.latest, 'ownerEvidence');
    expect(withdrawnAgentContext(original, f.form, f.latest, {
        ...f.accepted, originalSelection: JSON.stringify(original),
    })).toBeNull();
    expect(await f.routes(null).fallback()).toBe('hold');
    expect([f.markers.length, f.claims.length]).toEqual([0, 0]);
});

it('requires transaction-specific proof of outside coverage for a still-active Agent', async () => {
    const f = fixture();
    const route = f.routes(null, true);
    if (route.intent.kind !== 'outside-coverage') throw new Error('Missing proof');
    const proof = route.intent.input[7];
    Object.assign(proof, { asOf: '2026-03-06T15:00:01Z' });
    expect(await route.fallback()).toBe('hold');
    expect(f.markers).toHaveLength(0);
    Object.assign(proof, { asOf: f.receipt.receivedAt });
    Object.assign(f.latest.ownerEvidence.matches[0], { ownerId: '41002' });
    expect(await route.fallback()).toBe('hold');
    expect([f.markers.length, f.claims.length]).toEqual([0, 0]);
});
