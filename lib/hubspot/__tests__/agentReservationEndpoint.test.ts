import { expect, it, vi } from 'vitest';
import { POST } from '@/app/api/v1/hubspot/agent-reservations/route';
import { createAgentReservationPost, type AgentReservationRuntime } from '../agentReservationEndpoint';

vi.mock('server-only', () => ({}));

const origin = 'https://example.test';
function request(body: unknown) {
    return new Request(origin + '/api/v1/hubspot/agent-reservations', {
        method: 'POST', headers: { origin, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
}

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
    const proof = { attempt, business: Object.entries(fields), directory, href: '/sample', choice, reviewed, form, current };
    const admit = vi.fn(async () => proof);
    const runtime = { verified: true, hostedGate: 'approved-dev-test', origin, target, store, admit } as const;
    return { runtime, proof, callback, createOnce, reservations, post: createAgentReservationPost(runtime) };
}

it('keeps the actual route closed and requires the server gate before admission', async () => {
    const f = fixture();
    expect((await POST(request(f.callback))).status).toBe(503);
    for (const patch of [{ hostedGate: undefined }, { verified: false },
        { target: { environment: 'dev-test' } }, { target: { environment: 'production' } }]) {
        const post = createAgentReservationPost({ ...f.runtime, ...patch } as AgentReservationRuntime);
        expect((await post(request(f.callback))).status).toBe(503);
    }
    expect(f.runtime.admit).not.toHaveBeenCalled();
    expect(f.createOnce).not.toHaveBeenCalled();
});

it('reserves once across concurrent calls and replay without exposing private evidence', async () => {
    const f = fixture();
    const replies = await Promise.all([f.post(request(f.callback)), f.post(request(f.callback))]);
    expect(replies.map(r => r.status).sort()).toEqual([201, 409]);
    for (const response of replies) {
        expect(response.headers.get('cache-control')).toBe('no-store');
        expect(await response.json()).toEqual({ status: response.status === 201 ? 'reserved' : 'hold' });
    }
    expect((await f.post(request(f.callback))).status).toBe(409);
    expect(f.reservations.size).toBe(1);
    const record = JSON.parse(f.reservations.get('request-one')!);
    expect(record.reviewed).toBe(f.proof.reviewed);
    expect(JSON.parse(record.retainedBinding).regionalOwner.ownerId).toBe('42001');
});

it('rejects alternate answers, attempts, extra authority, duplicate fields and object payloads', async () => {
    const f = fixture();
    for (const body of [Object.fromEntries(f.callback), [...f.callback, ['email', 'other@example.test']],
        [...f.callback, ['owner', 'other']], [...f.callback, ['submission_attempt_id', attempt]],
        f.callback.map(([k, v]) => [k, k === 'submission_attempt_id' ? other : v]),
        f.callback.map(([k, v]) => [k, k === 'firstname' ? 'Other' : v])]) {
        expect((await f.post(request(body))).status).toBeGreaterThanOrEqual(400);
    }
    expect(f.createOnce).not.toHaveBeenCalled();
});

it('requires admission, pinned form revision, current assignment and independent owner', async () => {
    const f = fixture();
    for (const override of [
        { admit: async () => null },
        { target: { ...f.runtime.target, revision: 'other' } },
    ]) expect((await createAgentReservationPost({ ...f.runtime, ...override })(request(f.callback))).status).toBe(409);
    const current = f.proof.current;
    for (const changed of [
        { ...current, assignment: { ...current.assignment, agentId: 'other' } },
        { ...current, ownerEvidence: { ...current.ownerEvidence, matches: [] } },
    ]) {
        const post = createAgentReservationPost({ ...f.runtime, admit: async () => ({ ...f.proof, current: changed }) });
        expect((await post(request(f.callback))).status).toBe(409);
    }
    expect(f.createOnce).not.toHaveBeenCalled();
});
