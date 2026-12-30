import { expect, it, vi } from 'vitest';
import { createHubSpotClaimLookup, type ClaimLookupGet } from '../hubspotClaimLookup';
import { reconcileInterruptedSubmission } from '../interruptedSubmission';
import { planSelectedAgentForm } from '../selectedAgentForm';
import type { NativeSubmissionReader } from '../nativeSubmission';

vi.mock('server-only', () => ({}));

function fixture() {
    const index = {
        environment: 'dev-test', account: 'sample', objectType: '2-999',
        requestProperty: 'sample_request', evidenceProperty: 'sample_original', revision: 'schema1',
    };
    // Same synthetic committed journey as interruptedSubmission, starting after loss of acknowledgment.
    const scope = { requestId: 'sample-request', state: 'CO' } as const;
    const target = { environment: 'dev-test', account: 'sample', form: 'sample-form', revision: 'v1' };
    const area = { areaId: 'transaction', city: 'Boulder' };
    const owner = { ...scope, environment: 'dev-test', account: 'sample',
        purpose: 'colorado-stand-in', region: 'BETH' } as const;
    const selection = {
        regionalOwner: { ...owner, ownerId: '999' },
        ...scope, verified: true, identity: target, assignmentRevision: 'a1', directoryVersion: 'd1',
        binding: { contact: 'agent', areaId: 'coverage' }, transaction: area,
    } as const;
    const form = { ...scope, verified: true, service: 'agent', bucket: 'chose_an_agent', observed: target } as const;
    const current = {
        ownerEvidence: { ...owner, source: 'independent-server', coverage: 'complete',
            matches: [{ ownerId: '999', active: true, assignable: true }] },
        ...scope, verified: true, service: 'agent', coverageAreaId: 'coverage', directoryVersion: 'd1',
        assignment: { ...scope, agentId: 'agent', revision: 'a1', status: 'eligible' },
        area: { ...scope, ...area, verified: true },
    } as const;
    const person = { requestId: scope.requestId, customerKey: 'person', contactId: 'customer' };
    const identityEvidence = {
        ...person, target, source: 'independent-server', coverage: 'complete', resolution: 'verified-existing',
        revision: 'i1', distinctIdentities: 1, unresolved: 0, conflicts: 0,
    };
    const customer = { ...person, currentIdentityRevision: 'i1', identityEvidence };
    const fields = {
        firstname: 'Alex', lastname: 'Example', email: 'alex@example.test', mobilephone: '',
        vpcs_destination_state: 'co', vpcs_customer_intake_bucket: 'chose_an_agent',
    };
    const plan = planSelectedAgentForm(Object.entries(fields), selection, form, current, { outcome: 'new' });
    if (plan.kind !== 'plan') throw new Error('synthetic fixture invalid');
    const pin = {
        submissionKey: 'native-one', requestId: scope.requestId, target, originalSelection: JSON.stringify(selection),
        customerBinding: JSON.stringify(identityEvidence),
        retainedBinding: JSON.stringify(plan.binding),
    };
    const row = {
        requestId: scope.requestId, submissionKey: 'native-one', target: { ...target }, status: 'accepted',
        originalSelection: pin.originalSelection, optIn: null, entries: Object.entries(fields) as [string, string][],
    } as const;
    const readOriginal = vi.fn<NativeSubmissionReader['readOriginal']>(async () => ({
        source: 'native-submission', coverage: 'complete', matches: [row],
    }));
    const { requestId } = scope;
    const lookup = { index, requestId };
    const winner = { holderId: 'prior', originalSelection: pin.originalSelection,
        customerBinding: pin.customerBinding, retained: JSON.stringify(plan) };
    const evidence = JSON.stringify({ index, native: pin, claim: winner });
    const occupied = { coverage: 'complete', records: [evidence] } as const;
    const metadata = { ...index, purpose: 'dedicated-request-claims', unique: true, writable: true, immutable: true } as const;
    const url = 'https://api.hubapi.com/crm/v3/objects/2-999/sample-request?idProperty=sample_request&properties=sample_request%2Csample_original%2Cintake_row_key';
    const body = { id: '123', archived: false, properties: {
        sample_request: requestId, sample_original: evidence, intake_row_key: 'c-' + requestId, hs_object_id: '123',
    } };
    const response = { status: 200, redirected: false, url, headers: new Headers({'content-type': 'application/json'}),
        json: async () => body };
    const receipt = { ...lookup, coverage: 'complete', consistency: 'strong' } as const;
    const get = vi.fn<ClaimLookupGet['get']>(async () => ({ response, receipt }));
    const reader: ClaimLookupGet = {
        isolated: true, authenticated: true, boundIndex: { ...index }, get,
        inspect: async () => metadata, readMarker: async key => {
            expect(key).toBe(requestId);
            return occupied;
        },
    };
    const read = createHubSpotClaimLookup(lookup, reader);
    async function recover() {
        const claim = await read(lookup);
        const base = { source: 'independent-server', coverage: 'complete', requestId, evidence } as const;
        const commit = { ...winner, source: 'independent-commit', status: 'committed', requestId } as const;
        type Args = Parameters<typeof reconcileInterruptedSubmission>;
        const deal = ['deal', 'deal-one'];
        const links = [
            { to: ['contact', 'customer'], role: 'customer', reverse: 'customer-referral' },
            { to: ['contact', 'agent'], role: 'assigned-agent', reverse: 'assigned-referral' },
            { to: ['area', 'transaction'], role: 'transaction-area', reverse: 'transaction-referral' },
        ].flatMap(({ to, role, reverse }) => [
            { requestId, from: deal, role, to }, { requestId, from: to, role: reverse, to: deal },
        ]);
        const observed = {
            source: 'independent-readback', target, requestId, assignmentRevision: 'a1',
            coverage: { customers: 'complete', deals: 'complete', forward: 'complete', reverse: 'complete' },
            customers: [{ stableKey: 'person', contactId: 'customer' }],
            deals: [{ requestId, dealId: 'deal-one', service: 'agent', owner: '999',
                title: 'Alex Example - Boulder, CO', pipeline: 'Customer transactions',
                stage: 'New Lead', agentStatus: 'Pending', state: 'CO' }],
            links,
        };
        const completed: Args[1] = { custody: occupied, claim, outcome: {
            ...base, status: 'committed', commit, observed, expected: {
                ...customer, dealId: 'deal-one', ownerByRegion: { BETH: '999' },
                original: { retainedBinding: pin.retainedBinding, target, assignmentRevision: 'a1', agentId: 'agent',
                    state: 'CO', region: 'BETH', areaId: 'transaction', city: 'Boulder', title: 'Alex Example - Boulder, CO' },
            },
        } };
        const take = vi.fn<Args[3]>(async () => null);
        const result = await reconcileInterruptedSubmission({ index, native: pin, current, customer },
            completed, { readOriginal }, take);
        expect(take).not.toHaveBeenCalled();
        return result;
    }
    return { recover, get, lookup, reader, response, body, read, metadata, receipt, occupied, url };
}

it('reconciles the committed interruption twice with no grant', async () => {
    const f = fixture();
    expect(await f.recover()).toBe('verified');
    expect(await f.recover()).toBe('verified');
    expect(f.get).toHaveBeenCalledTimes(2);
    expect(f.get).toHaveBeenCalledWith(f.lookup, f.url, { method: 'GET', redirect: 'error', cache: 'no-store' });
    expect(f.get.mock.calls[0]!.every(Object.isFrozen)).toBe(true);
    expect(Object.isFrozen(f.get.mock.calls[0]![0].index)).toBe(true);
});

it('rejects invalid server pins and drift before any GET', async () => {
    const f = fixture();
    for (const change of [{ environment: 'prod' }, { objectType: 'deals' }, { requestProperty: 'sample_original' }, { evidenceProperty: 'intake_row_key' }]) {
        expect(() => createHubSpotClaimLookup({ ...f.lookup, index: { ...f.lookup.index, ...change } }, f.reader)).toThrow();
    }
    await expect(f.read({ ...f.lookup, requestId: 'other' })).rejects.toThrow();
    for (const [subject, change] of [
        ['reader', { authenticated: false }], ['reader', { isolated: false }],
        ['reader', { boundIndex: { ...f.lookup.index, account: 'other' } }],
        ['metadata', { unique: false }], ['metadata', { revision: 'other' }], ['metadata', { immutable: false }],
        ['occupied', { coverage: 'partial' }], ['occupied', { records: [] }],
        ['occupied', { records: ['a', 'b'] }], ['occupied', { records: ['{}'] }],
    ] as const) {
        const x = fixture();
        Object.assign(x[subject], change);
        await expect(x.read(x.lookup)).rejects.toThrow('Claim lookup uncertain');
        expect(x.get).not.toHaveBeenCalled();
    }
    expect(f.get).not.toHaveBeenCalled();
});

it('never converts ambiguous reads into absence or retries', async () => {
    for (const [subject, change] of [
        ['response', { status: 404 }], ['response', { status: 207 }], ['response', { redirected: true }],
        ['response', { url: 'other' }], ['response', { json: async () => { throw new Error('lost'); } }],
        ['receipt', { coverage: 'partial' }], ['receipt', { consistency: 'eventual' }],
        ['receipt', { requestId: 'other' }], ['receipt', { index: { account: 'other' } }],
        ['body', { archived: true }], ['body', { id: '456' }], ['body', { errors: [] }],
        ['properties', { intake_row_key: 'm-sample-request' }], ['properties', { intake_row_key: 'c-other' }],
        ['properties', { sample_request: 'other' }], ['properties', { sample_original: 'changed' }],
    ] as const) {
        const x = fixture();
        Object.assign(subject === 'properties' ? x.body.properties : x[subject], change);
        await expect(x.read(x.lookup)).rejects.toThrow('Claim lookup uncertain');
        expect(x.get).toHaveBeenCalledOnce();
    }
});

it('holds when the scope changes during decoding', async () => {
    const f = fixture();
    f.response.json = async () => { f.lookup.index.account = 'other'; return f.body; };
    await expect(f.read(f.lookup)).rejects.toThrow('Claim lookup uncertain');
});

it('rejects identical marker and remote bytes for a different request, account or inconsistent binding', async () => {
    for (const field of ['requestId', 'account', 'customerBinding']) {
        const f = fixture();
        const saved = JSON.parse(f.occupied.records[0]);
        const subject = field === 'account' ? saved.native.target : saved.native;
        subject[field] = 'other';
        const evidence = JSON.stringify(saved);
        Object.assign(f.occupied, { records: [evidence] });
        f.body.properties.sample_original = evidence;
        await expect(f.read(f.lookup)).rejects.toThrow('Claim lookup uncertain');
        expect(f.get).not.toHaveBeenCalled();
    }
});
