import { expect, it, vi } from 'vitest';
import { planSelectedAgentForm } from '../selectedAgentForm';
import { agentAdmissionReceipt, recoverAgentAdmission } from '../agentAdmissionReceipt';

vi.mock('server-only', () => ({}));

const attempt = 'aaaaaaaa-0000-4000-8000-000000000001';

function fixture(requestId = 'bbbbbbbb-0000-4000-8000-000000000002') {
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
    const fields = { firstname: 'Alex', lastname: 'Example', email: 'alex@example.test', mobilephone: '+1 (303) 555-0100',
        vpcs_destination_state: 'co', vpcs_customer_intake_bucket: 'chose_an_agent' };
    const callback = Object.entries({ ...fields, submission_attempt_id: attempt, measurement_version: 2 });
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

    // A new worker sees serialized evidence and independent readers only.
    const saved = structuredClone({ pin, customer, audit, context: { draft, approval }, window, reservation });
    const readPage = vi.fn(async () => ({ target, after: null, body: { results: [raw] } }));

    const authority = { directory, capability: () => capability };
    const row = agentAdmissionReceipt(saved.context, authority, record);
    if (row === 'hold') throw new Error('Invalid receipt fixture');
    const read = JSON.parse(JSON.stringify({ coverage: 'complete', records: [row] }));
    const fresh = { draft, form, current };
    const recover = () => recoverAgentAdmission(read, attempt, fresh, saved.pin, saved.customer, saved.audit,
        authority, saved.window, saved.reservation, {
            isolated: true, boundTarget: target, coverage: { target, fromMs: 1100, throughMs: 1900, coverage: 'complete' },
            readPage, readAdmission: async () => admission,
        });
    return { read, recover, requestId, raw, saved, record, authority, admission, readPage };
}

it('reopens one private reservation after browser exit and corroborates the original native conversion', async () => {
    const f = fixture();
    const row = f.read.records[0];
    expect(Object.keys(row)).toStrictEqual(['intake_row_key', 'attempt', 'payload']);
    expect(row.intake_row_key).toBe('r-' + f.requestId);
    expect(row.payload).not.toContain('measurement_version');
    expect(row.payload).not.toContain('conversion-one');
    f.saved.context.approval.callback.length = 0;
    const result = await f.recover();
    expect(result).toMatchObject({ dealRequestId: f.requestId, proof: {
        native: f.raw, serverPlan: { referral: { title: 'Alex Example - Boulder, CO' } },
    } });
    expect(await f.recover()).toStrictEqual(result);
    expect(Object.keys(result)).toEqual(['dealRequestId', 'proof']);
});

it.each(['partial', 'duplicate', 'wrong key', 'attempt', 'changed payload', 'revision', 'target'])(
    'withholds recovery before native lookup for %s', async reason => {
        const f = fixture();
        const row = f.read.records[0];
        if (reason === 'partial') f.read.coverage = 'partial';
        if (reason === 'duplicate') f.read.records.push(row);
        if (reason === 'wrong key') row.intake_row_key = 'c-' + f.requestId;
        if (reason === 'attempt') row.attempt = f.requestId;
        if (reason === 'changed payload') row.payload += ' ';
        if (reason === 'revision') row.payload = row.payload.replace('assignment-one', 'assignment-two');
        if (reason === 'target') row.payload = row.payload.replace('isolated-copy', 'other-copy');
        expect(await f.recover()).toBe('hold');
        expect(f.readPage).not.toHaveBeenCalled();
    });

it('requires independent admission and exact original values even for equivalent phone digits', async () => {
    const f = fixture();
    f.admission.byRequest.length = 0;
    expect(await f.recover()).toBe('hold');
    const other = fixture();
    other.read.records[0].payload = other.read.records[0].payload.replace('+1 (303) 555-0100', '+13035550100');
    expect(await other.recover()).toBe('hold');
});

it('rejects a conflicting reservation or reused reference before producing a row', () => {
    const f = fixture();
    expect(agentAdmissionReceipt(f.saved.context, f.authority, f.record + ' ')).toBe('hold');
    f.saved.context.approval.reference = attempt.replaceAll('-', '');
    expect(agentAdmissionReceipt(f.saved.context, f.authority, f.record)).toBe('hold');
});
