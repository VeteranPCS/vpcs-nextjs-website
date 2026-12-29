import { describe, expect, it, vi } from 'vitest';
import { claimSelectedAgent, type SelectedAgentClaim, type SelectedAgentClaimStore } from '../claimSelectedAgent';
import { planSelectedAgentForm } from '../selectedAgentForm';

vi.mock('server-only', () => ({}));

const requestId = 'sample-request';
const scope = { requestId, state: 'CO' };
const identity = { environment: 'offline', account: 'sample', form: 'agent-form', revision: 'f1' };
const originalSelection = {
    ...scope, identity: { ...identity }, verified: true, assignmentRevision: 'r1', directoryVersion: 'directory-v1',
    binding: { contact: 'sample-agent', areaId: 'coverage' }, transaction: { areaId: 'boulder', city: 'Boulder' },
};
const resolved = {
    requestId, customerKey: 'customer', contactId: 'contact', currentIdentityRevision: 'resolution-v2',
    identityEvidence: {
        source: 'independent-server', coverage: 'complete', resolution: 'verified-existing',
        revision: 'resolution-v2', distinctIdentities: 1, unresolved: 0, conflicts: 0,
        requestId, target: { ...identity }, customerKey: 'customer', contactId: 'contact',
    },
};
const customerBinding = JSON.stringify(resolved.identityEvidence);
const accepted = {
    customerBinding,
    originalSelection: JSON.stringify(originalSelection),
    source: 'independent-server', status: 'accepted', matches: 1,
    binding: {
        requestId, identity: { ...identity }, optIn: null,
        fields: { firstname: 'Alex', lastname: 'Example', email: 'sample@example.test', mobilephone: '',
            vpcs_destination_state: 'co', vpcs_customer_intake_bucket: 'chose_an_agent' },
    },
} as const;
type Input = Parameters<typeof planSelectedAgentForm>;

function input(agent = 'sample-agent', version = 'directory-v1', customer = 'sample@example.test'): Input {
    const assignment = { ...scope, agentId: agent, revision: 'r1', status: 'eligible' } as const;
    const transaction = { areaId: 'boulder', city: 'Boulder' };
    return [
        [
            ['firstname', 'Alex'], ['lastname', 'Example'], ['email', customer],
            ['vpcs_destination_state', 'co'], ['vpcs_customer_intake_bucket', 'chose_an_agent'],
        ],
        {
            ...scope, identity: { ...identity }, verified: true, assignmentRevision: assignment.revision,
            directoryVersion: version, binding: { contact: agent, areaId: 'coverage' }, transaction,
        },
        {
            ...scope, verified: true, service: 'agent', bucket: 'chose_an_agent', observed: { ...identity },
        },
        {
            ...scope, verified: true, service: 'agent', directoryVersion: version, coverageAreaId: 'coverage',
            assignment, area: { ...scope, ...transaction, verified: true },
        },
        { outcome: 'new' },
    ];
}

type Rows = Map<string, SelectedAgentClaim>;
function provider(rows: Rows): SelectedAgentClaimStore {
    return {
        async createIfAbsent(key, claim) {
            await Promise.resolve();
            // One synchronous critical section across all providers sharing these rows.
            if (rows.has(key)) return { status: 'exists' };
            rows.set(key, claim);
            return { status: 'created', requestId: key, claim: { ...claim } };
        },
    };
}

describe('one first proposal per selected agent request', () => {
    it('allows a single concurrent winner and holds after restart with immutable original evidence', async () => {
        const rows: Rows = new Map();
        const original = input();
        const plan = planSelectedAgentForm(...original);
        const calls = Array.from({ length: 8 }, () => claimSelectedAgent(provider(rows), 1000, accepted, resolved, ...original));
        const results = await Promise.all(calls);
        const proposal = results.find(result => result !== 'hold');
        expect(results.filter(result => result === 'hold')).toHaveLength(7);
        expect(proposal).toEqual({
            initialDeal: { pipeline: 'Customer transactions', stage: 'New Lead', agentStatus: 'Pending', state: 'CO' },
            kind: 'propose-first-write', customerBinding, originalSelection: JSON.stringify(original[1]), retained: JSON.stringify(plan),
        });
        expect(Object.isFrozen(proposal)).toBe(true);
        expect(Object.isFrozen(proposal?.initialDeal)).toBe(true);
        expect([...rows.keys()]).toEqual([requestId]);
        const saved = rows.get(requestId);
        expect(saved).toMatchObject({ customerBinding, originalSelection: JSON.stringify(original[1]), retained: JSON.stringify(plan) });
        expect(Object.isFrozen(saved)).toBe(true);
        expect(saved).not.toHaveProperty('initialDeal');
        original[1].binding.contact = 'replacement';
        expect(saved?.originalSelection).toEqual(JSON.stringify(input()[1]));
        expect(await claimSelectedAgent(provider(rows), 1000, accepted, resolved, ...input())).toBe('hold');
        expect(rows.get(requestId)).toBe(saved);
    });

    it('uses the verified transaction state for a second destination and never reissues the intent', async () => {
        const [, selection, form, current, evidence] = input();
        if (!current?.area) throw new Error('Missing current Area');
        const state = 'AZ';
        const transaction = { areaId: 'tucson', city: 'Tucson' };
        const fields = { ...accepted.binding.fields, vpcs_destination_state: 'az' };
        const receipt = {
            ...accepted, binding: { ...accepted.binding, fields },
            originalSelection: JSON.stringify({ ...originalSelection, state, transaction }),
        };
        const store = provider(new Map());
        const submit = () => claimSelectedAgent(store, 1000, receipt, resolved, Object.entries(fields),
            { ...selection, state, transaction }, { ...form, state }, {
                ...current, state, assignment: { ...current.assignment, state },
                area: { ...scope, state, verified: true, ...transaction },
            }, evidence);
        expect(await submit()).toMatchObject({
            kind: 'propose-first-write',
            initialDeal: { pipeline: 'Customer transactions', stage: 'New Lead', agentStatus: 'Pending', state: 'AZ' },
        });
        expect(await submit()).toBe('hold');
    });

    it('never proposes or reserves with missing, stale or state-only transaction evidence', async () => {
        const store = { createIfAbsent: vi.fn(provider(new Map()).createIfAbsent) };
        const args = input();
        if (!args[3]?.area) throw new Error('Missing current Area');
        args[3].area.state = 'AZ';
        expect(await claimSelectedAgent(store, 1000, accepted, resolved, ...args)).toBe('hold');
        args[3].area = null;
        expect(await claimSelectedAgent(store, 1000, accepted, resolved, ...args)).toBe('hold');
        const missing = input();
        Reflect.deleteProperty(missing[1], 'state');
        expect(await claimSelectedAgent(store, 1000, accepted, resolved, ...missing)).toBe('hold');
        expect(store.createIfAbsent).not.toHaveBeenCalled();
    });

    it('never partitions a request by agent, directory, coverage, or customer', async () => {
        const rows: Rows = new Map();
        const changedCoverage = input();
        changedCoverage[1].binding.areaId = 'other-coverage';
        if (!changedCoverage[3]) throw new Error('Expected current evidence');
        changedCoverage[3].coverageAreaId = 'other-coverage';
        const variants = [
            input('other-agent'), input(undefined, 'directory-v2'), changedCoverage,
            input(undefined, undefined, 'other@example.test'),
        ];
        expect(await claimSelectedAgent(provider(rows), 1000, accepted, resolved, ...input())).not.toBe('hold');
        for (const variant of variants) {
            expect(planSelectedAgentForm(...variant).kind).toBe('plan');
            expect(await claimSelectedAgent(provider(rows), 1000, accepted, resolved, ...variant)).toBe('hold');
        }
        expect([...rows.keys()]).toEqual([requestId]);
    });

    it('rejects a saved winning receipt even for identical values', async () => {
        const rows: Rows = new Map();
        await claimSelectedAgent(provider(rows), 1000, accepted, resolved, ...input());
        const saved = rows.get(requestId);
        if (!saved) throw new Error('Expected a stored claim');
        const replay: SelectedAgentClaimStore = {
            async createIfAbsent() { return { status: 'created', requestId, claim: saved }; },
        };
        expect(await claimSelectedAgent(replay, 1000, accepted, resolved, ...input())).toBe('hold');
    });

    it.each(['requestId', 'holderId', 'originalSelection', 'retained', 'customerBinding', 'ambiguous', 'hidden uncertainty'] as const)(
        'rejects a mismatched or uncertain insert receipt for %s', async field => {
            const store: SelectedAgentClaimStore = {
                async createIfAbsent(key, claim) {
                    const result = { status: 'created', requestId: key, claim: { ...claim } } as const;
                    if (field === 'requestId') return { ...result, requestId: 'other' };
                    if (field === 'hidden uncertainty') {
                        return Object.defineProperty(result, 'pending', { value: true });
                    }
                    if (field === 'ambiguous') return { ...result, pending: true };
                    return { ...result, claim: { ...claim, [field]: 'other' } };
                },
            };
            expect(await claimSelectedAgent(store, 1000, accepted, resolved, ...input())).toBe('hold');
        });

    it.each(['crash', 'uncertain'])('holds through a post-insert %s and restart', async outcome => {
        const rows: Rows = new Map();
        const store: SelectedAgentClaimStore = {
            async createIfAbsent(key, claim) {
                await provider(rows).createIfAbsent(key, claim);
                if (outcome === 'crash') throw new Error('Lost response');
                return { status: 'uncertain' };
            },
        };
        expect(await claimSelectedAgent(store, 1000, accepted, resolved, ...input())).toBe('hold');
        expect(await claimSelectedAgent(provider(rows), 1000, accepted, resolved, ...input())).toBe('hold');
        expect(rows.size).toBe(1);
    });

    it('does not start an insert when validation exhausts the deadline', async () => {
        const clock = vi.spyOn(performance, 'now').mockReturnValueOnce(0).mockReturnValue(5);
        try {
            const store = { createIfAbsent: vi.fn(provider(new Map()).createIfAbsent) };
            expect(await claimSelectedAgent(store, 5, accepted, resolved, ...input())).toBe('hold');
            expect(store.createIfAbsent).not.toHaveBeenCalled();
        } finally {
            clock.mockRestore();
        }
    });

    it.each(['provider', 'microtask', 'caller', 'receipt verification'])(
        'holds when %s consumes the budget before the timer can run', async phase => {
            // Advance only the monotonic clock. No timer callbacks are delivered.
            vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
            let now = 0;
            const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
            try {
                const rows: Rows = new Map();
                const store: SelectedAgentClaimStore = {
                    async createIfAbsent(key, claim) {
                        rows.set(key, claim);
                        if (phase === 'provider') now = 31;
                        if (phase === 'microtask') {
                            await Promise.resolve();
                            now = 32;
                        }
                        // The post-wait check is timely, but verification finishes at the deadline.
                        if (phase === 'receipt verification') clock.mockReturnValueOnce(0).mockReturnValue(5);
                        return { status: 'created', requestId: key, claim };
                    },
                };
                const pending = claimSelectedAgent(store, 5, accepted, resolved, ...input());
                if (phase === 'caller') now = 33;
                expect(await pending).toBe('hold');
                expect(vi.getTimerCount()).toBe(0);
                expect(rows.size).toBe(1);
                expect(await claimSelectedAgent(provider(rows), 5, accepted, resolved, ...input())).toBe('hold');
            } finally {
                clock.mockRestore();
                vi.useRealTimers();
            }
        });

    it('holds on timeout even when the insert completes late', async () => {
        vi.useFakeTimers();
        try {
            const rows: Rows = new Map();
            const store: SelectedAgentClaimStore = {
                async createIfAbsent(key, claim) {
                    await new Promise(resolve => setTimeout(resolve, 50));
                    return provider(rows).createIfAbsent(key, claim);
                },
            };
            const pending = claimSelectedAgent(store, 20, accepted, resolved, ...input());
            await vi.advanceTimersByTimeAsync(20);
            expect(await pending).toBe('hold');
            await vi.advanceTimersByTimeAsync(30);
            expect(rows.size).toBe(1);
            expect(await claimSelectedAgent(provider(rows), 20, accepted, resolved, ...input())).toBe('hold');
        } finally {
            vi.useRealTimers();
        }
    });

    it('holds a changed submission while retaining the original selection and plan across restart', async () => {
        const rows: Rows = new Map();
        const args = input();
        const pending = claimSelectedAgent(provider(rows), 1000, accepted, resolved, ...args);
        args[1].directoryVersion = 'directory-v2';
        if (!args[3]) throw new Error('Expected current evidence');
        args[3].directoryVersion = 'directory-v2';
        expect(await pending).toBe('hold');
        expect(rows.get(requestId)?.originalSelection).toBe(JSON.stringify(input()[1]));
        expect(await claimSelectedAgent(provider(rows), 1000, accepted, resolved, ...args)).toBe('hold');
    });

    it('rejects stale selections, conflicting evidence, retries and uncertain attempts before claiming', async () => {
        const args = input();
        const plan = planSelectedAgentForm(...args);
        if (plan.kind !== 'plan') throw new Error('Expected a synthetic plan');
        const store = { createIfAbsent: vi.fn(provider(new Map()).createIfAbsent) };
        const stale = input();
        stale[1].assignmentRevision = 'old';
        expect(await claimSelectedAgent(store, 1000, accepted, resolved, ...stale)).toBe('hold');
        for (const outcome of ['no-write', 'unknown', 'timeout', 'committed'] as const) {
            args[4] = {
                outcome, originalSelection: JSON.stringify(args[1]),
                binding: plan.binding, request: plan.request, attempt: 1,
            };
            expect(await claimSelectedAgent(store, 1000, accepted, resolved, ...args)).toBe('hold');
        }
        args[4] = {
            outcome: 'no-write', originalSelection: '{}', binding: plan.binding, request: plan.request, attempt: 1,
        };
        expect(await claimSelectedAgent(store, 1000, accepted, resolved, ...args)).toBe('hold');
        expect(store.createIfAbsent).not.toHaveBeenCalled();
    });
});

it('holds a later phone for the same customer before touching the store without a receipt', async () => {
    const args = input();
    if (!Array.isArray(args[0])) throw new Error('Missing native fields');
    args[0].push(['mobilephone', '2025550100']);
    expect(planSelectedAgentForm(...args).kind).toBe('plan');
    const store = { createIfAbsent: vi.fn(provider(new Map()).createIfAbsent) };
    const result = await claimSelectedAgent(store, 1000, undefined, resolved, ...args);
    expect(await claimSelectedAgent(store, 1000, accepted, resolved, ...args)).toBe('hold');
    expect.soft(result).toBe('hold');
    expect(store.createIfAbsent).not.toHaveBeenCalled();
});

it('holds incomplete, ambiguous, unconfirmed or substituted acceptance before reservation', async () => {
    const store = { createIfAbsent: vi.fn(provider(new Map()).createIfAbsent) };
    const { binding } = accepted;
    const variants: unknown[] = [
        null, {}, { ...accepted, source: 'browser' }, { ...accepted, status: 'pending' },
        { ...accepted, matches: 2 }, { ...accepted, conflicting: true },
        ...[{ requestId: 'other' }, { optIn: false }, { fields: {} },
            ...Object.keys(identity).map(key => ({ identity: { ...identity, [key]: 'other' } })),
            ...Object.keys(binding.fields).map(key => ({ fields: { ...binding.fields, [key]: 'other' } })),
        ].map(patch => ({ ...accepted, binding: { ...binding, ...patch } })),
    ];
    for (const value of variants) {
        expect(await claimSelectedAgent(store, 1000, value as typeof accepted, resolved, ...input())).toBe('hold');
    }
    expect(store.createIfAbsent).not.toHaveBeenCalled();
});

it('compares normalized values and holds if receipt evidence changes during reservation', async () => {
    const args = input(undefined, undefined, ' SAMPLE@example.test ');
    expect(await claimSelectedAgent(provider(new Map()), 1000, accepted, resolved, ...args)).not.toBe('hold');
    const receipt = structuredClone(accepted);
    const pending = claimSelectedAgent(provider(new Map()), 1000, receipt, resolved, ...args);
    Object.assign(receipt.binding, { requestId: 'replacement' });
    expect(await pending).toBe('hold');
});

describe('plain receipt evidence', () => {
    it.each(['hidden', 'nested', 'symbol', 'accessor', 'inherited', 'nonenumerable'] as const)(
        'holds %s evidence without invoking getters or touching storage', async variant => {
            const receipt = structuredClone(accepted);
            const { fields, identity } = receipt.binding;
            const get = vi.fn(() => accepted.binding.fields.email);
            switch (variant) {
                case 'hidden': Object.defineProperty(receipt, 'conflict', { value: true }); break;
                case 'nested': Object.defineProperty(identity, 'conflict', { value: true }); break;
                case 'symbol': Object.defineProperty(fields, Symbol('conflict'), { value: true }); break;
                case 'accessor': Object.defineProperty(fields, 'email', { get }); break;
                case 'inherited':
                    Reflect.deleteProperty(fields, 'email');
                    Object.setPrototypeOf(fields, { email: accepted.binding.fields.email });
                    break;
                case 'nonenumerable': Object.defineProperty(identity, 'revision', { enumerable: false }); break;
            }
            const store = { createIfAbsent: vi.fn(provider(new Map()).createIfAbsent) };
            const result = await claimSelectedAgent(store, 1000, receipt, resolved, ...input());
            expect(get).not.toHaveBeenCalled();
            expect(store.createIfAbsent).not.toHaveBeenCalled();
            expect(result).toBe('hold');
        });

    it('holds hidden conflicts added during reservation', async () => {
        const receipt = structuredClone(accepted);
        const pending = claimSelectedAgent(provider(new Map()), 1000, receipt, resolved, ...input());
        Object.defineProperty(receipt.binding, 'conflict', { value: true });
        expect(await pending).toBe('hold');
    });

    it('allows deeply frozen data', async () => {
        const receipt = structuredClone(accepted);
        Object.freeze(receipt.binding.identity);
        Object.freeze(receipt.binding.fields);
        Object.freeze(receipt.binding);
        Object.freeze(receipt);
        expect(await claimSelectedAgent(provider(new Map()), 1000, receipt, resolved, ...input())).not.toBe('hold');
    });
});

it.each(['agent', 'directory', 'coverage', 'transaction', 'revision', 'form'] as const)(
    'holds coordinated %s replacement before the first reservation', async field => {
        const args = input(field === 'agent' ? 'other' : undefined, field === 'directory' ? 'd2' : undefined);
        const [, selection, form, current] = args;
        if (!current?.area) throw new Error('Missing current Area');
        const fresh = structuredClone(resolved);
        if (field === 'form') fresh.identityEvidence.target.revision = 'f2';
        const receipt = field === 'form' ? { ...accepted, customerBinding: JSON.stringify(fresh.identityEvidence), binding: {
            ...accepted.binding, identity: { ...identity, revision: 'f2' },
        } } : accepted;
        if (field === 'coverage') selection.binding.areaId = current.coverageAreaId = 'other';
        if (field === 'transaction') {
            if (!selection.transaction) throw new Error('Missing transaction fixture');
            selection.transaction.areaId = current.area.areaId = 'other';
        }
        if (field === 'revision') selection.assignmentRevision = current.assignment.revision = 'r2';
        if (field === 'form') selection.identity.revision = form.observed.revision = 'f2';
        expect(planSelectedAgentForm(...args).kind).toBe('plan');
        const store = { createIfAbsent: vi.fn(provider(new Map()).createIfAbsent) };
        expect(await claimSelectedAgent(store, 1000, receipt, fresh, ...args)).toBe('hold');
        expect(store.createIfAbsent).not.toHaveBeenCalled();
    });

it('requires the original request ID and accepts a genuinely new selection under a new request', async () => {
    const rows: Rows = new Map();
    const store = { createIfAbsent: vi.fn(provider(rows).createIfAbsent) };
    expect(await claimSelectedAgent(store, 1000, accepted, resolved, ...input())).not.toBe('hold');
    const args = input('second-agent');
    const [, selection, form, current] = args;
    if (!current?.area) throw new Error('Missing current Area');
    const next = 'second-request';
    selection.requestId = form.requestId = current.requestId = current.assignment.requestId = current.area.requestId = next;
    const binding = { ...accepted.binding, requestId: next };
    const nextCustomer = { ...resolved, requestId: next, identityEvidence: { ...resolved.identityEvidence, requestId: next } };
    const nextReceipt = { ...accepted, binding, customerBinding: JSON.stringify(nextCustomer.identityEvidence) };
    expect(await claimSelectedAgent(store, 1000, nextReceipt, nextCustomer, ...args)).toBe('hold');
    const pinned = JSON.stringify({ ...originalSelection, requestId: next,
        binding: { contact: 'second-agent', areaId: 'coverage' } });
    expect(await claimSelectedAgent(store, 1000, { ...nextReceipt, originalSelection: pinned }, nextCustomer, ...args))
        .toMatchObject({ kind: 'propose-first-write' });
    expect(store.createIfAbsent.mock.calls.map(([id]) => id)).toEqual([requestId, next]);
});

describe('post-native identity before selected Deal reservation', () => {
    it.each([
        { distinctIdentities: 2 }, { unresolved: 1 }, { conflicts: 1 }, { coverage: 'partial' },
        { revision: 'stale' }, { resolution: 'unknown' }, { source: 'browser' },
        { target: { ...identity, account: 'another' } }, { target: { ...identity, form: 'other' } },
        { target: { ...identity, environment: 'other' } }, { target: { ...identity, revision: 'old' } },
        { requestId: 'other' }, { contactId: 'sample-agent' },
    ])('holds invalid resolution even with a matching saved snapshot %#', async patch => {
        const store = { createIfAbsent: vi.fn(provider(new Map()).createIfAbsent) };
        const identityEvidence = { ...resolved.identityEvidence, ...patch };
        const proof = { ...resolved, requestId: identityEvidence.requestId, contactId: identityEvidence.contactId,
            identityEvidence };
        const receipt = { ...accepted, customerBinding: JSON.stringify(identityEvidence) };
        expect(await claimSelectedAgent(store, 1000, receipt, proof, ...input())).toBe('hold');
        expect(store.createIfAbsent).not.toHaveBeenCalled();
    });

    it('holds missing, malformed and coherently replaced customer evidence before storage', async () => {
        const store = { createIfAbsent: vi.fn(provider(new Map()).createIfAbsent) };
        for (const proof of [null, undefined, { ...resolved, identityEvidence: undefined },
            { ...resolved, customerKey: 'other' }, { ...resolved, contactId: 'other' },
            { ...resolved, currentIdentityRevision: 'other' }]) {
            expect(await claimSelectedAgent(store, 1000, accepted, proof, ...input())).toBe('hold');
        }
        for (const patch of [{ customerKey: 'other' }, { contactId: 'other' }, { revision: 'later' },
            { resolution: 'verified-new-native' }]) {
            const identityEvidence = { ...resolved.identityEvidence, ...patch };
            const proof = { requestId, customerKey: identityEvidence.customerKey, contactId: identityEvidence.contactId,
                currentIdentityRevision: identityEvidence.revision, identityEvidence };
            expect(await claimSelectedAgent(store, 1000, accepted, proof, ...input())).toBe('hold');
        }
        for (const customerBinding of ['{}', '{', '']) {
            expect(await claimSelectedAgent(store, 1000, { ...accepted, customerBinding }, resolved, ...input()))
                .toBe('hold');
        }
        expect(store.createIfAbsent).not.toHaveBeenCalled();
    });

    it('rejects contradictory wrapper fields and never evaluates identity getters', async () => {
        const store = { createIfAbsent: vi.fn(provider(new Map()).createIfAbsent) };
        const get = vi.fn(() => resolved.identityEvidence);
        const accessor = Object.defineProperty({ ...resolved }, 'identityEvidence', { get });
        for (const proof of [accessor, { ...resolved, conflicts: 1 }, Object.create(resolved)]) {
            expect(await claimSelectedAgent(store, 1000, accepted, proof, ...input())).toBe('hold');
        }
        expect(get).not.toHaveBeenCalled();
        expect(store.createIfAbsent).not.toHaveBeenCalled();
    });

    it('pins resolution through the await even if both receipt and current proof change', async () => {
        const rows: Rows = new Map();
        const proof = structuredClone(resolved);
        const receipt = { ...accepted, customerBinding };
        const pending = claimSelectedAgent(provider(rows), 1000, receipt, proof, ...input());
        proof.contactId = proof.identityEvidence.contactId = 'substitute';
        receipt.customerBinding = JSON.stringify(proof.identityEvidence);
        expect(await pending).toBe('hold');
        expect(rows.get(requestId)?.customerBinding).toBe(customerBinding);
        expect(await claimSelectedAgent(provider(rows), 1000, accepted, resolved, ...input())).toBe('hold');
    });
});
