import { describe, expect, it, vi } from 'vitest';
import {
    claimIneligibleAgent, claimManualIntake, claimOutsideCoverageAgent, claimSelectedAgent,
    type AcceptedManualSubmission, type SelectedAgentClaimStore,
} from '../claimSelectedAgent';
import { confirmManualIntake } from '../confirmSelectedAgent';
import { verifyManualIntakeReadback } from '../intakeReadback';
import { decideAgentAttempt } from '../attemptDecision';
import { planManualIntake } from '../manualIntake';

vi.mock('server-only', () => ({}));

const requestId = 'sample-request';
const target = { environment: 'offline', account: 'sample', form: 'agent-form', revision: 'v1' };
const scope = { requestId, state: 'CO' };
const envelope = {
    ...scope, verified: true, service: 'agent', expected: target, observed: { ...target },
    bucket: 'asked_to_be_matched', original: null, optIn: false,
} as const;
const entries = [
    ['firstname', ' Alex '], ['lastname', 'Example'], ['email', 'ALEX@example.test'],
    ['vpcs_destination_state', 'co'], ['vpcs_destination_base', ' North Gate '],
    ['vpcs_customer_intake_bucket', 'asked_to_be_matched'],
];
const receipt = { verified: true, requestId, receivedAt: '2026-03-06T15:00:00Z' } as const;
const calendar = { verified: true as const, from: '2026-03-06', through: '2026-03-10', holidays: ['2026-03-09'] };
const args = [entries, envelope, null, { outcome: 'new' }, receipt, calendar] as const;
const resolved = {
    requestId, customerKey: 'customer', contactId: 'contact', currentIdentityRevision: 'resolution-v2',
    identityEvidence: {
        source: 'independent-server', coverage: 'complete', resolution: 'verified-existing',
        revision: 'resolution-v2', distinctIdentities: 1, unresolved: 0, conflicts: 0,
        requestId, target: { ...target }, customerKey: 'customer', contactId: 'contact',
    },
};
const customerBinding = JSON.stringify(resolved.identityEvidence);

const accepted: AcceptedManualSubmission = {
    customerBinding,
    source: 'independent-server', status: 'accepted', matches: 1,
    binding: {
        requestId, identity: { ...target }, optIn: false,
        fields: { firstname: 'Alex', lastname: 'Example', email: 'alex@example.test', mobilephone: '',
            vpcs_destination_state: 'co', vpcs_destination_base: 'North Gate',
            vpcs_customer_intake_bucket: 'asked_to_be_matched' },
    },
    receivedAt: '2026-03-06T15:00:00Z', region: 'BETH', dueAt: '2026-03-10T21:00:00.000Z',
    calendar: { verified: true, from: '2026-03-06', through: '2026-03-10', holidays: ['2026-03-09'] },
};

type Insert = SelectedAgentClaimStore['createIfAbsent'];
const created: Insert = async (key, claim) => ({ status: 'created', requestId: key, claim });
const once = () => ({
    createIfAbsent: vi.fn<Insert>().mockResolvedValue({ status: 'exists' }).mockImplementationOnce(created),
});
const manual = (store: SelectedAgentClaimStore) => claimManualIntake(store, 1000, accepted, resolved, ...args);

function selected(store: SelectedAgentClaimStore,
    pairs = [...entries.slice(0, -1), ['vpcs_customer_intake_bucket', 'chose_an_agent']]) {
    const bucket = 'chose_an_agent';
    const assignment = { ...scope, agentId: 'agent', revision: 'r1', status: 'eligible' } as const;
    const transaction = { areaId: 'city', city: 'Boulder' };
    const fields = { ...accepted.binding.fields, vpcs_customer_intake_bucket: bucket } as const;
    return claimSelectedAgent(store, 1000, {
        customerBinding,
        originalSelection: JSON.stringify({
            requestId, state: 'CO', verified: true, identity: { ...target }, assignmentRevision: 'r1', directoryVersion: 'd1',
            binding: { contact: 'agent', areaId: 'coverage' }, transaction: { areaId: 'city', city: 'Boulder' },
        }),
        source: 'independent-server', status: 'accepted', matches: 1, binding: { ...accepted.binding, fields },
    }, resolved, pairs, {
        ...scope, verified: true, identity: target, assignmentRevision: 'r1', directoryVersion: 'd1',
        binding: { contact: 'agent', areaId: 'coverage' }, transaction,
    }, { ...scope, verified: true, service: 'agent', bucket, observed: target, optIn: false }, {
        ...scope, verified: true, service: 'agent', directoryVersion: 'd1', coverageAreaId: 'coverage',
        assignment, area: { ...scope, ...transaction, verified: true },
    }, { outcome: 'new' });
}

describe('explicit manual matching claim', () => {
    it('proposes just one unassigned queue item for concurrent first attempts', async () => {
        const store = once();
        const results = await Promise.all([manual(store), manual(store)]);
        expect(results).toStrictEqual([{
            kind: 'propose-manual-queue', requestId, state: 'CO',
            owner: { role: 'regional-intake', region: 'BETH' }, dueAt: '2026-03-10T21:00:00.000Z',
        }, 'hold']);
        const claim = store.createIfAbsent.mock.calls[0]?.[1];
        if (!claim) throw new Error('Missing attempted claim');
        expect(JSON.parse(claim.originalSelection)).toStrictEqual({ kind: 'manual', receipt, calendar });
        expect(JSON.parse(claim.retained)).toStrictEqual(planManualIntake(...args));
        expect(decideAgentAttempt(JSON.parse(claim.retained), claim.holderId, {
            source: 'durable-claim', status: 'initial-grant', holderId: claim.holderId, retained: claim.retained, customerBinding,
        }, resolved)).toBe('hold');
    });

    it.each([true, false])('uses one request key across routes, manual first: %s', async manualFirst => {
        const store = once();
        const calls = manualFirst ? [manual, selected] : [selected, manual];
        const results = await Promise.all(calls.map(call => call(store)));
        expect(store.createIfAbsent.mock.calls.map(([key]) => key)).toEqual([requestId, requestId]);
        expect(results).toEqual([expect.objectContaining({
            kind: manualFirst ? 'propose-manual-queue' : 'propose-first-write',
        }), 'hold']);
    });

    it('never reserves missing, ambiguous, stale or changed acceptance', async () => {
        const store = once();
        const { binding } = accepted;
        const variants: unknown[] = [
            null, undefined, { ...accepted, matches: 2 }, { ...accepted, source: 'browser' },
            { ...accepted, status: 'uncertain' }, { ...accepted, region: 'other' },
            { ...accepted, receivedAt: '2026-03-06T15:01:00Z' }, { ...accepted, dueAt: '2026-03-09T21:00:00.000Z' },
            { ...accepted, calendar: { ...calendar, through: '2026-03-11' } },
            { ...accepted, binding: { ...binding, identity: { ...target, revision: 'old' } } },
            { ...accepted, binding: { ...binding, requestId: 'other' } },
            { ...accepted, binding: { ...binding, optIn: true } },
            { ...accepted, binding: { ...binding, fields: { ...binding.fields, vpcs_destination_base: 'South' } } },
            Object.defineProperty(structuredClone(accepted), 'conflict', { value: true }),
        ];
        for (const variant of variants) {
            expect(await claimManualIntake(store, 1000, variant as AcceptedManualSubmission, resolved, ...args)).toBe('hold');
        }
        expect(store.createIfAbsent).not.toHaveBeenCalled();
    });

    it('holds changed inputs, duplicate evidence and missing deadlines before reservation', async () => {
        const store = once();
        const missing = [entries, envelope, null, { outcome: 'new' }, receipt, null] as const;
        expect(planManualIntake(...missing)).toMatchObject({ kind: 'manual', owner: { region: 'BETH' }, dueAt: null });
        const changed = entries.map(pair => pair[0] === 'vpcs_destination_base' ? [pair[0], 'Other'] : pair);
        const variants: Parameters<typeof planManualIntake>[] = [
            [...missing],
            [entries, envelope, null, args[3], { ...receipt, verified: false } as unknown as typeof receipt, calendar],
            [entries, envelope, null, args[3], receipt, { ...calendar, through: '2026-03-09' }],
            [changed, envelope, null, args[3], receipt, calendar],
            [entries, envelope, null, args[3], { ...receipt, receivedAt: '2026-03-06T15:01:00Z' }, calendar],
            [entries, envelope, null, args[3], { ...receipt, requestId: 'other' }, calendar],
            [entries, envelope, null, args[3], receipt, { ...calendar, holidays: [] }],
            [entries, envelope, null, { outcome: 'manual', binding: accepted.binding }, receipt, calendar],
        ];
        for (const variant of variants) {
            expect(await claimManualIntake(store, 1000, accepted, resolved, ...variant)).toBe('hold');
        }
        expect(store.createIfAbsent).not.toHaveBeenCalled();
    });

    it.each(['placeholder', 'ineligible'] as const)('leaves %s selections outside generic matching', async status => {
        const store = once();
        const partner = { ...scope, agentId: 'agent', revision: 'r1' };
        const bucket = 'chose_an_agent';
        const input = [
            [...entries.slice(0, -1), ['vpcs_customer_intake_bucket', bucket]],
            { ...envelope, bucket, original: { ...partner, verified: true, area: null } },
            { ...scope, verified: true, service: 'agent', assignment: { ...partner, status }, area: null },
            args[3], receipt, calendar,
        ] as const;
        const evidence = { ...accepted, binding: { ...accepted.binding,
            fields: { ...accepted.binding.fields, vpcs_customer_intake_bucket: bucket } } } as const;
        expect(planManualIntake(...input)).toMatchObject({ kind: 'plan', referral: { route: 'intake', agent: null } });
        expect(await claimManualIntake(store, 1000, evidence, resolved, ...input)).toBe('hold');
        expect(store.createIfAbsent).not.toHaveBeenCalled();
    });

    it('preserves unknown-destination triage without reserving a matching proposal', async () => {
        const store = once();
        const bucket = 'moving_destination_unknown';
        const input = [
            [...entries.slice(0, 3), ['vpcs_customer_intake_bucket', bucket]],
            { ...envelope, bucket, state: null }, null, args[3], receipt, calendar,
        ] as const;
        const evidence = { ...accepted, region: 'STEPHANIE', binding: { ...accepted.binding, fields: {
            firstname: 'Alex', lastname: 'Example', email: 'alex@example.test', mobilephone: '',
            vpcs_customer_intake_bucket: bucket,
        } } } as const;
        expect(planManualIntake(...input)).toMatchObject({ kind: 'manual', state: null, dueAt: accepted.dueAt });
        expect(await claimManualIntake(store, 1000, evidence, resolved, ...input)).toBe('hold');
        expect(store.createIfAbsent).not.toHaveBeenCalled();
    });

    it('holds a changed receipt during reservation and never regrants on replay', async () => {
        const store = once();
        const evidence = structuredClone(accepted);
        const result = claimManualIntake(store, 1000, evidence, resolved, ...args);
        Object.assign(evidence.binding.fields, { vpcs_destination_base: 'Other' });
        expect(await result).toBe('hold');
        expect(await manual(store)).toBe('hold');
    });

    it('holds uncertain acknowledgements without retry', async () => {
        const store = { createIfAbsent: vi.fn<Insert>().mockResolvedValue({ status: 'uncertain' }) };
        expect(await manual(store)).toBe('hold');
        expect(store.createIfAbsent).toHaveBeenCalledTimes(1);
    });

    it('rejects an overdue acknowledgement even before the timeout callback runs', async () => {
        const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
        try {
            const store = { createIfAbsent: vi.fn<Insert>(async (key, claim) => {
                clock.mockReturnValue(1000);
                return created(key, claim);
            }) };
            expect(await manual(store)).toBe('hold');
            expect(store.createIfAbsent).toHaveBeenCalledTimes(1);
        } finally {
            clock.mockRestore();
        }
    });

    it('holds through a late acknowledgement and an existing reservation', async () => {
        vi.useFakeTimers();
        try {
            const store = once();
            store.createIfAbsent.mockReset().mockResolvedValue({ status: 'exists' })
                .mockImplementationOnce(async (key, claim) => {
                    await new Promise(resolve => setTimeout(resolve, 50));
                    return created(key, claim);
                });
            const pending = claimManualIntake(store, 10, accepted, resolved, ...args);
            await vi.advanceTimersByTimeAsync(10);
            expect(await pending).toBe('hold');
            await vi.advanceTimersByTimeAsync(40);
            expect(await selected(store)).toBe('hold');
            expect(store.createIfAbsent).toHaveBeenCalledTimes(2);
        } finally {
            vi.useRealTimers();
        }
    });
});

describe('canonical array evidence', () => {
    it.each(['entries', 'nested', 'holidays', 'noncanonical', 'hidden', 'sparse', 'getter'])(
        'holds %s before reservation without invoking getters', async variant => {
            const store = once();
            const input = structuredClone(args);
            const evidence = structuredClone(accepted);
            const [pair] = input[0];
            if (!pair) throw new Error('Missing pair');
            const get = vi.fn(() => ' Alex ');
            switch (variant) {
                case 'entries': Object.assign(input[0], { conflict: true }); break;
                case 'nested': Object.assign(pair, { conflict: true }); break;
                case 'holidays':
                    Object.assign(input[5].holidays, { conflict: true });
                    Object.assign(evidence.calendar.holidays, { conflict: true });
                    break;
                case 'noncanonical': Object.assign(pair, { '01': 'other' }); break;
                case 'hidden': Object.defineProperty(pair, 'conflict', { value: true }); break;
                case 'sparse': Reflect.deleteProperty(pair, '1'); break;
                case 'getter': Object.defineProperty(pair, '1', { get }); break;
            }
            expect(await claimManualIntake(store, 1000, evidence, resolved, ...input)).toBe('hold');
            expect(store.createIfAbsent).not.toHaveBeenCalled();
            expect(get).not.toHaveBeenCalled();
        });

    it('rejects selected pairs with an extra property or accessor before cloning', async () => {
        const store = once();
        const get = vi.fn(() => ' Alex ');
        for (const pair of [
            Object.assign(['firstname', ' Alex '], { conflict: true }),
            Object.defineProperty(['firstname', ' Alex '], '1', { get }),
        ]) {
            const pairs = [pair, ...entries.slice(1, -1), ['vpcs_customer_intake_bucket', 'chose_an_agent']];
            expect(await selected(store, pairs)).toBe('hold');
        }
        expect(store.createIfAbsent).not.toHaveBeenCalled();
        expect(get).not.toHaveBeenCalled();
    });
});

describe('selected requests requiring regional review', () => {
    const bucket = 'chose_an_agent';
    const pairs = [...entries.slice(0, -1), ['vpcs_customer_intake_bucket', bucket]];
    const transaction = { areaId: 'city', city: 'Boulder' };
    const partner = { ...scope, agentId: 'agent', revision: 'r1' };
    const original = {
        ...scope, verified: true, identity: target, assignmentRevision: 'r1', directoryVersion: 'd1',
        binding: { contact: 'agent', areaId: 'coverage' }, transaction,
    } as const;
    const form = { ...scope, verified: true, service: 'agent', bucket, observed: target, optIn: false } as const;
    const latest = { ...scope, verified: true, service: 'agent', assignment: { ...partner, status: 'ineligible' },
        area: { ...scope, ...transaction, verified: true } } as const;
    const current = { ...latest, directoryVersion: 'd1', coverageAreaId: 'coverage' };
    const input = [pairs, original, form, current, args[3], receipt, calendar] as const;
    const proof = {
        ...accepted, binding: { ...accepted.binding, fields: { ...accepted.binding.fields, vpcs_customer_intake_bucket: bucket } },
        originalStatus: 'eligible', currentStatus: 'ineligible',
        originalSelection: JSON.stringify({
            requestId: 'sample-request', state: 'CO', verified: true, identity: { ...target },
            assignmentRevision: 'r1', directoryVersion: 'd1', binding: { contact: 'agent', areaId: 'coverage' },
            transaction: { areaId: 'city', city: 'Boulder' },
        }),
    } as const;
    const fallback = (store: SelectedAgentClaimStore) => claimIneligibleAgent(store, 1000, proof, resolved, ...input);

    const retainedForm = { ...form, expected: target, original: { ...partner, verified: true, area: transaction } } as const;
    const withdrawnArgs = [pairs, retainedForm, latest, args[3], receipt, calendar] as const;

    it.each([
        ['withdrawal', transaction], ['withdrawal', null],
        ['outside-coverage', transaction], ['outside-coverage', null],
    ] as const)('retains expanded %s evidence for %j', async (kind, area) => {
        const websiteProfile = { kind: 'offline-selected-website', verified: true,
            target: { ...target, environment: 'offline' } } as const;
        const retained = { ...original, transaction: area, websiteProfile };
        const originalSelection = JSON.stringify(retained);
        const fresh = { ...current, area: area && latest.area };
        const extra = {
            vpcs_current_base: 'North / A', vpcs_how_heard: 'base_event',
            vpcs_how_heard_details: 'Expo\r\nHall B', vpcs_additional_comments: 'Résumé\nCall later',
        };
        const binding = { ...proof.binding, websiteProfile, fields: { ...proof.binding.fields, ...extra } };
        const history = { ...proof, binding, originalSelection };
        const outside = { ...accepted, binding, originalSelection, originalCoverage: 'outside-coverage' } as const;
        const verified = { source: 'independent-server', matches: 1, agentStatus: 'active',
            coverage: 'outside-coverage', asOf: receipt.receivedAt, selection: structuredClone(retained) } as const;
        const review = { reason: 'outside-coverage', requestedAgentId: 'agent', coverageAreaId: 'coverage',
            directoryVersion: 'd1', assignmentRevision: 'r1' } as const;
        const submitted = [...pairs, ...Object.entries(extra)];
        const inputs = [submitted, retained, form, fresh, args[3], receipt, calendar] as const;
        const store = once();
        const outsideRoute = kind === 'outside-coverage';
        const submit = () => outsideRoute
            ? claimOutsideCoverageAgent(store, 1000, outside, resolved, ...inputs, verified)
            : claimIneligibleAgent(store, 1000, history, resolved, ...inputs);
        const intent = outsideRoute
            ? { kind, accepted: outside, input: [...inputs, verified] } as const
            : { kind, accepted: history, input: inputs } as const;
        const expected = { ...resolved, ownerByRegion: { BETH: 'regional-owner' }, intent };
        const row = {
            requestId, contactId: 'contact', service: 'agent', status: 'unassigned', owner: 'regional-owner',
            bucket, state: 'CO', area, ...(outsideRoute && { review }),
            receivedAt: '2026-03-06T15:00:00Z', dueAt: '2026-03-10T21:00:00.000Z',
        };
        const observed = {
            source: 'independent-readback', target, requestId, queue: [row], deals: [], assignments: [],
            coverage: { customers: 'complete', queue: 'complete', deals: 'complete', assignments: 'complete' },
            customers: [{ stableKey: 'customer', contactId: 'contact' }],
        };
        expect(await claimOutsideCoverageAgent(store, 1000, outside, resolved, ...inputs,
            { ...verified, asOf: '2026-03-06T15:00:01Z' })).toBe('hold');
        expect(await claimIneligibleAgent(store, 1000, { ...history, originalSelection: proof.originalSelection },
            resolved, ...inputs)).toBe('hold');
        for (const candidate of [
            [pairs, retained, form, fresh, args[3], receipt, calendar],
            [submitted, retained, form, { ...fresh, directoryVersion: 'stale' }, args[3], receipt, calendar],
            [submitted, retained, form, fresh, args[3], receipt, null],
        ] as const) {
            const [values, retainedSelection, originalForm, latestState, evidence, received, coverage] = candidate;
            const invalid = [values, retainedSelection, originalForm, latestState, evidence, received, coverage] as const;
            expect(await claimIneligibleAgent(store, 1000, history, resolved, ...invalid)).toBe('hold');
            expect(await claimOutsideCoverageAgent(store, 1000, outside, resolved, ...invalid, verified)).toBe('hold');
        }
        expect(store.createIfAbsent).not.toHaveBeenCalled();
        expect(await Promise.all([submit(), submit()])).toStrictEqual([{
            kind: 'propose-manual-queue', requestId, bucket, state: 'CO', dueAt: row.dueAt,
            owner: { role: 'regional-intake', region: 'BETH' }, ...(outsideRoute && { area, review }),
        }, 'hold']);
        expect(await submit()).toBe('hold');
        const winner = store.createIfAbsent.mock.calls[0]![1];
        const route = outsideRoute
            ? { kind, originalSelection, originalCoverage: kind, proof: verified, receipt, calendar }
            : { kind, originalSelection, originalStatus: 'eligible', currentStatus: 'ineligible', receipt, calendar };
        const plan = planManualIntake(submitted, { ...retainedForm, original: { ...retainedForm.original, area } },
            { ...latest, area: fresh.area }, args[3], receipt, calendar, websiteProfile);
        expect(plan).toMatchObject({ binding, dueAt: row.dueAt, referral: { route: 'intake', agent: null,
            title: area ? 'Alex Example - Boulder, CO' : 'Alex Example - CO' } });
        const commit = {
            source: 'independent-commit', status: 'committed', requestId, holderId: winner.holderId,
            customerBinding, retained: JSON.stringify(plan), originalSelection: JSON.stringify(route),
        } as const;
        expect(confirmManualIntake(winner, commit, expected, observed)).toBe('verified');
        for (const patch of [{ deals: ['deal'] }, { assignments: ['agent'] },
            ...[{ contactId: 'other' }, { owner: 'other' }, { dueAt: receipt.receivedAt },
                { review: { ...review, requestedAgentId: 'other' } }].map(change => ({ queue: [{ ...row, ...change }] }))]) {
            expect(confirmManualIntake(winner, commit, expected, { ...observed, ...patch })).toBe('hold');
        }
        submitted.push(['vpcs_additional_comments', 'other']);
        expect(confirmManualIntake(winner, commit, expected, observed)).toBe('hold');
    });

    describe('verified state-only selected request without a transaction Area', () => {
        const retained = { ...original, transaction: null };
        const stateCurrent = { ...current, area: null };
        const stateInput = [pairs, retained, form, stateCurrent, args[3], receipt, calendar] as const;
        const originalSelection = JSON.stringify({ ...JSON.parse(proof.originalSelection), transaction: null });
        const history = { ...proof, originalSelection };
        const outside = { ...accepted, binding: proof.binding, originalSelection, originalCoverage: 'outside-coverage' } as const;
        const verified = {
            source: 'independent-server', matches: 1, agentStatus: 'active', coverage: 'outside-coverage',
            asOf: '2026-03-06T15:00:00Z', selection: structuredClone(retained),
        } as const;
        const review = {
            reason: 'outside-coverage', requestedAgentId: 'agent', coverageAreaId: 'coverage',
            directoryVersion: 'd1', assignmentRevision: 'r1',
        } as const;
        const originalArgs = [pairs, { ...retainedForm, original: { ...retainedForm.original, area: null } },
            { ...latest, area: null }, args[3], receipt, calendar] as const;

        it.each(['withdrawal', 'outside-coverage'] as const)('requires one unassigned %s queue confirmation', async kind => {
            const store = once();
            const outsideRoute = kind === 'outside-coverage';
            const submit = () => outsideRoute
                ? claimOutsideCoverageAgent(store, 1000, outside, resolved, ...stateInput, verified)
                : claimIneligibleAgent(store, 1000, history, resolved, ...stateInput);
            const intent = outsideRoute
                ? { kind, accepted: outside, input: [...stateInput, verified] } as const
                : { kind, accepted: history, input: stateInput } as const;
            const expected = { ...resolved, ownerByRegion: { BETH: 'regional-owner' }, intent };
            const row = {
                requestId, contactId: 'contact', service: 'agent', status: 'unassigned', owner: 'regional-owner',
                bucket, state: 'CO', area: null, ...(outsideRoute && { review }),
                receivedAt: '2026-03-06T15:00:00Z', dueAt: '2026-03-10T21:00:00.000Z',
            };
            const observed = {
                source: 'independent-readback', target, requestId, queue: [row], deals: [], assignments: [],
                coverage: { customers: 'complete', queue: 'complete', deals: 'complete', assignments: 'complete' },
                customers: [{ stableKey: 'customer', contactId: 'contact' }],
            };
            const plan = planManualIntake(...originalArgs);
            expect(plan).toMatchObject({ kind: 'plan', dueAt: row.dueAt, referral: {
                title: 'Alex Example - CO', route: 'intake', area: null, agent: null,
                owner: { role: 'regional-intake', region: 'BETH' },
            } });
            expect(verifyManualIntakeReadback(plan, { ...resolved, ownerByRegion: expected.ownerByRegion,
                original: originalArgs }, observed, outsideRoute ? review : undefined)).toBe('verified');

            const results = await Promise.all([submit(), submit()]);
            expect(await submit()).toBe('hold');
            expect(results).toStrictEqual([{
                kind: 'propose-manual-queue', requestId, bucket, state: 'CO', dueAt: row.dueAt,
                owner: { role: 'regional-intake', region: 'BETH' }, ...(outsideRoute && { area: null, review }),
            }, 'hold']);
            const winner = store.createIfAbsent.mock.calls[0]![1];
            const route = outsideRoute
                ? { kind, originalSelection, originalCoverage: kind, proof: verified, receipt, calendar }
                : { kind, originalSelection, originalStatus: 'eligible', currentStatus: 'ineligible', receipt, calendar };
            const commit = {
                source: 'independent-commit', status: 'committed', requestId, holderId: winner.holderId,
                customerBinding, retained: JSON.stringify(plan), originalSelection: JSON.stringify(route),
            } as const;
            expect(confirmManualIntake(winner, commit, expected, observed)).toBe('verified');
            expect(confirmManualIntake(winner, null, expected, observed)).toBe('hold');
            for (const patch of [{ deals: ['other'] }, { assignments: ['agent'] },
                ...[{ area: {} }, { area: transaction }, { state: 'WY' }, { owner: 'other' }, { contactId: 'other' },
                    { bucket: 'asked_to_be_matched' }, { dueAt: receipt.receivedAt }].map(change =>
                    ({ queue: [{ ...row, ...change }] }))]) {
                expect(confirmManualIntake(winner, commit, expected, { ...observed, ...patch })).toBe('hold');
            }
        });

        it('requires explicit absence, matching eligibility history and independent receipt-time coverage', async () => {
            const store = once();
            const missing = structuredClone(retained);
            Reflect.deleteProperty(missing, 'transaction');
            const eligible = { ...stateCurrent, assignment: { ...stateCurrent.assignment, status: 'eligible' } } as const;
            for (const [selection, now] of [[missing, stateCurrent], [retained, eligible], [retained, current]] as const) {
                const candidate = [pairs, selection, form, now, args[3], receipt, calendar] as const;
                expect(await claimIneligibleAgent(store, 1000, history, resolved, ...candidate)).toBe('hold');
                expect(await claimOutsideCoverageAgent(store, 1000, outside, resolved, ...candidate, verified)).toBe('hold');
            }
            const noHistory = structuredClone(history);
            Reflect.deleteProperty(noHistory, 'originalStatus');
            expect(await claimIneligibleAgent(store, 1000, noHistory, resolved, ...stateInput)).toBe('hold');
            for (const evidence of [null, { ...verified, asOf: '2026-03-06T14:59:59Z' },
                { ...verified, coverage: 'unknown' }, { ...verified, agentStatus: 'inactive' },
                { ...verified, selection: original }]) {
                expect(await claimOutsideCoverageAgent(store, 1000, outside, resolved, ...stateInput,
                    evidence as typeof verified)).toBe('hold');
            }
            expect(store.createIfAbsent).not.toHaveBeenCalled();
        });
    });

    describe('active Agent outside transaction coverage at first request', () => {
        const outside = {
            ...accepted, binding: proof.binding, originalSelection: proof.originalSelection,
            originalCoverage: 'outside-coverage',
        } as const;
        const verified = {
            source: 'independent-server', matches: 1, agentStatus: 'active', coverage: 'outside-coverage',
            asOf: receipt.receivedAt, selection: structuredClone(original),
        } as const;
        const initial = [...input, verified] as const;
        const submit = (store: SelectedAgentClaimStore) =>
            claimOutsideCoverageAgent(store, 1000, outside, resolved, ...initial);
        const review = {
            reason: 'outside-coverage', requestedAgentId: 'agent', coverageAreaId: 'coverage',
            directoryVersion: 'd1', assignmentRevision: 'r1',
        };
        const row = {
            requestId, contactId: 'contact', service: 'agent', status: 'unassigned', owner: 'regional-owner',
            bucket, state: 'CO', area: { areaId: 'city', city: 'Boulder' }, review,
            receivedAt: receipt.receivedAt, dueAt: '2026-03-10T21:00:00.000Z',
        };
        const observed = {
            source: 'independent-readback', target, requestId, queue: [row], deals: [], assignments: [],
            coverage: { customers: 'complete', queue: 'complete', deals: 'complete', assignments: 'complete' },
            customers: [{ stableKey: 'customer', contactId: 'contact' }],
        };
        const expected = {
            ...resolved, ownerByRegion: { BETH: 'regional-owner' },
            intent: { kind: 'outside-coverage', accepted: outside, input: initial },
        } as const;

        it('reserves once and confirms only the original requested partner, reason, transaction and revisions', async () => {
            const store = once();
            expect(await submit(store)).toStrictEqual({
                kind: 'propose-manual-queue', requestId, bucket, state: 'CO', area: transaction, review,
                owner: { role: 'regional-intake', region: 'BETH' }, dueAt: accepted.dueAt,
            });
            expect(await submit(store)).toBe('hold');
            const winner = store.createIfAbsent.mock.calls[0]![1];
            expect(JSON.parse(winner.retained)).toMatchObject({ referral: { route: 'intake', agent: null } });
            const commit = {
                source: 'independent-commit', status: 'committed', requestId, holderId: winner.holderId,
                customerBinding, retained: JSON.stringify(planManualIntake(...withdrawnArgs)),
                originalSelection: JSON.stringify({ kind: 'outside-coverage', originalSelection: outside.originalSelection,
                    originalCoverage: 'outside-coverage', proof: verified, receipt, calendar }),
            } as const;
            expect(confirmManualIntake(winner, commit, expected, observed)).toBe('verified');
            for (const patch of [{ requestedAgentId: 'other' }, { reason: 'withdrawal' },
                { assignmentRevision: 'r2' }, { directoryVersion: 'd2' }, { coverageAreaId: 'other' }]) {
                const queue = [{ ...row, review: { ...review, ...patch } }];
                expect(confirmManualIntake(winner, commit, expected, { ...observed, queue })).toBe('hold');
            }
            for (const patch of [{ assignments: ['other'] }, { deals: ['deal'] }, { queue: [{ ...row, review: null }] },
                { queue: [{ ...row, area: { ...transaction, city: 'Other' } }] }, { queue: [{ ...row, state: 'AZ' }] },
                { queue: [{ ...row, dueAt: receipt.receivedAt }] }, { queue: [{ ...row, owner: 'other' }] }]) {
                expect(confirmManualIntake(winner, commit, expected, { ...observed, ...patch })).toBe('hold');
            }
            const withdrawal = { kind: 'withdrawal', accepted: proof, input } as const;
            expect(confirmManualIntake(winner, commit, { ...expected, intent: withdrawal }, observed)).toBe('hold');
            const changed = structuredClone(expected);
            Object.assign(changed.intent.input[7], { asOf: '2026-03-05T15:00:00Z' });
            expect(confirmManualIntake(winner, commit, changed, observed)).toBe('hold');
        });

        it.each(['outside', 'selected', 'withdrawal', 'matching'])('shares the request key with %s first', async first => {
            const store = once();
            const routes = { outside: submit, selected, withdrawal: fallback, matching: manual };
            const order = Object.entries(routes).sort(([a], [b]) => Number(b === first) - Number(a === first));
            const results = await Promise.all(order.map(([, call]) => call(store)));
            expect(store.createIfAbsent.mock.calls.map(([id]) => id)).toEqual(Array(4).fill(requestId));
            expect(results[0]).not.toBe('hold');
            expect(results.slice(1)).toEqual(['hold', 'hold', 'hold']);
        });

        it('requires positive independent first-request evidence even when the two Area keys differ', async () => {
            const store = once();
            const invalid: unknown[] = [
                null, undefined, { ...verified, source: 'browser' }, { ...verified, matches: 2 },
                { ...verified, coverage: 'unknown' }, { ...verified, coverage: 'covered' },
                { ...verified, agentStatus: 'placeholder' }, { ...verified, agentStatus: 'inactive' },
                { ...verified, asOf: '2026-03-05T15:00:00Z' }, { ...verified, conflicting: true },
                ...[{ requestId: 'other' }, { state: 'AZ' }, { directoryVersion: 'd2' }, { assignmentRevision: 'r2' },
                    { identity: { ...target, revision: 'old' } }, { binding: { ...original.binding, contact: 'other' } },
                    { transaction: { ...transaction, areaId: 'other' } }, { transaction: { ...transaction, city: 'Other' } },
                ].map(patch => ({ ...verified, selection: { ...original, ...patch } })),
            ];
            for (const value of invalid) {
                expect(await claimOutsideCoverageAgent(store, 1000, outside, resolved, ...input, value as typeof verified))
                    .toBe('hold');
            }
            for (const patch of [{ directoryVersion: 'd2' }, { coverageAreaId: 'other' },
                { assignment: { ...partner, status: 'eligible' as const } },
                { assignment: { ...partner, status: 'placeholder' as const } }]) {
                expect(await claimOutsideCoverageAgent(store, 1000, outside, resolved, pairs, original, form,
                    { ...current, ...patch }, args[3], receipt, calendar, verified)).toBe('hold');
            }
            for (const field of ['coverage', 'agent_id', 'owner', 'areaId']) {
                expect(await claimOutsideCoverageAgent(store, 1000, outside, resolved,
                    [...pairs, [field, 'outside-coverage']], original, form, current, args[3], receipt, calendar, verified))
                    .toBe('hold');
            }
            expect(await claimOutsideCoverageAgent(store, 1000, proof as unknown as typeof outside, resolved, ...initial))
                .toBe('hold');
            expect(store.createIfAbsent).not.toHaveBeenCalled();
        });

        it('holds a changed decision after reservation without regranting', async () => {
            const store = once();
            const mutable = structuredClone(initial);
            const pending = claimOutsideCoverageAgent(store, 1000, outside, resolved, ...mutable);
            Object.assign(mutable[7], { coverage: 'covered' });
            expect(await pending).toBe('hold');
            expect(await submit(store)).toBe('hold');
        });
    });

    it.each(['manual', 'withdrawal'] as const)('confirms only the original %s winner and queue receipt', async kind => {
        const store = once();
        const matching = kind === 'manual';
        const intent = matching ? { kind, accepted, input: args } : { kind, accepted: proof, input };
        const expected = { ...resolved, ownerByRegion: { BETH: 'regional-owner' }, intent };
        const plan = matching ? planManualIntake(...args) : planManualIntake(...withdrawnArgs);
        const selection = matching ? { kind, receipt, calendar } : {
            kind, originalSelection: proof.originalSelection, originalStatus: 'eligible', currentStatus: 'ineligible',
            receipt, calendar,
        };
        const row = {
            requestId, contactId: 'contact', service: 'agent', status: 'unassigned', owner: 'regional-owner',
            bucket: matching ? 'asked_to_be_matched' : bucket, state: 'CO', area: matching ? null : transaction,
            receivedAt: '2026-03-06T15:00:00Z', dueAt: '2026-03-10T21:00:00.000Z',
        };
        const observed = {
            source: 'independent-readback', target, requestId, queue: [row], deals: [], assignments: [],
            coverage: { customers: 'complete', queue: 'complete', deals: 'complete', assignments: 'complete' },
            customers: [{ stableKey: 'customer', contactId: 'contact' }],
        };
        expect(await (matching ? manual : fallback)(store)).toMatchObject({ kind: 'propose-manual-queue' });
        const winner = store.createIfAbsent.mock.calls[0]?.[1];
        if (!winner) throw new Error('Missing queue winner');
        const commit = {
            source: 'independent-commit', status: 'committed', requestId, holderId: winner.holderId,
            customerBinding, originalSelection: JSON.stringify(selection), retained: JSON.stringify(plan),
        } as const;
        expect(confirmManualIntake(winner, commit, expected, observed)).toBe('verified');
        expect(confirmManualIntake(winner, null, expected, observed)).toBe('hold');
        expect(confirmManualIntake(null, commit, expected, observed)).toBe('hold');

        const alternate = { contactId: 'alternate', customerKey: 'other' };
        const replaced = { ...expected, ...alternate, identityEvidence: { ...resolved.identityEvidence, ...alternate } };
        const changed = { ...observed, customers: [{ stableKey: 'other', contactId: 'alternate' }],
            queue: [{ ...row, contactId: 'alternate' }] };
        expect(verifyManualIntakeReadback(plan, { ...replaced, original: matching ? args : withdrawnArgs }, changed))
            .toBe('verified');
        expect(confirmManualIntake(winner, commit, replaced, changed)).toBe('hold');
        const swapped = { customerBinding: JSON.stringify(replaced.identityEvidence) };
        expect(confirmManualIntake({ ...winner, ...swapped }, { ...commit, ...swapped }, replaced, changed)).toBe('hold');

        const opposite = matching ? { kind: 'withdrawal', accepted: proof, input } as const
            : { kind: 'manual', accepted, input: args } as const;
        expect(confirmManualIntake(winner, commit, { ...expected, intent: opposite }, observed)).toBe('hold');
        for (const patch of [{ holderId: 'other' }, { retained: '{}' }, { originalSelection: '{}' }, swapped]) {
            expect(confirmManualIntake({ ...winner, ...patch }, commit, expected, observed)).toBe('hold');
            expect(confirmManualIntake(winner, { ...commit, ...patch }, expected, observed)).toBe('hold');
        }
        for (const patch of [{ unresolved: 1 }, { distinctIdentities: 2 }, { revision: 'stale' }, { requestId: 'other' }]) {
            const identityEvidence = { ...resolved.identityEvidence, ...patch };
            expect(confirmManualIntake(winner, commit, { ...expected, identityEvidence }, observed)).toBe('hold');
        }
        for (const patch of [{ deals: ['deal'] }, { assignments: ['agent'] }, { queue: [row, row] },
            { queue: [{ ...row, dueAt: '2026-03-09T21:00:00.000Z' }] }, { queue: [{ ...row, owner: 'other' }] },
            { queue: [{ ...row, area: matching ? transaction : null }] }]) {
            expect(confirmManualIntake(winner, commit, expected, { ...observed, ...patch })).toBe('hold');
        }
        const hidden = Object.defineProperty({ ...commit }, 'pending', { value: true });
        expect(confirmManualIntake(winner, hidden, expected, observed)).toBe('hold');
        expect(store.createIfAbsent).toHaveBeenCalledTimes(1);
    });

    it.each(['manual', 'withdrawal'])('preserves %s ownership through missing or changing identity', async kind => {
        const store = once();
        const matching = kind === 'manual';
        const plan = matching ? planManualIntake(...args) : planManualIntake(...withdrawnArgs);
        const submit = (customer: typeof resolved | null) => matching
            ? claimManualIntake(store, 1000, accepted, customer, ...args)
            : claimIneligibleAgent(store, 1000, proof, customer, ...input);
        expect(await submit(null)).toBe('hold');
        expect(await submit({ ...resolved, currentIdentityRevision: 'newer' })).toBe('hold');
        expect(await submit({ ...resolved, identityEvidence: { ...resolved.identityEvidence, conflicts: 1 } })).toBe('hold');
        expect(store.createIfAbsent).not.toHaveBeenCalled();
        const customer = structuredClone(resolved);
        const pending = submit(customer);
        customer.contactId = customer.identityEvidence.contactId = 'other';
        expect(await pending).toBe('hold');
        expect(store.createIfAbsent).toHaveBeenCalledTimes(1);
        const owner = { role: 'regional-intake', region: 'BETH' };
        expect(plan).toMatchObject({ dueAt: accepted.dueAt, ...(matching ? { owner } : { referral: { owner, agent: null } }) });
    });

    it.each(['withdrawal', 'selected', 'matching'])('reserves one request across all routes, %s first', async first => {
        const store = once();
        const routes = { withdrawal: fallback, selected, matching: manual };
        const order = Object.entries(routes).sort(([a], [b]) => Number(b === first) - Number(a === first));
        const results = await Promise.all(order.map(([, call]) => call(store)));
        expect(store.createIfAbsent.mock.calls.map(([id]) => id)).toEqual([requestId, requestId, requestId]);
        expect(results.slice(1)).toEqual(['hold', 'hold']);
        expect(results[0]).toMatchObject({ kind: first === 'selected' ? 'propose-first-write' : 'propose-manual-queue' });
        if (first === 'withdrawal') expect(results[0]).toMatchObject({ bucket });
        expect(await fallback(store)).toBe('hold');
    });

    it.each([true, false])('holds changed-revision withdrawal and replacement, withdrawal first: %s', async first => {
        const store = once();
        const newer = { ...current, directoryVersion: 'd2' };
        const withdraw = () => claimIneligibleAgent(store, 1000, proof, resolved, pairs, original, form, newer,
            args[3], receipt, calendar);
        const replace = () => claimSelectedAgent(store, 1000, {
            customerBinding,
            source: 'independent-server', status: 'accepted', matches: 1,
            originalSelection: proof.originalSelection, binding: proof.binding,
        }, resolved, pairs, { ...original, directoryVersion: 'd2', binding: { ...original.binding, contact: 'other' } },
        form, { ...newer, assignment: { ...partner, agentId: 'other', status: 'eligible' } }, args[3]);
        const calls = first ? [withdraw, replace] : [replace, withdraw];
        expect(await Promise.all(calls.map(call => call()))).toEqual(['hold', 'hold']);
        expect(store.createIfAbsent).not.toHaveBeenCalled();
    });

    it('keeps the original transaction and reconciles only a separate unassigned observation', async () => {
        const store = once();
        expect(await fallback(store)).toStrictEqual({
            kind: 'propose-manual-queue', bucket, requestId, state: 'CO',
            owner: { role: 'regional-intake', region: 'BETH' }, dueAt: '2026-03-10T21:00:00.000Z',
        });
        const claim = store.createIfAbsent.mock.calls[0]?.[1];
        if (!claim) throw new Error('Missing reservation');
        expect(JSON.parse(claim.originalSelection)).toMatchObject({
            kind: 'withdrawal', originalSelection: proof.originalSelection, receipt, calendar,
        });
        const plan = JSON.parse(claim.retained);
        expect(plan).toMatchObject({ kind: 'plan', referral: { route: 'intake', agent: null } });
        expect(decideAgentAttempt(plan, claim.holderId, {
            source: 'durable-claim', status: 'initial-grant', holderId: claim.holderId, retained: claim.retained, customerBinding,
        }, resolved)).toBe('hold');
        const expected = {
            requestId, customerKey: 'customer', contactId: 'contact', currentIdentityRevision: 'v1',
            ownerByRegion: { BETH: 'regional-owner' },
            identityEvidence: { source: 'independent-server', coverage: 'complete', resolution: 'verified-existing',
                revision: 'v1', requestId, target, customerKey: 'customer', contactId: 'contact',
                distinctIdentities: 1, unresolved: 0, conflicts: 0 },
            original: [pairs, retainedForm, latest, args[3], receipt, calendar] as const,
        };
        const row = { requestId, contactId: 'contact', service: 'agent', status: 'unassigned', owner: 'regional-owner',
            bucket, state: 'CO', area: { areaId: 'city', city: 'Boulder' },
            receivedAt: '2026-03-06T15:00:00Z', dueAt: '2026-03-10T21:00:00.000Z' };
        const observed = { source: 'independent-readback', target, requestId,
            coverage: { customers: 'complete', queue: 'complete', deals: 'complete', assignments: 'complete' },
            customers: [{ stableKey: 'customer', contactId: 'contact' }], queue: [row], deals: [], assignments: [] };
        expect(verifyManualIntakeReadback(plan, expected, observed)).toBe('verified');
        for (const patch of [{ deals: ['deal'] }, { assignments: ['replacement'] }, { queue: [row, row] },
            { queue: [{ ...row, bucket: 'asked_to_be_matched' }] }, { queue: [{ ...row, area: null }] },
            { queue: [{ ...row, owner: 'other' }] }, { queue: [{ ...row, dueAt: '2026-03-09T21:00:00.000Z' }] }]) {
            expect(verifyManualIntakeReadback(plan, expected, { ...observed, ...patch })).toBe('unverified');
        }
    });

    it('holds missing or ambiguous acceptance, changed intent, timing and ownership before reservation', async () => {
        const store = once();
        for (const value of [null, undefined, accepted, { ...proof, matches: 2 }, { ...proof, source: 'browser' },
            { ...proof, originalSelection: '{}' }, { ...proof, originalStatus: 'unknown' },
            { ...proof, currentStatus: 'eligible' }, { ...proof, receivedAt: '2026-03-06T15:01:00Z' },
            { ...proof, dueAt: '2026-03-09T21:00:00.000Z' }, { ...proof, region: 'other' },
            { ...proof, binding: { ...proof.binding, optIn: true } }]) {
            expect(await claimIneligibleAgent(store, 1000, value as typeof proof, resolved, ...input)).toBe('hold');
        }
        expect(store.createIfAbsent).not.toHaveBeenCalled();
    });

    it('requires unchanged verified selection and current status even for coordinated substitutions', async () => {
        const store = once();
        const variants: unknown[] = [
            [pairs, null, ...input.slice(2)], [pairs, original, form, null, args[3], receipt, calendar],
            [...input.slice(0, 5), null, calendar], [...input.slice(0, 6), null],
            [pairs, original, form, current, { outcome: 'unknown' }, receipt, calendar],
            [[...pairs.slice(0, 4), ['vpcs_destination_base', 'Other'], ...pairs.slice(5)], ...input.slice(1)],
            ...[{ verified: false }, { directoryVersion: 'old' }, { coverageAreaId: 'other' }, { area: null },
                { area: { ...latest.area, city: 'Other' } },
                ...['eligible', 'unknown', 'placeholder'].map(status => ({ assignment: { ...latest.assignment, status } })),
                { assignment: { ...latest.assignment, agentId: 'other' } },
                { assignment: { ...latest.assignment, revision: 'r2' } },
            ].map(patch => [pairs, original, form, { ...current, ...patch }, args[3], receipt, calendar]),
            [pairs, { ...original, binding: { ...original.binding, contact: 'other' } }, form,
                { ...current, assignment: { ...latest.assignment, agentId: 'other' } }, args[3], receipt, calendar],
            [pairs, { ...original, assignmentRevision: 'r2' }, form,
                { ...current, assignment: { ...latest.assignment, revision: 'r2' } }, args[3], receipt, calendar],
        ];
        for (const variant of variants) {
            expect(await claimIneligibleAgent(store, 1000, proof, resolved, ...variant as typeof input)).toBe('hold');
        }
        expect(store.createIfAbsent).not.toHaveBeenCalled();
    });

    it('holds a changed withdrawal while awaiting acknowledgement and rejects uncertain results', async () => {
        const store = once();
        const mutable = structuredClone(input);
        const pending = claimIneligibleAgent(store, 1000, proof, resolved, ...mutable);
        Object.assign(mutable[3].assignment, { status: 'eligible' });
        expect(await pending).toBe('hold');
        expect(await selected(store)).toBe('hold');
        expect(await fallback({ createIfAbsent: async () => ({ status: 'uncertain' }) })).toBe('hold');
    });
});
