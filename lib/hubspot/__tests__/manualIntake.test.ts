import { describe, expect, it, vi } from 'vitest';
import { planAgentForm, type AgentFormEnvelope } from '../agentForm';
import { verifyIntakeReadback, verifyManualIntakeReadback } from '../intakeReadback';
import { planManualIntake, type CompanyCalendar, type ManualReceipt } from '../manualIntake';

vi.mock('server-only', () => ({}));

const identity = { environment: 'offline', account: 'example', form: 'agent', revision: 'v1' };
const scope = { requestId: 'example-request', state: 'CO' };
const form = {
    ...scope, service: 'agent', bucket: 'asked_to_be_matched', verified: true, original: null,
    expected: identity, observed: { ...identity }, optIn: false,
} as const;
const customer = [['firstname', 'Alex'], ['lastname', 'Example'], ['email', 'alex@example.test']];
const entries = [...customer, ['vpcs_destination_state', 'co'], ['vpcs_customer_intake_bucket', form.bucket]];
const fresh = { outcome: 'new' } as const;
const input = [entries, form, null, fresh] as const;
const manual = planAgentForm(...input);
const receipt: ManualReceipt = { verified: true, requestId: scope.requestId, receivedAt: '2026-03-06T15:00:00Z' };
const calendar: CompanyCalendar = { verified: true, from: '2026-01-01', through: '2027-01-31', holidays: [] };

const retained = {
    requestId: 'example-request', customerKey: 'customer', contactId: 'contact',
    currentIdentityRevision: 'resolution-v1', ownerByRegion: { BETH: 'regional-owner' },
    identityEvidence: {
        source: 'independent-server', coverage: 'complete', resolution: 'verified-new-native',
        revision: 'resolution-v1', requestId: 'example-request', target: { ...identity },
        customerKey: 'customer', contactId: 'contact', distinctIdentities: 1, unresolved: 0, conflicts: 0,
    },
    original: [...input, receipt, calendar] as const,
};
const item = {
    requestId: 'example-request', contactId: 'contact', service: 'agent', status: 'unassigned',
    bucket: 'asked_to_be_matched', state: 'CO', area: null,
    owner: 'regional-owner', receivedAt: '2026-03-06T15:00:00Z', dueAt: '2026-03-09T21:00:00.000Z',
};
const observed = {
    source: 'independent-readback', requestId: 'example-request',
    target: { environment: 'offline', account: 'example', form: 'agent', revision: 'v1' },
    coverage: { customers: 'complete', queue: 'complete', deals: 'complete', assignments: 'complete' },
    customers: [{ stableKey: 'customer', contactId: 'contact' }],
    queue: [item], deals: [], assignments: [],
};

describe('manual agent readback', () => {
    const plan = planManualIntake(...input, receipt, calendar);
    it('verifies one unassigned request with complete negative evidence', () => {
        expect(verifyManualIntakeReadback(plan, retained, observed)).toBe('verified');
    });

    it.each([
        null, { source: 'browser' }, { requestId: 'other' }, { queue: [] }, { queue: [item, item] },
        { customers: [] }, { customers: [{ stableKey: 'customer', contactId: 'other' }] },
        { deals: undefined }, { assignments: undefined }, { deals: ['deal'] }, { assignments: ['partner'] },
        { conflict: true },
        ...Object.keys(observed.target).map(key => ({ target: { ...observed.target, [key]: 'other' } })),
        ...Object.keys(observed.coverage).map(key => ({ coverage: { ...observed.coverage, [key]: 'unknown' } })),
        ...Object.keys(item).map(key => ({ queue: [{ ...item, [key]: 'other' }] })),
    ])('withholds confirmation for incomplete or conflicting observations %#', patch => {
        expect(verifyManualIntakeReadback(plan, retained, patch && { ...observed, ...patch })).toBe('unverified');
    });

    it('requires the exact destination even when the regional owner is unchanged', () => {
        const omitted = { ...item };
        Reflect.deleteProperty(omitted, 'state');
        for (const row of [omitted, { ...item, state: 'UT' }, { ...item, area: { areaId: 'one', city: 'Boulder' } }]) {
            expect(verifyManualIntakeReadback(plan, retained, { ...observed, queue: [row] })).toBe('unverified');
        }
    });

    it.each(['original', 'candidate', 'customer'] as const)('holds hidden conflicts on %s', where => {
        const expected = structuredClone(retained);
        const candidate = structuredClone(plan);
        const value = where === 'original' ? expected.original[1] :
            where === 'candidate' ? candidate : expected.identityEvidence;
        Object.defineProperty(value, 'conflict', { value: true });
        expect(verifyManualIntakeReadback(candidate, expected, observed)).toBe('unverified');
    });

    it.each(['original', 'customer'] as const)('holds inherited fields on %s', where => {
        const expected = structuredClone(retained);
        const value = where === 'original' ? expected.original[1] : expected.identityEvidence;
        Object.setPrototypeOf(value, { requestId: scope.requestId });
        Reflect.deleteProperty(value, 'requestId');
        expect(verifyManualIntakeReadback(plan, expected, observed)).toBe('unverified');
    });

    it('does not invoke candidate or customer getters', () => {
        const candidate = structuredClone(plan);
        const expected = structuredClone(retained);
        const due = vi.fn(() => item.dueAt);
        const unresolved = vi.fn(() => 0);
        Object.defineProperty(candidate, 'dueAt', { get: due });
        Object.defineProperty(expected.identityEvidence, 'unresolved', { get: unresolved });
        expect(verifyManualIntakeReadback(candidate, retained, observed)).toBe('unverified');
        expect(verifyManualIntakeReadback(plan, expected, observed)).toBe('unverified');
        expect(due).not.toHaveBeenCalled();
        expect(unresolved).not.toHaveBeenCalled();
    });

    it('holds a hidden conflict in an apparently empty assignment collection', () => {
        const assignments = Object.defineProperty([], 'partner', { value: 'unexpected' });
        expect(verifyManualIntakeReadback(plan, retained, { ...observed, assignments })).toBe('unverified');
    });

    it('requires current independent customer resolution and original receipt evidence', () => {
        for (const patch of [{ unresolved: 1 }, { conflicts: 1 }, { distinctIdentities: 2 },
            { contactId: 'other' }, { revision: 'old' }, { target: { ...identity, form: 'other' } }]) {
            expect(verifyManualIntakeReadback(plan, { ...retained,
                identityEvidence: { ...retained.identityEvidence, ...patch } }, observed)).toBe('unverified');
        }
        expect(verifyManualIntakeReadback(plan, { ...retained, ownerByRegion: {} }, observed)).toBe('unverified');
        expect(verifyManualIntakeReadback(plan, { ...retained, original: [...input, null, calendar] }, observed))
            .toBe('unverified');
        const late = planManualIntake(...input, { ...receipt, receivedAt: '2026-03-09T15:00:00Z' }, calendar);
        expect(verifyManualIntakeReadback(late, retained, { ...observed,
            queue: [{ ...item, dueAt: '2026-03-10T21:00:00.000Z' }] })).toBe('unverified');
    });
});

describe('manual agent follow-up deadline', () => {
    it.each([
        ['2026-01-05T12:00:00Z', '2026-01-06T22:00:00.000Z'], // Monday before 5 pm
        ['2026-01-05T22:00:00Z', '2026-01-06T22:00:00.000Z'], // exactly 5 pm
        ['2026-01-09T04:59:59Z', '2026-01-09T22:00:00.000Z'], // still Thursday in New York
        ['2026-01-09T05:00:00Z', '2026-01-12T22:00:00.000Z'], // Friday midnight
        ['2026-01-10T21:00:00Z', '2026-01-12T22:00:00.000Z'],
        ['2026-01-11T23:59:59-05:00', '2026-01-12T22:00:00.000Z'],
        ['2026-03-06T23:00:00Z', '2026-03-09T21:00:00.000Z'], // spring transition
        ['2026-03-08T07:00:00Z', '2026-03-09T21:00:00.000Z'],
        ['2026-10-30T18:00:00Z', '2026-11-02T22:00:00.000Z'], // autumn transition
        ['2026-11-01T01:30:00-04:00', '2026-11-02T22:00:00.000Z'],
        ['2026-11-01T01:30:00-05:00', '2026-11-02T22:00:00.000Z'],
    ])('uses the original Eastern date for %s', (receivedAt, dueAt) => {
        expect(planManualIntake(...input, { ...receipt, receivedAt }, calendar))
            .toStrictEqual({ ...manual, dueAt });
    });

    it('skips consecutive company holidays across year end and includes both coverage endpoints', () => {
        const original = { ...receipt, receivedAt: '2026-12-31T02:00:00Z' };
        const schedule = { ...calendar, from: '2026-12-30', through: '2027-01-04',
            holidays: ['2026-12-31', '2027-01-01'] };
        expect(planManualIntake(...input, original, schedule))
            .toStrictEqual({ ...manual, dueAt: '2027-01-04T22:00:00.000Z' });
        expect(planManualIntake(...input, original, { ...schedule, through: '2027-01-03' }))
            .toStrictEqual({ ...manual, dueAt: null });
    });

    it.each([
        null, { ...calendar, verified: false }, { ...calendar, from: '2026-03-07' },
        { ...calendar, through: '2026-03-06' }, { ...calendar, through: '2026-03-08' },
        { ...calendar, holidays: ['2026-02-30'] }, { ...calendar, holidays: undefined },
        { ...calendar, through: '2026-03-09', holidays: ['2026-03-09'] },
    ])('preserves the original routing without sufficient calendar evidence %#', schedule => {
        expect(planManualIntake(...input, receipt, schedule as CompanyCalendar | null))
            .toStrictEqual({ ...manual, dueAt: null });
    });

    it.each([
        null, { ...receipt, requestId: 'other' }, { ...receipt, verified: false },
        { ...receipt, receivedAt: '2026-03-06T12:00:00' }, { ...receipt, receivedAt: '2026-02-30T12:00:00Z' },
    ])('never substitutes the current time for missing or invalid receipt evidence %#', original => {
        expect(planManualIntake(...input, original as ManualReceipt | null, calendar))
            .toStrictEqual({ ...manual, dueAt: null });
    });

    it('retains the other regional owner without changing the Eastern deadline', () => {
        const other = [...customer, ['vpcs_destination_state', 'fl'], ['vpcs_customer_intake_bucket', form.bucket]];
        const args = [other, { ...form, state: 'FL' }, null, fresh] as const;
        const routed = planAgentForm(...args);
        if (manual.kind !== 'manual' || routed.kind !== 'manual') throw new Error('Expected manual routing');
        expect(routed.owner).not.toEqual(manual.owner);
        expect(planManualIntake(...args, receipt, calendar))
            .toStrictEqual({ ...routed, dueAt: '2026-03-09T21:00:00.000Z' });
    });

    it('does not renew a duplicate or a conflicting request', () => {
        if (manual.kind !== 'manual') throw new Error('Expected manual routing');
        const prior = { outcome: 'manual', binding: manual.binding } as const;
        expect(planManualIntake(entries, form, null, prior, receipt, calendar)).toEqual({ kind: 'duplicate' });
        expect(planManualIntake(entries, { ...form, optIn: true }, null, prior, receipt, calendar))
            .toEqual({ kind: 'conflict' });
    });

    it.each(['receivedAt', 'dueAt', 'holidays'])('rejects browser supplied %s', key => {
        expect(planManualIntake([...entries, [key, 'other']], form, null, fresh, receipt, calendar))
            .toEqual({ kind: 'invalid' });
    });

    it.each(['contact', 'lender'])('does not issue a deadline for %s', service => {
        const other = { ...form, service } as AgentFormEnvelope;
        expect(planManualIntake(entries, other, null, fresh, receipt, calendar)).toEqual({ kind: 'invalid' });
    });

    const unknown = { ...form, state: null, bucket: 'moving_destination_unknown' } as const;
    const request = [...customer, ['vpcs_customer_intake_bucket', unknown.bucket]];
    const triage = planAgentForm(request, unknown, null, fresh);

    it('adds only the next business day deadline to verified unknown-destination triage', () => {
        expect(triage).toMatchObject({ kind: 'manual', state: null, owner: { role: 'regional-intake' } });
        expect(planManualIntake(request, unknown, null, fresh, receipt, calendar))
            .toStrictEqual({ ...triage, dueAt: '2026-03-09T21:00:00.000Z' });
    });

    it('requires explicit null destination for verified unknown triage', () => {
        const original = [request, unknown, null, fresh, receipt, calendar] as const;
        const expected = { ...retained, original, ownerByRegion: { STEPHANIE: 'default-owner' } };
        const plan = planManualIntake(...original);
        const row = { ...item, bucket: 'moving_destination_unknown', state: null, owner: 'default-owner' };
        expect(verifyManualIntakeReadback(plan, expected, { ...observed, queue: [row] })).toBe('verified');
        Reflect.deleteProperty(row, 'state');
        expect(verifyManualIntakeReadback(plan, expected, { ...observed, queue: [row] })).toBe('unverified');
    });

    it('preserves triage without a calendar or a matching original receipt', () => {
        expect(planManualIntake(request, unknown, null, fresh, receipt, null))
            .toStrictEqual({ ...triage, dueAt: null });
        expect(planManualIntake(request, unknown, null, fresh, { ...receipt, requestId: 'other' }, calendar))
            .toStrictEqual({ ...triage, dueAt: null });
    });

    it('rejects a supplied triage state and a missing matching state', () => {
        const forged = [...request, ['vpcs_destination_state', 'co']];
        expect(planManualIntake(forged, unknown, null, fresh, receipt, calendar)).toEqual({ kind: 'invalid' });
        expect(planManualIntake(forged, { ...unknown, state: 'CO' }, null, fresh, receipt, calendar))
            .toEqual({ kind: 'invalid' });
        const missing = [...customer, ['vpcs_customer_intake_bucket', form.bucket]];
        expect(planManualIntake(missing, { ...form, state: null }, null, fresh, receipt, calendar))
            .toEqual({ kind: 'invalid' });
    });

    it('does not issue another deadline for a duplicate or changed triage request', () => {
        if (triage.kind !== 'manual') throw new Error('Expected triage');
        const prior = { outcome: 'manual', binding: triage.binding } as const;
        expect(planManualIntake(request, unknown, null, prior, receipt, calendar)).toEqual({ kind: 'duplicate' });
        expect(planManualIntake(entries, form, null, prior, receipt, calendar)).toEqual({ kind: 'conflict' });
    });

    it.each([{ verified: false }, { service: 'contact' }, { service: 'lender' }, { service: undefined }])(
        'excludes unverified and non-agent triage %#', patch => {
            const invalid = { ...unknown, ...patch } as AgentFormEnvelope;
            expect(planManualIntake(request, invalid, null, fresh, receipt, calendar)).toEqual({ kind: 'invalid' });
        });

    describe.each(['placeholder', 'ineligible'] as const)('%s selected identity', status => {
        const partner = { ...scope, agentId: 'example-agent', revision: 'v1' };
        const area = { areaId: 'example-area', city: 'Boulder' };
        const selected = { ...form, bucket: 'chose_an_agent', original: { ...partner, verified: true, area } } as const;
        const current = { ...scope, verified: true, service: 'agent', area: { ...scope, ...area, verified: true },
            assignment: { ...partner, status } } as const;
        const answers = [...customer, ['vpcs_destination_state', 'co'], ['vpcs_customer_intake_bucket', selected.bucket]];
        const args = [answers, selected, current] as const;
        const first = planAgentForm(...args, fresh);

        const fallback = { ...item, bucket: 'chose_an_agent', area: { areaId: 'example-area', city: 'Boulder' } };
        const queueReadback = { ...observed, queue: [fallback] };

        it('verifies only an unassigned queue result for the retained fallback', () => {
            const original = [...args, fresh, receipt, calendar] as const;
            const plan = planManualIntake(...original);
            const expected = { ...retained, original };
            expect(verifyManualIntakeReadback(plan, expected, queueReadback)).toBe('verified');
            expect(verifyManualIntakeReadback(plan, retained, queueReadback)).toBe('unverified');
            for (const row of [
                { ...fallback, state: 'UT' }, { ...fallback, area: null },
                { ...fallback, area: { ...area, city: 'Denver' } },
                { ...fallback, area: { ...area, areaId: 'different' } },
            ]) {
                expect(verifyManualIntakeReadback(plan, expected, { ...observed, queue: [row] })).toBe('unverified');
            }
            for (const patch of [{ deals: ['deal'] }, { assignments: [partner.agentId] }]) {
                expect(verifyManualIntakeReadback(plan, expected, { ...queueReadback, ...patch })).toBe('unverified');
            }
            const eligible = { ...current, assignment: { ...partner, status: 'eligible' } } as const;
            const assigned = [answers, selected, eligible, fresh, receipt, calendar] as const;
            expect(verifyManualIntakeReadback(planManualIntake(...assigned), { ...retained, original: assigned },
                queueReadback)).toBe('unverified');
        });

        it('distinguishes a state-only selected fallback from explicit matching', () => {
            const stateOnly = { ...selected, original: { ...selected.original, area: null } };
            const original = [answers, stateOnly, { ...current, area: null }, fresh, receipt, calendar] as const;
            const plan = planManualIntake(...original);
            const expected = { ...retained, original };
            const row = { ...fallback, area: null };
            expect(verifyManualIntakeReadback(plan, expected, { ...observed, queue: [row] })).toBe('verified');
            expect(verifyManualIntakeReadback(plan, expected, observed)).toBe('unverified');
            expect(verifyManualIntakeReadback(plan, expected, queueReadback)).toBe('unverified');
        });

        it('rejects variable assignment evidence before reading accessors', () => {
            const original = structuredClone([...args, fresh, receipt, calendar] as const);
            const plan = planManualIntake(...original);
            const get = vi.fn().mockReturnValueOnce(status).mockReturnValue('eligible');
            Object.defineProperty(original[2].assignment, 'status', { get });
            expect(verifyManualIntakeReadback(plan, { ...retained, original }, queueReadback)).toBe('unverified');
            expect(get).not.toHaveBeenCalled();
        });

        it('adds only the original receipt deadline to the unassigned intake plan', () => {
            expect(first).toMatchObject({
                kind: 'plan', attempt: 1, request: { context: { assignment: { status } } },
                referral: { route: 'intake', agent: null, owner: { role: 'regional-intake' } },
            });
            expect(planManualIntake(...args, fresh, receipt, calendar))
                .toStrictEqual({ ...first, dueAt: '2026-03-09T21:00:00.000Z' });
        });

        it('preserves intake without a calendar or matching receipt', () => {
            expect(planManualIntake(...args, fresh, receipt, null)).toStrictEqual({ ...first, dueAt: null });
            expect(planManualIntake(...args, fresh, { ...receipt, requestId: 'other' }, calendar))
                .toStrictEqual({ ...first, dueAt: null });
        });

        it('never assigns a deadline to retries, duplicates or unresolved attempts', () => {
            if (first.kind !== 'plan') throw new Error('Expected intake plan');
            for (const outcome of ['no-write', 'committed', 'timeout', 'unknown'] as const) {
                const prior = { outcome, request: first.request, binding: first.binding, attempt: first.attempt };
                const result = planAgentForm(...args, prior);
                expect(planManualIntake(...args, prior, receipt, calendar)).toStrictEqual(result);
                if (outcome === 'no-write') expect(result).toMatchObject({ kind: 'plan', attempt: 2 });
                else expect(result.kind).toBe(outcome === 'committed' ? 'duplicate' : 'reconcile');
            }
        });

        it('keeps stale or invalid selection evidence out of manual intake', () => {
            const stale = { ...current, assignment: { ...current.assignment, revision: 'v2' } };
            expect(planManualIntake(answers, selected, stale, fresh, receipt, calendar)).toEqual({ kind: 'conflict' });
            expect(planManualIntake(answers, selected, null, fresh, receipt, calendar)).toEqual({ kind: 'invalid' });
            expect(planManualIntake(answers, { ...selected, original: null }, current, fresh, receipt, calendar))
                .toEqual({ kind: 'invalid' });
        });
    });

    it('passes through selected-agent decisions unchanged', () => {
        const partner = { ...scope, agentId: 'example-agent', revision: 'v1' };
        const selected = { ...form, bucket: 'chose_an_agent', original: { ...partner, verified: true, area: null } } as const;
        const current = { ...scope, verified: true, service: 'agent', area: null,
            assignment: { ...partner, status: 'eligible' } } as const;
        const answers = [...customer, ['vpcs_destination_state', 'co'], ['vpcs_customer_intake_bucket', selected.bucket]];
        const result = planAgentForm(answers, selected, current, fresh);
        expect(result.kind).toBe('plan');
        expect(planManualIntake(answers, selected, current, fresh, receipt, calendar)).toStrictEqual(result);
    });
});

describe('one resolved customer with separate Colorado matching and Florida referral requests', () => {
    const matchingInput = [[...entries, ['vpcs_destination_base', 'North Gate']], form, null, fresh] as const;
    const matching = planManualIntake(...matchingInput, receipt, calendar);
    const requestId = 'florida-request';
    const partner = { requestId, state: 'FL', agentId: 'fl-agent', revision: 'fl-v1' };
    const area = { areaId: 'fl-area', city: 'Tampa' };
    const selectedForm = { ...form, requestId, state: 'FL', bucket: 'chose_an_agent',
        original: { ...partner, verified: true, area } } as const;
    const selected = planAgentForm([...customer, ['mobilephone', '2025550100'], ['vpcs_destination_state', 'fl'],
        ['vpcs_customer_intake_bucket', 'chose_an_agent'], ['vpcs_destination_base', 'South Gate']], selectedForm, {
        requestId, state: 'FL', service: 'agent', verified: true,
        assignment: { ...partner, status: 'eligible' }, area: { ...area, requestId, state: 'FL', verified: true },
    }, fresh);
    const ownerByRegion = { ...retained.ownerByRegion, STEPHANIE: 'fl-owner' };
    const matchingExpected = { ...retained, ownerByRegion, original: [...matchingInput, receipt, calendar] as const };
    const expected = {
        ...retained, requestId, ownerByRegion, dealId: 'fl-deal',
        identityEvidence: { ...retained.identityEvidence, requestId, resolution: 'verified-existing' },
        original: {
            retainedBinding: JSON.stringify({
                requestId: 'florida-request', identity: { ...identity }, optIn: false,
                fields: { firstname: 'Alex', lastname: 'Example', email: 'alex@example.test', mobilephone: '2025550100',
                    vpcs_destination_base: 'South Gate', vpcs_destination_state: 'fl', vpcs_customer_intake_bucket: 'chose_an_agent' },
            }),
            target: { ...identity }, assignmentRevision: 'fl-v1', agentId: 'fl-agent',
            ...area, state: 'FL', region: 'STEPHANIE', title: 'Alex Example - Tampa, FL' },
    };
    const deal = { requestId, dealId: 'fl-deal', title: 'Alex Example - Tampa, FL', owner: 'fl-owner', service: 'agent' };
    const endpoint = ['deal', 'fl-deal'];
    const referral = {
        source: 'independent-readback', requestId, target: { ...identity }, assignmentRevision: 'fl-v1',
        coverage: { customers: 'complete', deals: 'complete', forward: 'complete', reverse: 'complete' },
        customers: [{ stableKey: 'customer', contactId: 'contact' }], deals: [deal],
        links: [
            { requestId, from: endpoint, role: 'customer', to: ['contact', 'contact'] },
            { requestId, from: ['contact', 'contact'], role: 'customer-referral', to: endpoint },
            { requestId, from: endpoint, role: 'assigned-agent', to: ['contact', 'fl-agent'] },
            { requestId, from: ['contact', 'fl-agent'], role: 'assigned-referral', to: endpoint },
            { requestId, from: endpoint, role: 'transaction-area', to: ['area', 'fl-area'] },
            { requestId, from: ['area', 'fl-area'], role: 'transaction-referral', to: endpoint },
        ],
    };

    it('verifies each request independently with only the Florida Deal assigned', () => {
        expect(verifyIntakeReadback(selected, expected, referral)).toBe('verified');
        expect(verifyManualIntakeReadback(matching, matchingExpected, observed)).toBe('verified');
    });

    it('rejects each sibling owner, customer proof and observation independently', () => {
        expect(verifyIntakeReadback(selected, expected, { ...referral, deals: [{ ...deal, owner: item.owner }] }))
            .toBe('unverified');
        expect(verifyManualIntakeReadback(matching, matchingExpected, { ...observed, queue: [{ ...item, owner: deal.owner }] }))
            .toBe('unverified');
        expect(verifyIntakeReadback(selected, { ...expected, identityEvidence: retained.identityEvidence }, referral))
            .toBe('unverified');
        expect(verifyManualIntakeReadback(matching, { ...matchingExpected, identityEvidence: expected.identityEvidence },
            observed)).toBe('unverified');
        expect(verifyIntakeReadback(selected, expected, observed)).toBe('unverified');
        expect(verifyManualIntakeReadback(matching, matchingExpected, referral)).toBe('unverified');
    });

    it('keeps the sibling Deal, Agent and receipt out of manual reconciliation', () => {
        for (const patch of [{ deals: referral.deals }, { assignments: [partner.agentId] }]) {
            expect(verifyManualIntakeReadback(matching, matchingExpected, { ...observed, ...patch })).toBe('unverified');
        }
        expect(verifyManualIntakeReadback(matching, { ...matchingExpected,
            original: [...matchingInput, { ...receipt, requestId }, calendar] }, observed)).toBe('unverified');
    });

    it.each(['vpcs_destination_state', 'vpcs_customer_intake_bucket', 'mobilephone', 'vpcs_destination_base'] as const)(
        'rejects sibling %s alone with the same customer and unchanged request IDs', field => {
            if (matching.kind !== 'manual' || selected.kind !== 'plan') throw new Error('Expected independent plans');
            const mixedMatching = structuredClone(matching);
            const mixedSelected = structuredClone(selected);
            Object.assign(mixedMatching.binding.fields, { [field]: selected.binding.fields[field] });
            Object.assign(mixedSelected.binding.fields, { [field]: matching.binding.fields[field] });
            expect(verifyManualIntakeReadback(mixedMatching, matchingExpected, observed)).toBe('unverified');
            expect(verifyIntakeReadback(mixedSelected, expected, referral)).toBe('unverified');
        });
});

it('compares matching against the original raw entries without rewriting them', () => {
    const original = [[...entries, ['mobilephone', '+1 (202) 555-0100']], form, null, fresh, receipt, calendar] as const;
    const raw = JSON.stringify(original);
    const candidate = (mobile: string) => planManualIntake([...entries, ['mobilephone', mobile]],
        form, null, fresh, receipt, calendar);
    expect(verifyManualIntakeReadback(candidate('+12025550100'), { ...retained, original }, observed)).toBe('verified');
    expect(verifyManualIntakeReadback(candidate('+12025550101'), { ...retained, original }, observed)).toBe('unverified');
    expect(JSON.stringify(original)).toBe(raw);
});
