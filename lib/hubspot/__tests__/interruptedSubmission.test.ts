import { expect, it, vi } from 'vitest';
import { claimNativeAgent, type AttemptCustody, type DurableClaimTransport } from '../durableClaim';
import type { NativeSubmissionReader } from '../nativeSubmission';
import { reconcileInterruptedSubmission } from '../interruptedSubmission';

vi.mock('server-only', () => ({}));

const index = {
    environment: 'offline', account: 'sample', objectType: 'sample_claim',
    requestProperty: 'sample_request', evidenceProperty: 'sample_original', revision: 'v1',
};
const attestation = {
    ...index, purpose: 'dedicated-request-claims', unique: true, writable: true, immutable: true,
} as const;

function memoryCustody(): AttemptCustody {
    const markers = new Map<string, string>();
    return {
        async readMarker(key) {
            const saved = markers.get(key);
            return { coverage: 'complete', records: saved ? [saved] : [] };
        },
        async createOnce(key, evidence) {
            if (markers.has(key)) return null;
            markers.set(key, evidence);
            return evidence;
        },
    };
}

async function fixture(stage: 'marker' | 'claim' | 'committed') {
    const custody = memoryCustody();
    const scope = { requestId: 'sample-request', state: 'CO' };
    const target = { environment: 'offline', account: 'sample', form: 'sample-form', revision: 'v1' };
    const area = { areaId: 'transaction', city: 'Boulder' };
    const selection = {
        ...scope, verified: true, identity: target, assignmentRevision: 'a1', directoryVersion: 'd1',
        binding: { contact: 'agent', areaId: 'coverage' }, transaction: area,
    } as const;
    const form = { ...scope, verified: true, service: 'agent', bucket: 'chose_an_agent', observed: target } as const;
    const current = {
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
    const pin = {
        submissionKey: 'native-one', requestId: scope.requestId, target, originalSelection: JSON.stringify(selection),
        customerBinding: JSON.stringify(identityEvidence),
        retainedBinding: JSON.stringify({ identity: target, requestId: scope.requestId, fields, optIn: null }),
    };
    const row = {
        requestId: scope.requestId, submissionKey: 'native-one', target: { ...target }, status: 'accepted',
        originalSelection: pin.originalSelection, optIn: null, entries: Object.entries(fields) as [string, string][],
    } as const;
    const readOriginal = vi.fn<NativeSubmissionReader['readOriginal']>(async () => ({
        source: 'native-submission', coverage: 'complete', matches: [row],
    }));
    let stored: string | null = null;
    const inspect = vi.fn<DurableClaimTransport['inspect']>(async () => ({ ...attestation }));
    const create = vi.fn<DurableClaimTransport['create']>(async (_, evidence) => {
        if (stored !== null) return null;
        stored = evidence;
        return evidence;
    });
    const read = vi.fn<DurableClaimTransport['read']>(async lookup =>
        ({ ...lookup, coverage: 'complete', records: stored === null ? [] : [stored] }));
    const run = (config: typeof index | null = index) => claimNativeAgent(config, { custody, inspect, create, read },
        5000, { readOriginal }, pin, customer, Object.entries(fields), selection, form, current, { outcome: 'new' });
    if (stage === 'marker') {
        const insert = custody.createOnce;
        custody.createOnce = async (...args) => { await insert(...args); throw new Error('interrupted'); };
    }
    const first = await run();
    if (stage === 'marker') expect(first).toBe('hold');
    else expect(first).toMatchObject({ kind: 'propose-first-write' });
    const commits = new Map();
    if (stage === 'committed' && first !== 'hold') {
        // The independent receipt survives loss of the worker's acknowledgment.
        const loseReply = async () => {
            const { holderId } = JSON.parse(stored!).claim;
            commits.set(scope.requestId, {
                source: 'independent-commit', status: 'committed', requestId: scope.requestId, holderId,
                originalSelection: first.originalSelection, customerBinding: first.customerBinding, retained: first.retained,
            });
            throw new Error('lost response');
        };
        await expect(loseReply()).rejects.toThrow('lost response');
    }
    // A fresh invocation of the original path cannot adopt the previous holder.
    expect(await run()).toBe('hold');
    expect(create).toHaveBeenCalledTimes(stage === 'marker' ? 0 : 1);

    const requestId = scope.requestId;
    const occupied = await custody.readMarker(requestId);
    const evidence = occupied.records[0]!;
    const winner = JSON.parse(evidence).claim;
    const base = { source: 'independent-server', coverage: 'complete', requestId, evidence } as const;
    const original = { index, native: pin, current, customer };
    const claim = await read({ index, requestId });
    const reader = { readOriginal };
    type Args = Parameters<typeof reconcileInterruptedSubmission>;
    const settled: Args[1] = { custody: occupied, claim, outcome: {
        ...base, status: 'settled-no-effect', claim: stage === 'marker' ? 'absent' : 'recorded', deals: [],
    } };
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
        deals: [{ requestId, dealId: 'deal-one', service: 'agent', owner: 'regional-admin',
            title: 'Alex Example - Boulder, CO', pipeline: 'Customer transactions',
            stage: 'New Lead', agentStatus: 'Pending', state: 'CO' }],
        links,
    };
    const commit = commits.get(requestId);
    const completed: Args[1] = { custody: occupied, claim, outcome: {
        ...base, status: 'committed', commit, observed, expected: {
            ...customer, dealId: 'deal-one', ownerByRegion: { BETH: 'regional-admin' },
            original: { retainedBinding: pin.retainedBinding, target, assignmentRevision: 'a1', agentId: 'agent',
                state: 'CO', region: 'BETH', areaId: 'transaction', city: 'Boulder', title: 'Alex Example - Boulder, CO' },
        },
    } };
    const resolution = stage === 'committed' ? completed : settled;
    // Synthetic one-winner response only. The provider must enforce this across processes.
    let spent = false;
    const take = vi.fn<Args[3]>(async request => {
        if (spent || stage === 'committed' || request.evidence !== evidence || request.requestId !== requestId) return null;
        spent = true;
        return { ...request, status: 'exclusive' };
    });
    const recover = () => reconcileInterruptedSubmission(original, resolution, reader, take);
    return { recover, take, original, resolution, winner, observed, commit, row, create, custody, evidence, requestId };
}

it.each(['marker', 'claim'] as const)('proposes only one settled completion after %s interruption', async stage => {
    const f = await fixture(stage);
    const results = await Promise.all([f.recover(), f.recover()]);
    expect(results.filter(value => value !== 'hold')).toEqual([
        { kind: 'propose-completion', requestId: f.requestId, winner: f.winner },
    ]);
    expect(await f.recover()).toBe('hold');
    expect(await f.custody.readMarker(f.requestId)).toEqual({ coverage: 'complete', records: [f.evidence] });
    expect(f.create).toHaveBeenCalledTimes(stage === 'marker' ? 0 : 1);
});

it('reconciles a lost response after commit from independent typed readback only', async () => {
    const f = await fixture('committed');
    expect(await f.recover()).toBe('verified');
    expect(await f.recover()).toBe('verified');
    expect(f.take).not.toHaveBeenCalled();
    expect(f.create).toHaveBeenCalledOnce();
});

it.each(['holder', 'reverse', 'owner', 'stage', 'customer', 'duplicate'])('holds conflicting %s after commit', async fault => {
    const f = await fixture('committed');
    if (fault === 'holder') f.commit.holderId = 'other';
    if (fault === 'reverse') f.observed.links.pop();
    if (fault === 'owner') f.observed.deals[0]!.owner = 'other';
    if (fault === 'stage') f.observed.deals[0]!.stage = 'other';
    if (fault === 'customer') f.observed.customers[0]!.contactId = 'other';
    if (fault === 'duplicate') f.observed.deals.push(f.observed.deals[0]!);
    expect(await f.recover()).toBe('hold');
    expect(f.take).not.toHaveBeenCalled();
});

it.each(['uncertain', 'missing', 'partial', 'conflict', 'stale', 'changed', 'native', 'identity',
    'key', 'ambiguous', 'deal', 'prior', 'pending'])('holds %s before requesting authority', async fault => {
    const f = await fixture('marker');
    const { outcome, custody, claim } = f.resolution;
    if (fault === 'uncertain') Object.assign(outcome, { status: 'uncertain' });
    if (fault === 'missing') Reflect.deleteProperty(outcome, 'status');
    if (fault === 'partial') Object.assign(claim, { coverage: 'partial' });
    if (fault === 'conflict') Object.assign(claim, { records: ['other'] });
    if (fault === 'stale') Object.assign(f.original.current.assignment, { revision: 'a2' });
    if (fault === 'changed') f.row.entries[0]![1] = 'Other';
    if (fault === 'native') f.original.native.submissionKey = 'other';
    if (fault === 'identity') f.original.customer.currentIdentityRevision = 'other';
    if (fault === 'key') Object.assign(outcome, { requestId: 'other' });
    if (fault === 'ambiguous') Object.assign(custody, { records: [f.evidence, f.evidence] });
    if (fault === 'deal') Object.assign(outcome, { deals: ['unresolved'] });
    if (fault === 'pending') Object.assign(f.resolution, { pending: true });
    if (fault === 'prior') Object.assign(outcome, { claim: 'recorded' });
    expect(await f.recover()).toBe('hold');
    expect(f.take).not.toHaveBeenCalled();
});

it.each(['lost', 'replayed', 'drift'])('withholds a %s exclusive response', async fault => {
    const f = await fixture('claim');
    const grant = f.take.getMockImplementation()!;
    f.take.mockImplementationOnce(async request => {
        const reply = await grant(request);
        if (fault === 'lost') throw new Error('unknown');
        if (fault === 'replayed' && reply) return { ...reply, invocation: 'prior' };
        Object.assign(f.original.current.assignment, { status: 'ineligible' });
        return reply;
    });
    expect(await f.recover()).toBe('hold');
    expect(await f.recover()).toBe('hold');
});
