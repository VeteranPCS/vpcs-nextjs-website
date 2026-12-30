import { expect, it, vi } from 'vitest';
import { createSelectedAgentContactHandoff, type ContactAnswers } from '../selectedAgentContactHandoff';
import { readSelectedAgentNativeProof } from '../selectedAgentNativeProof';
import { planSelectedAgentForm } from '../selectedAgentForm';

vi.mock('server-only', () => ({}));

const attempt = 'aaaaaaaa-0000-4000-8000-000000000001';

function fixture(phone = true, requestId = 'request-one') {
    const target = { environment: 'dev-test', account: 'sample', form: 'isolated-copy', revision: 'draft-v2' } as const;
    const scope = { requestId, state: 'CO' } as const;
    const region = { ...scope, environment: 'dev-test', account: 'sample', purpose: 'colorado-stand-in', region: 'BETH' } as const;
    const regionalOwner = { ...region, ownerId: '42001' };
    const transaction = { areaId: 'city-one', city: 'Boulder' };
    const binding = { contact: 'agent-one', areaId: 'coverage-one' };
    const selection = { ...scope, verified: true, identity: target, assignmentRevision: 'assignment-one',
        directoryVersion: 'directory-one', regionalOwner, transaction, binding } as const;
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
    const fields = { firstname: 'Alex', lastname: 'Example', email: 'alex@example.test', ...(phone && { mobilephone: '+1 (303) 555-0100' }),
        vpcs_destination_state: 'co', vpcs_customer_intake_bucket: 'chose_an_agent' };
    const callback = Object.entries({ ...fields, submission_attempt_id: attempt });
    const reference = '1234567890abcdef1234567890abcdef';
    const field = 'synthetic_join';
    const reservation = { source: 'independent-server', status: 'reserved', requestId, target,
        field, reference, reservedAtMs: 1100, expiresAtMs: 2000 } as const;
    const draft = { kind: 'isolated-colorado-contact-answers', target,
        heldOriginal: { form: 'held', revision: 'original-v1' } } as const;
    const capability = { ...draft, source: 'independent-server', correlation: 'round-trip',
        fields: ['firstname', 'lastname', 'email', 'mobilephone', field] } as const;
    const approval = { attempt, reviewed, href: '/sample', choice, form, current, callback,
        requestId, target, reference, reservedAtMs: 1100, expiresAtMs: 2000 };
    const person = { requestId, customerKey: 'person', contactId: 'customer' };
    const identityEvidence = { ...person, target, source: 'independent-server', coverage: 'complete',
        resolution: 'verified-existing', revision: 'i1', distinctIdentities: 1, unresolved: 0, conflicts: 0 };
    const customer = { ...person, currentIdentityRevision: 'i1', identityEvidence };
    const submissionKey = 'conversion-one';
    const reserved = planSelectedAgentForm(Object.entries(fields), selection, form, current, { outcome: 'new' });
    if (reserved.kind !== 'plan') throw new Error('Invalid reservation fixture');
    const retainedBinding = JSON.stringify(reserved.binding);
    const record = JSON.stringify({ requestId, attempt, reviewed, retainedBinding });
    const pin = { target, requestId, submissionKey, originalSelection, retainedBinding,
        customerBinding: JSON.stringify(identityEvidence) };
    const raw = { conversionId: submissionKey, submittedAt: 1600, pageUrl: '', values: [
        { name: 'firstname', value: 'Alex' }, { name: 'lastname', value: 'Example' },
        { name: 'email', value: 'alex@example.test' }, { name: 'mobilephone', value: '+1 (303) 555-0100' },
        { name: field, value: reference },
    ] };
    const audit = { requestId, target, submissionKey, receivedAt: '1970-01-01T00:00:01.600Z',
        originalNative: JSON.stringify(raw) };
    const pair = { requestId, conversionId: submissionKey };
    const admission = { source: 'independent-server', coverage: 'complete', status: 'accepted',
        target, byRequest: [pair], byConversion: [pair], originalSelection, optIn: false };
    const window = { target, requestId, field, fromMs: 1100, throughMs: 1900, maxPages: 1 };
    const context = { draft, approval };
    const answers: ContactAnswers = [
        ['firstname', 'Alex'], ['lastname', 'Example'], ['email', 'alex@example.test'],
        ...(phone ? [['mobilephone', '+1 (303) 555-0100'] as const] : []),
    ];
    let stored: string | null = null;
    const createOnce = vi.fn(async (key: string, ref: string, value: string) => {
        if (key !== requestId || ref !== attempt || stored || value !== record) return null;
        stored = value;
        return stored;
    });
    const readMarker = vi.fn(async () => ({ coverage: 'complete' as const, records: stored ? [stored] : [] }));
    let used = false;
    type Port = Parameters<typeof createSelectedAgentContactHandoff>[2];
    const handoff = vi.fn<Port['handoff']>(async () => {});
    const consume = vi.fn<Port['consume']>(async (key, ref, expected) => {
        if (used || key !== requestId || ref !== attempt || !stored || expected !== stored) return null;
        used = true;
        return { reservation, record: stored, consumedAtMs: 1500 };
    });
    const port = { directory, boundTarget: target, capability: vi.fn<Port['capability']>(() => capability), consume, handoff };
    const build = () => createSelectedAgentContactHandoff(context, { createOnce, readMarker }, port);
    const submit = build();
    const recover = async () => {
        if (!stored) throw new Error('Missing reservation');
        const saved = structuredClone({ pin, customer, audit, context, record: stored, window, reservation });
        return readSelectedAgentNativeProof(saved.pin, saved.customer, saved.audit, saved.context,
            { directory, capability: port.capability }, saved.record, saved.window, saved.reservation, {
                isolated: true, boundTarget: target, coverage: { target, fromMs: 1100, throughMs: 1900, coverage: 'complete' },
                readPage: async () => ({ target, after: null, body: { results: [raw] } }),
                readAdmission: async () => admission,
            });
    };
    return { submit, build, answers, handoff, consume, readMarker, createOnce, approval, recover, raw, port, reservation, reference };
}

it('passes only Contact answers and the single reserved join, then verifies an independent conversion after closure', async () => {
    const f = fixture();
    expect(await Promise.all([f.submit(f.answers), f.submit(f.answers)])).toEqual(['handed-off', 'hold']);
    expect(f.createOnce).toHaveBeenCalledBefore(f.readMarker);
    expect(f.readMarker).toHaveBeenCalledBefore(f.consume);
    expect(f.consume).toHaveBeenCalledBefore(f.handoff);
    expect(f.handoff).toHaveBeenCalledExactlyOnceWith([...f.answers, ['synthetic_join', f.reference]]);
    expect(f.handoff.mock.calls[0]![0].map(([name, value]) => ({ name, value }))).toEqual(f.raw.values);
    expect(await f.build()(f.answers)).toBe('hold');
    expect(f.consume).toHaveBeenCalledOnce();
    const proof = await f.recover();
    if (proof === 'hold') throw new Error('Unexpected hold');
    expect(proof.native).toStrictEqual(f.raw);
    expect(proof.accepted.binding.optIn).toBe(false);
    expect(proof.serverPlan.referral).toMatchObject({
        title: 'Alex Example - Boulder, CO', agent: { id: 'agent-one' }, area: { id: 'city-one' },
    });
});

it('does not add a missing optional mobile', async () => {
    const f = fixture(false);
    expect(await f.submit(f.answers)).toBe('handed-off');
    expect(f.handoff).toHaveBeenCalledExactlyOnceWith([...f.answers, ['synthetic_join', f.reference]]);
});

it.each(['vpcs_destination_state', 'vpcs_customer_intake_bucket', 'synthetic_join', 'agent_id', 'attempt_id',
    'submission_attempt_id', 'email'])('rejects browser field %s before reservation', async name => {
    const f = fixture(false);
    const submitted = JSON.parse(JSON.stringify([...f.answers, [name, 'other']]));
    expect(await f.submit(submitted)).toBe('hold');
    expect(f.createOnce).not.toHaveBeenCalled();
    expect(f.handoff).not.toHaveBeenCalled();
});

it.each(['changed answer', 'assignment', 'owner', 'intent', 'capability', 'attempt', 'conflict', 'readback',
    'lost', 'drift', 'reference', 'handoff lost'])('holds %s without retry', async fault => {
    const f = fixture();
    if (fault === 'changed answer') f.approval.callback[0]![1] = 'Other';
    if (fault === 'assignment') Object.assign(f.approval.current.assignment, { status: 'ineligible' });
    if (fault === 'owner') Object.assign(f.approval.current.ownerEvidence, { matches: [] });
    if (fault === 'intent') Object.assign(f.approval.form, { bucket: 'asked_to_be_matched' });
    if (fault === 'capability') f.port.capability.mockReturnValue(null);
    if (fault === 'attempt') f.approval.attempt = 'other';
    if (fault === 'conflict') f.createOnce.mockResolvedValueOnce(null);
    if (fault === 'readback') f.readMarker.mockResolvedValueOnce({ coverage: 'complete', records: ['other'] });
    if (fault === 'lost') f.createOnce.mockRejectedValueOnce(new Error('lost'));
    if (fault === 'drift') f.consume.mockImplementationOnce(async (_, __, record) => {
        f.approval.choice.area = 'South';
        return { reservation: f.reservation, record, consumedAtMs: 1500 };
    });
    if (fault === 'reference') Object.assign(f.reservation, { reference: '0'.repeat(32) });
    if (fault === 'handoff lost') f.handoff.mockRejectedValueOnce(new Error('lost'));
    expect(await f.submit(f.answers)).toBe('hold');
    expect(await f.submit(f.answers)).toBe('hold');
    expect(f.handoff).toHaveBeenCalledTimes(fault === 'handoff lost' ? 1 : 0);
    expect(f.createOnce.mock.calls.length).toBeLessThanOrEqual(1);
});
