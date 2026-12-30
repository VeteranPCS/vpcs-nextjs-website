import { expect, it, vi } from 'vitest';
import { createAgentReservationPost } from '../agentReservationEndpoint';
import { createReserveBeforeNative } from '../reserveBeforeNative';
import { createSelectedAgentContinuation } from '../selectedAgentContinuation';
import { createReservedSubmissionReader } from '../reservedSubmissionAdapter';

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
    const field = 'synthetic_join';
    const reference = '1234567890abcdef1234567890abcdef';
    const reservation = { source: 'independent-server', status: 'reserved', target: { ...target }, requestId,
        field, reference, reservedAtMs: 1100, expiresAtMs: 2000 } as const;
    const measured: [string, unknown][] = [...callback, ['attempt_id', other], ['measurement_version', 2]];
    const approval = { attempt, reviewed, href: proof.href, choice, form, current, callback: measured,
        requestId, target, reference, reservedAtMs: 1100, expiresAtMs: 2000 };
    type Port = Parameters<typeof createSelectedAgentContinuation>[1];
    const handoff = vi.fn<Port['handoff']>(async () => {});
    let used = false;
    const consume = vi.fn<Port['consume']>(async (key, ref, expected) => {
        const record = reservations.get(key);
        if (used || !record || record !== expected || ref !== attempt) return null;
        used = true;
        return { reservation, record, consumedAtMs: 1500 };
    });
    const port = { boundTarget: { ...target }, directory, handoff, consume };
    const make = () => createSelectedAgentContinuation(approval, port);
    const continuation = make();
    const client = createReserveBeforeNative(review, () => currentReview, send, continuation);
    return { client, make, continuation, send, consume, handoff, approval, port, reservation, originalSelection,
        currentReview, pairs: Object.entries(fields), reservations, requestId, target, field, reference };
}

it('hands off the exact approved pairs once after the real reservation and round-trips the join', async () => {
    const f = fixture();
    expect(await Promise.all([f.client.submit(f.pairs), f.client.submit(f.pairs)])).toEqual(['handed-off', 'hold']);
    expect(f.send).toHaveBeenCalledBefore(f.consume);
    expect(f.consume).toHaveBeenCalledBefore(f.handoff);
    expect(f.handoff).toHaveBeenCalledExactlyOnceWith([...f.pairs, [f.field, f.reference]]);
    await expect(f.continuation(f.pairs)).rejects.toThrow('Continuation unavailable');
    await expect(f.make()(f.pairs)).rejects.toThrow('Continuation unavailable');
    expect(f.handoff).toHaveBeenCalledTimes(1);

    const { requestId, target, field, originalSelection } = f;
    const values = f.handoff.mock.calls[0]![0].map(([name, value]) => ({ name, value }));
    const pair = { requestId, conversionId: 'conversion-one' };
    const window = { target, fromMs: 1100, throughMs: 1900 };
    const reader = createReservedSubmissionReader({ ...window, requestId, field, maxPages: 1 }, f.reservation, {
        isolated: true, boundTarget: target, coverage: { ...window, coverage: 'complete' },
        readPage: async () => ({ target, after: null, body: { results: [
            { conversionId: pair.conversionId, submittedAt: 1600, pageUrl: '', values },
        ] } }),
        readAdmission: async () => ({ source: 'independent-server', coverage: 'complete', status: 'accepted',
            target, originalSelection, optIn: false, byRequest: [pair], byConversion: [pair] }),
    });
    const observed = await reader.readOriginal({ requestId, target, submissionKey: pair.conversionId });
    expect(observed.matches[0]?.entries).toEqual(f.pairs);
});

it.each(['area', 'attempt', 'request', 'target', 'answers', 'reference', 'field', 'expiry', 'review', 'drift', 'injected'])(
    'withholds handoff on %s', async fault => {
        const f = fixture();
        if (fault === 'area') f.currentReview.choice.areaName = 'South';
        if (fault === 'attempt') f.approval.attempt = other;
        if (fault === 'request') Object.assign(f.reservation, { requestId: 'other' });
        if (fault === 'target') Object.assign(f.port.boundTarget, { revision: 'other' });
        if (fault === 'answers') f.approval.callback[0]![1] = 'Other';
        if (fault === 'reference') Object.assign(f.reservation, { reference: 'a'.repeat(32) });
        if (fault === 'field') Object.assign(f.reservation, { field: 'other' });
        if (fault === 'review') f.approval.reviewed = 'other';
        if (fault === 'injected') f.pairs.push([f.field, f.reference]);
        if (fault === 'expiry' || fault === 'drift') f.consume.mockImplementationOnce(async (_, __, record) => {
            if (fault === 'drift') f.approval.choice.alias = 'other';
            return { reservation: f.reservation, record, consumedAtMs: fault === 'expiry' ? 2000 : 1500 };
        });
        expect(await f.client.submit(f.pairs)).toBe('hold');
        expect(f.handoff).not.toHaveBeenCalled();
    });

it('requires a successful reservation and never retries after a lost handoff reply', async () => {
    const missing = fixture();
    await expect(missing.continuation(missing.pairs)).rejects.toThrow('Continuation unavailable');
    expect(missing.handoff).not.toHaveBeenCalled();
    const f = fixture();
    f.handoff.mockRejectedValueOnce(new Error('lost'));
    expect(await f.client.submit(f.pairs)).toBe('hold');
    expect(await f.client.submit(f.pairs)).toBe('hold');
    await expect(f.make()(f.pairs)).rejects.toThrow('Continuation unavailable');
    expect(f.send).toHaveBeenCalledTimes(1);
    expect(f.handoff).toHaveBeenCalledTimes(1);
});
