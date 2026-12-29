import { expect, it, vi } from 'vitest';
import { bindConfirmedSelection } from '../bindConfirmedSelection';
import type { DurableClaimTransport } from '../durableClaim';
import { createHubSpotSubmissionReader } from '../hubspotSubmissionReader';
import { readNativeSubmission } from '../nativeSubmission';

vi.mock('server-only', () => ({}));

function fixture() {
    const target = { environment: 'dev-test', account: 'isolated', form: 'agent', revision: 'r1' } as const;
    const requestId = 'exercise-one';
    const conversionId = 'conversion-one';
    const trusted = { target: { ...target }, requestId, fromMs: 1000, throughMs: 2000, maxPages: 3 };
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
    const person = { requestId, customerKey: 'person', contactId: 'customer' };
    const customer = { ...person, currentIdentityRevision: 'i1', identityEvidence: {
        ...person, target, source: 'independent-server', coverage: 'complete', resolution: 'verified-new-native',
        distinctIdentities: 1, conflicts: 0, unresolved: 0, revision: 'i1',
    } };
    const fields = { firstname: 'Sam', lastname: 'Example', email: 'sam@example.test', mobilephone: '',
        vpcs_destination_state: 'co', vpcs_customer_intake_bucket: 'chose_an_agent' };
    const entries = Object.entries(fields);
    const lookup = { requestId, target, submissionKey: conversionId };
    const pin = { ...lookup, originalSelection, customerBinding: JSON.stringify(customer.identityEvidence),
        retainedBinding: JSON.stringify({ identity: target, requestId, regionalOwner, fields, optIn: false }) };
    const evidence = { source: 'independent-server', target: { ...target }, status: 'accepted', coverage: 'complete',
        byRequest: [{ requestId, conversionId }], byConversion: [{ requestId, conversionId }],
        originalSelection, optIn: false };
    const row = { conversionId, submittedAt: 1500, pageUrl: 'https://example.invalid/?agent=other',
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
    const choice = { state: 'CO', area: 'North', alias: 'sample' };
    const resolve = Object.defineProperty(() => binding, 'matchesTarget', {
        value: (env: string, account: string, version: string) =>
            env === 'dev-test' && account === 'isolated' && version === 'v1',
    });
    const submit = () => bindConfirmedSelection(choice, JSON.stringify({ choice, originalSelection }), resolve,
        index, transport, 1000, reader, pin, customer, entries, form, current, { outcome: 'new' });
    return { row, lookup, reader, trusted, first, last, source, evidence, readPage, readAdmission, read, submit, markers, claims };
}

it('reads complete v1 pages, independently verifies the accepted conversion and proposes one assigned Deal', async () => {
    const f = fixture();
    expect(await f.read()).toMatchObject({ status: 'accepted', binding: { optIn: false, fields: { firstname: 'Sam' } } });
    expect(f.readAdmission).toHaveBeenCalledWith({ requestId: 'exercise-one', conversionId: 'conversion-one' });
    expect(f.readPage.mock.calls).toEqual([[null], ['cursor-2']]);
    const result = await f.submit();
    if (result === 'hold') throw new Error('Missing proposal');
    expect(result.initialDeal).toMatchObject({ ownerId: '41001', state: 'CO', stage: 'New Lead' });
    expect(JSON.parse(result.retained).referral).toMatchObject({
        title: 'Sam Example - Boulder, CO', agent: { id: 'agent' }, area: { id: 'city' },
    });
    expect(await f.submit()).toBe('hold');
    expect([f.markers.length, f.claims.length]).toEqual([1, 1]);
});

it('accepts the exact conversion on the final page despite identical answers on the first', async () => {
    const f = fixture();
    f.row.conversionId = 'unrelated';
    f.last.body.results[0]!.conversionId = 'conversion-one';
    expect(await f.read()).toMatchObject({ status: 'accepted' });
});

it('preserves duplicate answer pairs so that the existing planner rejects even equal repeats', async () => {
    const f = fixture();
    f.row.values.push({ name: 'firstname', value: ' Sam ' });
    const original = await f.reader.readOriginal(f.lookup);
    expect(original.matches[0]?.entries).toEqual(f.row.values.map(item => [item.name, item.value]));
    expect(await f.submit()).toBe('hold');
    expect(f.markers).toHaveLength(0);
});

it.each(['browser', 'partial', 'ambiguous request', 'ambiguous conversion', 'wrong request', 'wrong conversion',
    'selection', 'account', 'unisolated', 'wrong bound target', 'changed window', 'production', 'missing consent'])(
    'holds before reading any answers for %s evidence', async fault => {
        const f = fixture();
        const proof = f.evidence;
        switch (fault) {
            case 'browser': proof.source = 'browser'; break;
            case 'partial': proof.coverage = 'partial'; break;
            case 'ambiguous request': proof.byRequest.push({ requestId: 'exercise-one', conversionId: 'other' }); break;
            case 'ambiguous conversion': proof.byConversion.push({ requestId: 'other', conversionId: 'conversion-one' }); break;
            case 'wrong request': proof.byConversion[0]!.requestId = 'other'; break;
            case 'wrong conversion': proof.byRequest[0]!.conversionId = 'other'; break;
            case 'selection': proof.originalSelection = 'null'; break;
            case 'account': Object.assign(proof.target, { account: 'other' }); break;
            case 'unisolated': Object.assign(f.source, { isolated: false }); break;
            case 'wrong bound target': Object.assign(f.source.boundTarget, { form: 'other' }); break;
            case 'changed window': f.trusted.throughMs++; break;
            case 'production': Object.assign(f.source.boundTarget, { environment: 'production' }); break;
            case 'missing consent': Reflect.deleteProperty(proof, 'optIn'); break;
        }
        expect(await f.submit()).toBe('hold');
        expect(f.readPage).not.toHaveBeenCalled();
        expect(f.markers).toHaveLength(0);
    });

it.each(['duplicate late', 'duplicate first', 'missing', 'early', 'late', 'invalid time', 'swapped values',
    'extra field', 'consent', 'changed admission', 'revision', 'form', 'account', 'environment', 'cursor',
    'missing after', 'cursor loop', 'url cursor', 'page limit', 'error', 'sparse', 'getter'])(
    'withholds the claim on %s', async fault => {
        const f = fixture();
        const next = f.first.body.paging.next;
        const getter = vi.fn(() => 'unexpected');
        switch (fault) {
            case 'duplicate late': f.last.body.results.push(structuredClone(f.row)); break;
            case 'duplicate first': f.first.body.results.push(structuredClone(f.row)); break;
            case 'missing': f.row.conversionId = 'unrelated'; break;
            case 'early': f.row.submittedAt = 999; break;
            case 'late': f.row.submittedAt = 2001; break;
            case 'invalid time': f.row.submittedAt = NaN; break;
            case 'swapped values': f.row.values[0]!.value = 'Example'; f.row.values[1]!.value = 'Sam'; break;
            case 'extra field': f.row.values.push({ name: 'owner', value: '41001' }); break;
            case 'consent': f.evidence.optIn = true; break;
            case 'changed admission': f.readPage.mockImplementationOnce(async () => {
                f.evidence.optIn = true;
                return f.first;
            }); break;
            case 'revision': Object.assign(f.last.target, { revision: 'r2' }); break;
            case 'form': Object.assign(f.last.target, { form: 'lender' }); break;
            case 'account': Object.assign(f.last.target, { account: 'other' }); break;
            case 'environment': Object.assign(f.last.target, { environment: 'production' }); break;
            case 'cursor': f.last.after = 'swapped'; break;
            case 'missing after': Reflect.deleteProperty(next, 'after'); break;
            case 'cursor loop': Object.assign(f.last.body, { paging: { next } }); break;
            case 'url cursor': next.after = next.link; break;
            case 'page limit': f.readPage.mockImplementation(async after => ({ target: f.first.target, after,
                body: { results: [], paging: { next: { after: (after ?? 'a') + '-next' } } } })); break;
            case 'error': f.readPage.mockRejectedValueOnce(new Error('provider unavailable')); break;
            case 'sparse': Reflect.deleteProperty(f.row.values, 0); break;
            case 'getter': Object.defineProperty(f.row.values[0]!, 'value', { get: getter }); break;
        }
        expect(await f.submit()).toBe('hold');
        expect(getter).not.toHaveBeenCalled();
        expect([f.markers.length, f.claims.length]).toEqual([0, 0]);
        expect(f.readPage.mock.calls.length).toBeLessThanOrEqual(3);
    });
