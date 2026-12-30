import { planSelectedAgentForm } from '../selectedAgentForm';
import { expect, it, vi } from 'vitest';
import { claimSelectedAgent, type SelectedAgentClaim } from '../claimSelectedAgent';
import { confirmSelectedAgent } from '../confirmSelectedAgent';
import { readSelectedAgentNativeProof } from '../selectedAgentNativeProof';

vi.mock('server-only', () => ({}));

const attempt = 'aaaaaaaa-0000-4000-8000-000000000001';

function fixture(requestId = 'request-one') {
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

    // A new worker sees serialized evidence and independent readers only.
    const saved = structuredClone({ pin, customer, audit, context: { draft, approval }, window, reservation });
    const readPage = vi.fn(async () => ({ target, after: null, body: { results: [raw] } }));
    const read = () => readSelectedAgentNativeProof(saved.pin, saved.customer, saved.audit, saved.context,
        { directory, capability: () => capability }, record, saved.window, saved.reservation, {
            isolated: true, boundTarget: target, coverage: { target, fromMs: 1100, throughMs: 1900, coverage: 'complete' },
            readPage, readAdmission: async () => admission,
        });
    return { ...saved, read, raw, readPage, admission, target, requestId, selection, form,
        current, fields, retainedBinding };
}

it('recovers the original answers after browser closure and confirms only a separately committed referral', async () => {
    const f = fixture();
    const proof = await f.read();
    if (proof === 'hold') throw new Error('Unexpected hold');
    expect(proof.native).toStrictEqual(f.raw);
    expect(proof.accepted).not.toHaveProperty('native');
    expect(proof.native.values).toHaveLength(5);
    expect(proof.serverPlan.referral.title).toBe('Alex Example - Boulder, CO');
    const winners: SelectedAgentClaim[] = [];
    const result = await claimSelectedAgent({
        async createIfAbsent(requestId, claim) {
            winners.push(structuredClone(claim));
            return { status: 'created', requestId, claim };
        },
    }, 1000, proof.accepted, f.customer, Object.entries(f.fields), f.selection, f.form, f.current, { outcome: 'new' });
    expect(result).toMatchObject({ kind: 'propose-first-write' });
    const winner = winners[0]!;
    const { requestId, target } = f;
    const expected = { ...f.customer, accepted: proof.accepted, dealId: 'deal-one', ownerByRegion: { BETH: '42001' },
        original: { target, agentId: 'agent-one', assignmentRevision: 'assignment-one', areaId: 'city-one',
            city: 'Boulder', state: 'CO', title: 'Alex Example - Boulder, CO', region: 'BETH', retainedBinding: f.retainedBinding } };
    const deal = ['deal', 'deal-one'];
    const links = [
        [['contact', 'customer'], 'customer', 'customer-referral'],
        [['contact', 'agent-one'], 'assigned-agent', 'assigned-referral'],
        [['area', 'city-one'], 'transaction-area', 'transaction-referral'],
    ].flatMap(([to, role, reverse]) => [
        { requestId, from: deal, role, to }, { requestId, from: to, role: reverse, to: deal },
    ]);
    const observed = { source: 'independent-readback', target, requestId, assignmentRevision: 'assignment-one',
        coverage: { customers: 'complete', deals: 'complete', forward: 'complete', reverse: 'complete' },
        customers: [{ stableKey: 'person', contactId: 'customer' }], links,
        deals: [{ requestId, dealId: 'deal-one', service: 'agent', owner: '42001', title: 'Alex Example - Boulder, CO',
            pipeline: 'Customer transactions', stage: 'New Lead', agentStatus: 'Pending', state: 'CO' }] };
    const commit = { ...winner, source: 'independent-commit', status: 'committed', requestId } as const;
    expect(confirmSelectedAgent(winner, null, f.current, expected, observed)).toBe('hold');
    expect(confirmSelectedAgent(winner, commit, f.current, expected, observed)).toBe('verified');
    expect(confirmSelectedAgent(winner, commit, f.current, expected, { ...observed, links: links.slice(1) })).toBe('hold');
});

it.each(['contact', 'ambiguous', 'revision', 'assignment', 'request', 'conversion', 'target', 'selection',
    'consent', 'admission', 'timestamp', 'precision', 'metadata', 'raw phone', 'audit', 'routing', 'drift'])(
    'holds changed %s evidence', async fault => {
        const f = fixture();
        if (fault === 'contact') f.customer.contactId = 'other';
        if (fault === 'ambiguous') f.customer.identityEvidence.distinctIdentities = 2;
        if (fault === 'revision') f.customer.currentIdentityRevision = 'other';
        if (fault === 'assignment') Object.assign(f.context.approval.current.assignment, { status: 'ineligible' });
        if (fault === 'request') f.audit.requestId = 'other';
        if (fault === 'conversion') f.pin.submissionKey = 'other';
        if (fault === 'target') Object.assign(f.pin.target, { revision: 'other' });
        if (fault === 'selection') f.pin.originalSelection = '{}';
        if (fault === 'consent') f.admission.optIn = true;
        if (fault === 'admission') f.admission.byRequest = [];
        if (fault === 'timestamp') f.raw.submittedAt++;
        if (fault === 'precision') f.audit.receivedAt = '1970-01-01T00:00:01.6001Z';
        if (fault === 'metadata') f.raw.pageUrl = 'changed';
        if (fault === 'raw phone') f.raw.values[3]!.value = '+13035550100';
        if (fault === 'audit') f.audit.originalNative = '{}';
        if (fault === 'routing') f.raw.values.push({ name: 'vpcs_destination_state', value: 'co' });
        if (fault === 'drift') f.readPage.mockImplementationOnce(async () => {
            f.pin.customerBinding = 'other';
            return { target: f.target, after: null, body: { results: [f.raw] } };
        });
        expect(await f.read() === 'hold').toBe(true);
    });
