import { expect, it, vi } from 'vitest';
import { POST } from '@/app/api/v1/hubspot/agent-reservations/route';
import { createAgentReservationPost } from '../agentReservationEndpoint';
import { createReserveBeforeNative } from '../reserveBeforeNative';

vi.mock('server-only', () => ({}));

const origin = 'https://example.test';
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
    const review = { attempt, choice: { alias: choice.alias, state: choice.state, areaName: choice.area,
        areaKey: 'north', requestKey: 'review-one', contextKey: 'context-one', displayName: 'Sam Example' } };
    const currentReview = structuredClone(review);
    const post = createAgentReservationPost(runtime);
    const send = vi.fn(async (path: string, init: RequestInit) => {
        const req = new Request(origin + path, init);
        req.headers.set('origin', origin);
        return post(req);
    });
    const native = vi.fn();
    const client = createReserveBeforeNative(review, () => currentReview, send, native);
    return { ...client, review, currentReview, send, native, reservations, callback, pairs: Object.entries(fields), post };
}

it('reserves the reviewed Colorado selection once before handing off the exact ordered business copy', async () => {
    const f = fixture();
    expect(f.send).not.toHaveBeenCalled();
    const original = structuredClone(f.pairs);
    const first = f.submit(f.pairs);
    expect(f.native).not.toHaveBeenCalled();
    const second = f.submit(f.pairs);
    f.pairs.reverse();
    expect(await Promise.all([first, second])).toEqual(['handed-off', 'hold']);
    expect(f.send).toHaveBeenCalledTimes(1);
    const [path, init] = f.send.mock.calls[0]!;
    expect(path).toBe('/api/v1/hubspot/agent-reservations');
    expect(init).toMatchObject({ method: 'POST', mode: 'same-origin', credentials: 'same-origin', redirect: 'error' });
    expect(JSON.parse(String(init.body))).toEqual(f.callback);
    const record = JSON.parse(f.reservations.get('request-one')!);
    expect(record.attempt).toBe(attempt);
    const saved = JSON.parse(record.reviewed);
    expect(saved.choice).toEqual({ alias: 'sample-agent', area: 'North', state: 'CO' });
    expect(JSON.parse(saved.originalSelection).transaction.city).toBe('Boulder');
    expect(f.native).toHaveBeenCalledExactlyOnceWith(original);
    expect(Object.isFrozen(f.native.mock.calls[0]![0])).toBe(true);
    expect(await f.submit(original)).toBe('hold');
});

it.each(['lost', '409', '503', 'wrong status', 'unexpected body'])('holds %s without another POST', async mode => {
    const f = fixture();
    f.send.mockImplementationOnce(async (path, init) => {
        const req = new Request(origin + path, init);
        req.headers.set('origin', origin);
        if (mode === '503') return POST(req);
        if (mode === 'wrong status') return Response.json({ status: 'reserved' });
        if (mode === 'unexpected body') return Response.json({ status: 'reserved', extra: true }, { status: 201 });
        await f.post(req.clone());
        if (mode === 'lost') throw new Error('lost');
        return f.post(req);
    });
    expect(await f.submit(f.pairs)).toBe('hold');
    expect(await f.submit(f.pairs)).toBe('hold');
    expect(f.send).toHaveBeenCalledTimes(1);
    expect(f.native).not.toHaveBeenCalled();
    if (mode === 'lost' || mode === '409') expect(f.reservations.size).toBe(1);
});

it.each(['area', 'attempt', 'back', 'invalidate'])('withholds the continuation after %s during reservation', async mode => {
    const f = fixture();
    const pending = f.submit(f.pairs);
    if (mode === 'area') f.currentReview.choice.areaName = 'South';
    if (mode === 'attempt') f.currentReview.attempt = other;
    if (mode === 'back') {
        f.observe({ ...f.review, choice: { ...f.review.choice, areaKey: 'south' } });
        f.observe(f.review);
    }
    if (mode === 'invalidate') f.invalidate();
    expect(await pending).toBe('hold');
    expect(f.reservations.size).toBe(1);
    expect(f.native).not.toHaveBeenCalled();
});

it('keeps telemetry, extra attempts, duplicates and stale choices outside the POST', async () => {
    for (const key of ['attempt_id', 'submission_attempt_id', 'email', 'agent_id']) {
        const f = fixture();
        expect(await f.submit([...f.pairs, [key, other]])).toBe('hold');
        expect(f.send).not.toHaveBeenCalled();
    }
    const f = fixture();
    f.currentReview.choice.alias = 'another';
    expect(await f.submit(f.pairs)).toBe('hold');
    expect(f.send).not.toHaveBeenCalled();
});
