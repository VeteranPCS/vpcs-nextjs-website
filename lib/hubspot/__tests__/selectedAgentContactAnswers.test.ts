import { expect, it, vi } from 'vitest';
import { createAgentReservationPost } from '../agentReservationEndpoint';
import { createReserveBeforeNative } from '../reserveBeforeNative';
import { createSelectedAgentContinuation } from '../selectedAgentContinuation';
import { createContactAnswerContinuation, verifySelectedAgentContactAnswers } from '../selectedAgentContactAnswers';

vi.mock('server-only', () => ({}));

const origin = 'https://example.test';
const attempt = 'aaaaaaaa-0000-4000-8000-000000000001';
const other = 'bbbbbbbb-0000-4000-8000-000000000002';

function fixture(extra: Record<string, string> = {}, requestId = 'request-one') {
    const target = { environment: 'dev-test', account: 'sample', form: 'isolated-copy', revision: 'draft-v2' } as const;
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
    const fields = { firstname: 'Alex', lastname: 'Example', email: 'alex@example.test', ...extra,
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
    const draft = { kind: 'isolated-colorado-contact-answers', target: { ...target },
        heldOriginal: { form: 'held', revision: 'original-v1' } } as const;
    const capability = { ...structuredClone(draft), source: 'independent-server', correlation: 'round-trip',
        fields: ['firstname', 'lastname', 'email', 'mobilephone', field] } as const;
    const port = { boundTarget: { ...target }, directory, handoff, consume,
        capability: vi.fn((): typeof capability | null => capability) };
    const context = { draft, approval };
    const client = createReserveBeforeNative(review, () => currentReview, send, createContactAnswerContinuation(context, port));
    const run = () => client.submit(Object.entries(fields));
    const conversionId = 'conversion-one';
    const pair = { requestId, conversionId };
    const window = { target, fromMs: 1100, throughMs: 1900, requestId, field, maxPages: 1 };
    const raw = { conversionId, submittedAt: 1600, pageUrl: '', values: [] as { name: string; value: string }[] };
    const admission = { source: 'independent-server', coverage: 'complete', status: 'accepted',
        target, byRequest: [pair], byConversion: [pair], originalSelection, optIn: false };
    const verify = () => verifySelectedAgentContactAnswers(context, port, reservations.get(requestId)!, conversionId,
        window, reservation, {
            isolated: true, boundTarget: target, coverage: { target, fromMs: 1100, throughMs: 1900, coverage: 'complete' },
            readPage: async () => ({ target, after: null, body: { results: [raw] } }),
            readAdmission: async () => admission,
        });
    async function submit() {
        expect(await run()).toBe('handed-off');
        raw.values = handoff.mock.calls[0]![0].map(([name, value]) => ({ name, value }));
    }
    return { verify, run, submit, handoff, consume, port, capability, raw, admission, reference, reservation,
        approval, current, requestId, reservations, draft };
}

it.each([true, false])('keeps provider answers separate from verified CO intent with phone=%s', async phone => {
    const f = fixture(phone ? { mobilephone: '+1 (303) 555-0100' } : {});
    await f.submit();
    expect(f.handoff).toHaveBeenCalledExactlyOnceWith([
        ['firstname', 'Alex'], ['lastname', 'Example'], ['email', 'alex@example.test'],
        ...(phone ? [['mobilephone', '+1 (303) 555-0100']] : []), ['synthetic_join', f.reference],
    ]);
    const raw = structuredClone(f.raw);
    const result = await f.verify();
    if (result === 'hold') throw new Error('Unexpected hold');
    expect(result.native).toStrictEqual(raw);
    expect(result.serverPlan.referral).toMatchObject({ title: 'Alex Example - Boulder, CO',
        agent: { id: 'agent-one' }, area: { id: 'city-one' } });
    expect(result.serverPlan.binding).toMatchObject({ optIn: false, regionalOwner: { ownerId: '42001' },
        fields: { vpcs_destination_state: 'co', vpcs_customer_intake_bucket: 'chose_an_agent' } });
    expect(f.raw).toStrictEqual(raw);
    expect(await f.run()).toBe('hold');
    expect(f.handoff).toHaveBeenCalledOnce();
});

it.each(['capability', 'revision', 'original', 'base', 'field'])('blocks unsupported %s before release', async fault => {
    const f = fixture(fault === 'base' ? { vpcs_destination_base: 'Unverified hint' } : {});
    if (fault === 'capability') f.port.capability.mockReturnValue(null);
    if (fault === 'revision') Object.assign(f.capability.target, { revision: 'other' });
    if (fault === 'original') Object.assign(f.draft.heldOriginal, { form: f.draft.target.form });
    if (fault === 'field') Object.assign(f.capability, { fields: f.capability.fields.slice(0, 4) });
    expect(await f.run()).toBe('hold');
    expect(f.consume).not.toHaveBeenCalled();
    expect(f.handoff).not.toHaveBeenCalled();
});

it.each(['reference', 'duplicate marker', 'duplicate answer', 'changed', 'missing', 'extra', 'state', 'bucket',
    'opt-in', 'stale', 'withdrawal', 'ambiguous', 'record', 'correlation', 'selection'])(
    'holds %s evidence', async fault => {
        const f = fixture();
        await f.submit();
        const values = f.raw.values;
        if (fault === 'reference') values.at(-1)!.value = '0'.repeat(32);
        if (fault === 'duplicate marker') values.push(values.at(-1)!);
        if (fault === 'duplicate answer') values.push(values[0]!);
        if (fault === 'changed') values[2]!.value = 'Alex@example.test';
        if (fault === 'missing') values.shift();
        if (fault === 'extra') values.push({ name: 'mobilephone', value: '' });
        if (fault === 'state') values.push({ name: 'vpcs_destination_state', value: 'co' });
        if (fault === 'bucket') values.push({ name: 'vpcs_customer_intake_bucket', value: 'chose_an_agent' });
        if (fault === 'opt-in') f.admission.optIn = true;
        if (fault === 'stale') Object.assign(f.current.assignment, { revision: 'other' });
        if (fault === 'withdrawal') Object.assign(f.current.assignment, { status: 'ineligible' });
        if (fault === 'ambiguous') f.admission.byConversion.push(f.admission.byConversion[0]!);
        if (fault === 'record') f.reservations.set(f.requestId, 'other');
        if (fault === 'correlation') f.port.capability.mockReturnValue(null);
        if (fault === 'selection') f.approval.choice.area = 'South';
        expect(await f.verify()).toBe('hold');
    });

it.each(['submission attempt', 'analytics attempt', 'request'])(
    'rejects a matching reserved reference reused from the normalized %s', async kind => {
        const requestId = 'CCCCCCCC-0000-4000-8000-000000000003';
        const f = fixture({}, requestId);
        await f.submit();
        const value = kind === 'request' ? requestId : kind === 'submission attempt' ? attempt : other;
        const reference = value.replaceAll('-', '').toLowerCase();
        Object.assign(f.approval, { reference });
        Object.assign(f.reservation, { reference });
        f.raw.values.at(-1)!.value = reference;
        const original = structuredClone(f.raw);
        expect(await f.verify() === 'hold').toBe(true);
        expect(f.raw).toStrictEqual(original);
    });
