import { expect, it, vi } from 'vitest';
import { createHubSpotSubmissionReader } from '../hubspotSubmissionReader';
import { createReservedSubmissionReader } from '../reservedSubmissionAdapter';
import { readNativeSubmission } from '../nativeSubmission';
import { reserveAgentSubmission } from '../submissionHandoff';

vi.mock('server-only', () => ({}));

function resolver() {
    return Object.defineProperty(() => ({ contact: 'agent-one', areaId: 'coverage-one' }), 'matchesTarget', {
        value: (env: string, account: string, version: string) =>
            env === 'dev-test' && account === 'sample' && version === 'directory-one',
    });
}

async function fixture() {
    const requestId = 'request-one';
    const conversionId = 'conversion-one';
    const attempt = 'aaaaaaaa-0000-4000-8000-000000000001';
    const target = { environment: 'dev-test', account: 'sample', form: 'intro', revision: 'form-v1' } as const;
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
    const field = 'synthetic_join';
    const retained = { source: 'independent-server' as const, status: 'reserved' as const, requestId, target: { ...target },
        field, reference: '1234567890abcdef1234567890abcdef', reservedAtMs: 1000, expiresAtMs: 2000 };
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
    callback.length = 0;
    const saved = JSON.parse(record);
    const { retainedBinding } = saved;
    const entries = Object.entries(JSON.parse(retainedBinding).fields);
    const lookup = { requestId, target, submissionKey: conversionId };
    const pin = { ...lookup, originalSelection: JSON.parse(saved.reviewed).originalSelection,
        retainedBinding, customerBinding: JSON.stringify(customer.identityEvidence) };
    const pair = { requestId, conversionId };
    const admission = { source: 'independent-server', status: 'accepted', coverage: 'complete', target: { ...target },
        byRequest: [{ ...pair }], byConversion: [{ ...pair }], originalSelection, optIn: false };
    const business = Object.entries(fields).map(([name, value]) => ({ name, value }));
    const values = structuredClone(business);
    values.splice(2, 0, { name: field, value: retained.reference });
    const row = { conversionId, submittedAt: 1500, pageUrl: '', values };
    const other = { ...structuredClone(row), conversionId: 'conversion-other' };
    other.values[2]!.value = 'b'.repeat(32);
    const first = { target: { ...target }, after: null, body: { results: [other], paging: { next: { after: 'next' } } } };
    const last = { target: { ...target }, after: 'next', body: { results: [row] } };
    const trusted = { requestId, target: { ...target }, fromMs: 1000, throughMs: 2000, maxPages: 2 };
    const source = { isolated: true as const, boundTarget: { ...target },
        coverage: { coverage: 'complete' as const, target: { ...target }, fromMs: 1000, throughMs: 2000 },
        readPage: vi.fn(async (after: string | null) => after === null ? first : last),
        readAdmission: vi.fn(async () => admission) };
    const core = createHubSpotSubmissionReader(trusted, source);
    const read = (reader = core) => readNativeSubmission(reader, pin, customer, entries, selection, form, current, { outcome: 'new' });
    return { core, read, lookup, source, retained, trusted: { ...trusted, field }, admission, first, last, values, business, pair };
}

it('reproduces strict rejection with the original marker still in the GET answers', async () => {
    const f = await fixture();
    const original = await f.core.readOriginal(f.lookup);
    expect(original.matches[0]?.entries).toEqual(f.values.map(({ name, value }) => [name, value]));
    expect(await f.read()).toBe('hold');
});

it('reaches strict selected-agent intake after closure with the original GET pages untouched', async () => {
    const f = await fixture();
    const before = structuredClone([f.first, f.last]);
    const reader = createReservedSubmissionReader(f.trusted, f.retained, f.source);
    const receipt = await f.read(reader);
    expect(receipt).toMatchObject({ status: 'accepted', binding: { fields: {
        ...Object.fromEntries(f.business.map(({ name, value }) => [name, value])), mobilephone: '',
    }, optIn: false } });
    expect(f.source.readPage.mock.calls).toEqual([[null], ['next']]);
    expect(f.source.readAdmission).toHaveBeenCalledExactlyOnceWith(f.pair);
    const row = await reader.readOriginal(f.lookup);
    expect(row.matches[0]?.entries).toStrictEqual(f.business.map(({ name, value }) => [name, value]));
    expect([f.first, f.last]).toStrictEqual(before);
});

it.each(['missing', 'duplicate', 'altered', 'reused', 'expired', 'wrong-request', 'wrong-conversion', 'swapped-pin'])(
    'holds %s before independent admission', async fault => {
        const f = await fixture();
        if (fault === 'missing') f.values.splice(2, 1);
        if (fault === 'duplicate') f.values.push({ ...f.values[2]! });
        if (fault === 'altered') f.values[2]!.value = 'c'.repeat(32);
        if (fault === 'reused') f.first.body.results[0]!.values[2]!.value = f.retained.reference;
        if (fault === 'expired') f.retained.expiresAtMs--;
        if (fault === 'wrong-request') f.retained.requestId = 'different';
        if (fault === 'wrong-conversion') f.last.body.results[0]!.conversionId = 'different';
        const reader = createReservedSubmissionReader(f.trusted, f.retained, f.source);
        if (fault === 'swapped-pin') f.retained.reference = f.values[2]!.value = 'c'.repeat(32);
        expect(await f.read(reader)).toBe('hold');
        expect(f.source.readAdmission).not.toHaveBeenCalled();
    });

it.each(['reverse', 'forward', 'ambiguous', 'consent', 'selection', 'target', 'status', 'client', 'missing',
    'changed-page', 'changed-marker', 'changed-reservation'])('holds %s admission conflict', async fault => {
    const f = await fixture();
    const reader = createReservedSubmissionReader(f.trusted, f.retained, f.source);
    f.source.readAdmission.mockImplementationOnce(async () => {
        const a = f.admission;
        if (fault === 'reverse') a.byConversion[0]!.requestId = 'other';
        if (fault === 'forward') a.byRequest[0]!.conversionId = 'other';
        if (fault === 'ambiguous') a.byRequest.push(f.pair);
        if (fault === 'consent') a.optIn = true;
        if (fault === 'selection') a.originalSelection = '{}';
        if (fault === 'target') Object.assign(a.target, { revision: 'other' });
        if (fault === 'status') a.status = 'pending';
        if (fault === 'client') a.source = 'browser';
        if (fault === 'missing') throw new Error('sample@example.test');
        if (fault === 'changed-page') f.values[0]!.value = 'Other';
        if (fault === 'changed-marker') f.values[2]!.value = 'd'.repeat(32);
        if (fault === 'changed-reservation') f.retained.reference = 'd'.repeat(32);
        return a;
    });
    expect(await f.read(reader)).toBe('hold');
    expect(f.source.readAdmission).toHaveBeenCalledOnce();
});

it.each(['firstname', 'synthetic_extra', 'attempt_id', 'submission_attempt_id', 'agent_id'])(
    'preserves %s for strict downstream rejection', async name => {
        const f = await fixture();
        f.values.push({ name, value: 'Alex' });
        const reader = createReservedSubmissionReader(f.trusted, f.retained, f.source);
        const result = await reader.readOriginal(f.lookup);
        expect(result.matches[0]?.entries.at(-1)).toEqual([name, 'Alex']);
        expect(await f.read(reader)).toBe('hold');
    });
