import { createDevTestReferralRoutes, type DevTestReferralRuntime } from '../devTestReferralRoutes';
import { referralRequestReader, referralRequestStore, type ReferralWriter } from '../referralRequestStore';
import { planSelectedAgentForm } from '../selectedAgentForm';
import { sources } from '../websiteAgentFields';
import { expect, it, vi } from 'vitest';
import { buildAgentCardLink, resolveAgentCardLink } from '../agentCardLink';
import { prepareWebsiteAgentAnswers } from '../websiteAgentAnswers';

vi.mock('server-only', () => ({}));

const choice = { alias: 'aspen', state: 'CO', area: 'Boulder' };
const aspen = { alias: 'aspen', displayName: 'Sam Example', imageUrl: '/aspen.webp' };
const birch = { ...aspen, alias: 'birch', displayName: 'Jo Example' };
const cards = { directory: { CO: { Boulder: [birch, aspen], South: [aspen] } }, matchingAreas: [] };
const href = buildAgentCardLink(cards, choice);
const scope = { requestId: 'bbbbbbbb-0000-4000-8000-000000000002', state: 'CO' } as const;
const identity = { environment: 'dev-test', account: '900000001', form: 'aaaaaaaa-bbbb-4ccc-8ddd-000000000001', revision: 'v1' } as const;
const region = { ...scope, environment: 'dev-test', account: '900000001', purpose: 'colorado-stand-in', region: 'BETH' } as const;
const regionalOwner = { ...region, ownerId: '401' };
const transaction = { areaId: '301', city: 'Boulder' };
const binding = { contact: '202', areaId: 'coverage-one' };
const directoryVersion = 'directory-one';
const originalSelection = JSON.stringify({ ...scope, verified: true, identity, assignmentRevision: 'assignment-one',
    directoryVersion, regionalOwner, transaction, binding });
const reviewed = JSON.stringify({ choice, originalSelection });
const current = { ...scope, verified: true, service: 'agent', directoryVersion,
    coverageAreaId: binding.areaId, assignment: { ...scope, agentId: binding.contact, revision: 'assignment-one', status: 'eligible' },
    area: { ...scope, ...transaction, verified: true }, ownerEvidence: { ...region, source: 'independent-server',
        coverage: 'complete', matches: [{ ownerId: '401', active: true, assignable: true }] } } as const;
const form = { ...scope, verified: true, service: 'agent', observed: identity, bucket: 'chose_an_agent' } as const;
const directory = {
    snapshot: { targetVersion: directoryVersion, confirmAgentCard(link: string, confirmed: typeof choice) {
        return { ...aspen, ...resolveAgentCardLink(cards, link, confirmed) };
    } },
    resolverForCard: () => Object.defineProperty(() => binding, 'matchesTarget', {
        value: (env: string, account: string, version: string) =>
            env === identity.environment && account === identity.account && version === directoryVersion,
    }),
};
const retainedAttempt = 'aaaaaaaa-0000-4000-8000-000000000001';
const server = { directory, reviewed, form, current, retainedAttempt, evidence: { outcome: 'new' } } as const;

const full = {
    firstName: 'Alex', lastName: 'Example', email: 'alex@example.test', state: 'CO',
    currentBase: 'North / A', destinationBase: 'Elsewhere, WY', howDidYouHear: 'Other',
    tellusMore: 'Résumé night', additionalComments: 'First line\nSecond line', submission_attempt_id: retainedAttempt,
};

async function fixture() {
    const website = { ...full };
    const args: Parameters<typeof prepareWebsiteAgentAnswers> = [href, choice, Object.entries(website), server];
    const candidate = await prepareWebsiteAgentAnswers(...args);
    if (typeof candidate === 'string' || candidate.kind !== 'pending-profile') throw new Error();
    const { answers } = JSON.parse(candidate.retained);
    const action = { ...answers, submission_attempt_id: retainedAttempt };
    const requestId = scope.requestId;
    const reference = '1234567890abcdef1234567890abcdef';
    const blanks = { mobilephone: 'omitted', vpcs_how_heard: 'empty', vpcs_how_heard_details: 'omitted',
        vpcs_additional_comments: 'empty' } as const;
    const field = 'synthetic_join';
    const profile = { source: 'independent-server', coverage: 'complete', target: identity, requestId, originalSelection,
        fields: ['firstname', 'lastname', 'email', 'vpcs_current_base', 'vpcs_destination_state',
            'vpcs_destination_base', 'vpcs_customer_intake_bucket', 'mobilephone', 'vpcs_how_heard',
            'vpcs_how_heard_details', 'vpcs_additional_comments', field],
        options: Object.fromEntries(sources), blanks: { ...blanks } };
    const reservation = { source: 'independent-server', status: 'reserved', target: identity, requestId,
        field, reference, reservedAtMs: 1100, expiresAtMs: 2000 } as const;
    const inspect = vi.fn<() => unknown>(() => profile);

    const origin = 'https://example.test';
    const common = { website: args, action, inspect, reservation, blanks, retained: candidate.retained };

    const fields = candidate.entries.filter(([k]) => !['vpcs_current_base','vpcs_how_heard',
        'vpcs_how_heard_details','vpcs_additional_comments'].includes(k));
    const plan = planSelectedAgentForm(fields, JSON.parse(originalSelection), form, current, { outcome: 'new' });
    if (plan.kind !== 'plan') throw Error('fixture');
    const published = { deployment: 'hubspot-dev-test', protection: 'protected', purpose: 'synthetic-only',
        status: 'published', target: identity,
        heldOriginal: { form: 'aaaaaaaa-bbbb-4ccc-8ddd-000000000002', revision: 'held' } } as const;
    const record = JSON.stringify({ reservation, retained: candidate.retained, blanks, entries: candidate.entries });
    const person = { requestId, customerKey: 'person', contactId: '201' };
    const customer = { ...person, currentIdentityRevision: 'r1', identityEvidence: {
        ...person, target: identity, source: 'independent-server', coverage: 'complete', resolution: 'verified-existing',
        revision: 'r1', distinctIdentities: 1, unresolved: 0, conflicts: 0 } } as const;
    const customerBinding = JSON.stringify(customer.identityEvidence);
    const accepted = { source: 'independent-server', status: 'accepted', matches: 1, originalSelection,
        binding: plan.binding, customerBinding } as const;
    const early = { binding: 'isolated', requestId, attempt: retainedAttempt, reference,
        publication: JSON.stringify(published), record, payloadBytes: 32000, bodyBytes: 64000 };
    const seal = { ...early, claim: { originalSelection, retained: JSON.stringify(plan), customerBinding } };
    const claim = { ...seal.claim, holderId: 'aaaaaaaa-0000-4000-8000-000000000009' };
    type Physical = NonNullable<Awaited<ReturnType<ReferralWriter['insert']>>>['inserted'];
    const rows = new Map<string, Physical>();
    const insert = vi.fn<ReferralWriter['insert']>(async (_, actor, role, properties) => {
        if (rows.has(properties.intake_row_key) ||
            [...rows.values()].some(p => p.properties.attempt === properties.attempt)) return null;
        const inserted = { id: String(rows.size + 1), properties };
        rows.set(properties.intake_row_key, structuredClone(inserted));
        return { binding: 'isolated', actor, role, inserted };
    });
    const read = vi.fn<ReferralWriter['read']>(async key => {
        const found = rows.get(key);
        return { binding: 'isolated', consistency: 'strong', records: found ? [structuredClone(found)] : [] };
    });
    const port: ReferralWriter = { current: () => true, granted: (_, actor) => actor === 'initial', read, insert };
    const starts: { requestId: string; marker: string; startedAtMs: number }[] = [];
    const attest = () => ({ reservation: structuredClone(early), marker: starts[0]!.marker,
        claim: structuredClone(seal.claim), accepted, customer });
    const open = () => referralRequestStore(seal, 'initial', { ...port, proof: attest });
    const restart = () => referralRequestReader(structuredClone(seal), { current: port.current, read, proof: attest });
    const nativePost = vi.fn<DevTestReferralRuntime['native']['post']>(async (url, _init, local) => {
        starts.push({ ...local, startedAtMs: 1400 });
        return {
            status: 200, url, redirected: false, headers: new Headers({ 'content-type': 'application/json' }),
            json: async () => ({ inlineMessage: 'Sample' }),
        };
    });
    const submit = () => {
        const { store, custody } = referralRequestStore(early, 'initial', port);
        const runtime: DevTestReferralRuntime = {
            store, origin, target: identity, native: { custody, inspectPublished: () => published,
                readStart: async () => ({ coverage: 'complete', records: structuredClone(starts) }),
                nowMs: () => 1400, timeoutMs: 1000, post: nativePost },
            current: () => true, gate: () => ({ environment: 'hubspot-dev-test', origin, target: identity }),
            admit: async () => common, resolve: async () => null,
        };
        return createDevTestReferralRoutes(runtime).reserve(new Request(origin + '/api/v1/hubspot/agent-reservations',
            { method: 'POST', headers: { origin, 'content-type': 'application/json' },
                body: JSON.stringify([...candidate.entries, ['submission_attempt_id', retainedAttempt]]) }));
    };
    return { early, attest, submit, open, restart, claim, seal, rows, port, read, insert, nativePost, requestId };
}

it('requires acceptance even with r and m retained, then continues cold', async () => {
    const f = await fixture();
    expect((await f.submit()).status).toBe(201);
    f.read.mockClear();
    const early = referralRequestStore(f.early, 'initial', f.port);
    expect((await early.claims.createIfAbsent(f.requestId, f.claim)).status).toBe('uncertain');
    await expect(early.readClaim(f.requestId)).rejects.toThrow();
    expect(() => referralRequestReader(f.seal, f.port)).toThrow();
    expect(f.read).not.toHaveBeenCalled();
    const cold = referralRequestStore(structuredClone(f.seal), 'initial', { ...f.port, proof: f.attest });
    expect((await cold.claims.createIfAbsent(f.requestId, f.claim)).status).toBe('created');
    expect(await f.restart().readClaim(f.requestId)).toEqual(f.claim);
    await expect(early.readClaim(f.requestId)).rejects.toThrow();
    expect(f.insert).toHaveBeenCalledTimes(3);
    expect(f.nativePost).toHaveBeenCalledOnce();
});

it('rejects crossed scope, incomplete acceptance, changed customer and replaced marker', async () => {
    const f = await fixture();
    await f.submit();
    const proof = f.attest();
    for (const wrong of [
        { ...proof, reservation: { ...f.early, binding: 'other' } },
        { ...proof, reservation: { ...f.early, record: '{}' } },
        { ...proof, customer: { ...proof.customer, currentIdentityRevision: 'other' } },
        { ...proof, accepted: { ...proof.accepted, customerBinding: 'placeholder' } },
    ]) expect(() => referralRequestReader(f.seal, { ...f.port, proof: () => wrong })).toThrow();
    const altered = { ...proof, marker: JSON.stringify({ ...JSON.parse(proof.marker), dispatchFromMs: 1401 }) };
    const held = referralRequestStore(f.seal, 'initial', { ...f.port, proof: () => altered });
    expect((await held.claims.createIfAbsent(f.requestId, f.claim)).status).toBe('uncertain');
    expect(f.rows.size).toBe(2);
});

it('holds when independent acceptance disappears during predecessor inspection', async () => {
    const f = await fixture();
    await f.submit();
    let current = true;
    const port = { ...f.port, proof: () => current ? f.attest() : null };
    const store = referralRequestStore(f.seal, 'initial', port);
    const read = f.read.getMockImplementation()!;
    f.read.mockImplementationOnce(async key => {
        current = false;
        return read(key);
    });
    expect((await store.claims.createIfAbsent(f.requestId, f.claim)).status).toBe('uncertain');
    expect(() => referralRequestReader(f.seal, port)).toThrow();
    expect(f.rows.size).toBe(2);
});

it('uses the full route record, time-bound native marker and a single independent claim', async () => {
    const f = await fixture();
    expect((await f.submit()).status).toBe(201);
    expect((await f.submit()).status).toBe(409);
    expect(f.nativePost).toHaveBeenCalledOnce();
    const other = { ...f.claim, holderId: 'aaaaaaaa-0000-4000-8000-000000000008' };
    const results = await Promise.all([f.claim,other].map(c => f.open().claims.createIfAbsent(f.requestId,c)));
    const wins = results.filter(r => r.status === 'created');
    expect(wins).toHaveLength(1);
    expect([...f.rows.keys()]).toEqual(['r','m','c'].map(r => r + '-' + f.requestId));
    for (const row of f.rows.values()) expect(Object.keys(row.properties).sort()).toEqual(['attempt','intake_row_key','payload']);
    f.insert.mockClear();
    const cold = f.restart();
    expect(Object.keys(cold.store)).toEqual(['readMarker']);
    expect(Object.keys(cold.custody)).toEqual(['readMarker']);
    expect('claims' in cold).toBe(false);
    expect((await cold.store.readMarker(f.requestId)).records).toEqual([f.seal.record]);
    const marker = (await cold.custody.readMarker(f.requestId)).records[0]!;
    expect(JSON.parse(marker)).toMatchObject({ dispatchFromMs: 1400, record: f.seal.record });
    expect(await cold.readClaim(f.requestId)).toEqual(wins[0]!.claim);
    expect(f.insert).not.toHaveBeenCalled();
});

it('holds concurrent reservations, mismatched attempts, actor and unmatched claim', async () => {
    const f = await fixture();
    const early = referralRequestStore(f.early, 'initial', f.port);
    expect(await early.store.createOnce(f.requestId,'other',f.seal.record)).toBeNull();
    const denied = referralRequestStore(f.early, 'other', f.port);
    expect(await denied.store.createOnce(f.requestId, retainedAttempt, f.seal.record)).toBeNull();
    expect((await early.claims.createIfAbsent(f.requestId,f.claim)).status).toBe('uncertain');
    expect(f.insert).not.toHaveBeenCalled();
    const responses = await Promise.all([f.submit(),f.submit()]);
    expect(responses.map(r => r.status).sort()).toEqual([201,409]);
    expect(f.nativePost).toHaveBeenCalledOnce();
    expect((await f.open().claims.createIfAbsent(f.requestId,{ ...f.claim, retained: 'changed' })).status).toBe('uncertain');
    expect(f.rows.size).toBe(2);
});

it.each(['r','m','c'])('never grants after lost %s acknowledgment', async role => {
    const f = await fixture();
    const insert = f.insert.getMockImplementation()!;
    f.insert.mockImplementation(async (...args) => {
        const result = await insert(...args);
        if (args[2] === role) throw Error('lost');
        return result;
    });
    expect((await f.submit()).status).toBe(role === 'c' ? 201 : 409);
    if (role === 'c') expect((await f.open().claims.createIfAbsent(f.requestId, f.claim)).status).toBe('uncertain');
    expect(f.nativePost).toHaveBeenCalledTimes(role === 'c' ? 1 : 0);
    expect(f.rows.size).toBe(['r','m','c'].indexOf(role)+1);
    f.insert.mockClear();
    const recovery = role === 'c' ? f.restart() : referralRequestReader(f.early, f.port);
    expect((await recovery.store.readMarker(f.requestId)).records).toEqual([f.early.record]);
    if (role === 'c') expect(await recovery.readClaim(f.requestId)).toEqual(f.claim);
    else await expect(recovery.readClaim(f.requestId)).rejects.toThrow();
    expect(f.insert).not.toHaveBeenCalled();
});

it.each(['r','m','c'])('fails on changed %s physical readback', async role => {
    const f = await fixture();
    const read = f.read.getMockImplementation()!;
    f.read.mockImplementation(async key => {
        const result = await read(key);
        if (result.records.length && key.startsWith(role + '-')) result.records[0]!.id = '999';
        return result;
    });
    expect((await f.submit()).status).toBe(role === 'c' ? 201 : 409);
    if (role === 'c') expect((await f.open().claims.createIfAbsent(f.requestId,f.claim)).status).toBe('uncertain');
    expect(f.nativePost).toHaveBeenCalledTimes(role === 'c' ? 1 : 0);
});

it('rejects missing dispatch timestamp, legacy record, foreign keys and partial reads', async () => {
    const f = await fixture();
    expect(await referralRequestStore(f.early, 'initial', f.port).store.createOnce(f.requestId,retainedAttempt,'{}')).toBeNull();
    await f.submit();
    const m = f.rows.get('m-' + f.requestId)!;
    const marker = JSON.parse(m.properties.payload);
    delete marker.dispatchFromMs;
    m.properties = { ...m.properties, payload: JSON.stringify(marker) };
    await expect(f.restart().custody.readMarker(f.requestId)).rejects.toThrow();
    await expect(f.restart().store.readMarker('foreign')).rejects.toThrow();
    f.rows.clear();
    await expect(f.restart().store.readMarker(f.requestId)).rejects.toThrow();
});

it('rejects cold replay before insert and refuses to fill holes', async () => {
    const f = await fixture();
    expect((await f.submit()).status).toBe(201);
    expect((await f.open().claims.createIfAbsent(f.requestId, f.claim)).status).toBe('created');
    f.insert.mockClear();
    expect((await f.open().claims.createIfAbsent(f.requestId, f.claim)).status).toBe('uncertain');
    expect((await f.submit()).status).toBe(409);
    f.rows.delete('r-' + f.requestId);
    expect((await f.submit()).status).toBe(409);
    expect(f.insert).not.toHaveBeenCalled();
    expect(f.nativePost).toHaveBeenCalledOnce();
});

it('holds when authorization is lost after insert and before readback', async () => {
    const f = await fixture();
    const insert = f.insert.getMockImplementation()!;
    f.insert.mockImplementationOnce(async (...args) => {
        const result = await insert(...args);
        f.port.granted = () => false;
        return result;
    });
    expect((await f.submit()).status).toBe(409);
    expect(f.rows.size).toBe(1);
    expect(f.nativePost).not.toHaveBeenCalled();
});

it('rejects unsigned drift and per-property or encoded overflow before insert', async () => {
    const f = await fixture();
    const instance = referralRequestStore(f.early, 'initial', f.port);
    f.early.binding = 'changed';
    expect(await instance.store.createOnce(f.requestId, retainedAttempt, f.seal.record)).toBeNull();
    for (const cap of [{ payloadBytes: 1 }, { bodyBytes: 1 }])
        expect(() => referralRequestStore({ ...f.early, ...cap }, 'initial', f.port)).toThrow();
    expect(f.insert).not.toHaveBeenCalled();
});
