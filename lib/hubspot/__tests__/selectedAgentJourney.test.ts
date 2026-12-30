import { randomUUID } from 'node:crypto';
import { measureForm } from '../../analytics/form-measurement';
import { splitCustomerCallback } from '../customerCallback';
import { expect, it, vi } from 'vitest';
import { confirmSelectedAgent, type SelectedAgentCommit } from '../confirmSelectedAgent';
import { claimSelectedAgent, type SelectedAgentClaim, type SelectedAgentClaimStore } from '../claimSelectedAgent';
import { projectWebsiteAgent } from '../websiteAgent';
import { readNativeSubmission } from '../nativeSubmission';
import { planSelectedAgentForm, withdrawnAgentContext } from '../selectedAgentForm';
import { verifyIntakeReadback } from '../intakeReadback';

vi.mock('server-only', () => ({}));
// Predetermine independent fixture holder IDs without reading the winning receipt.
vi.mock('node:crypto', () => ({ randomUUID: vi.fn() }));
vi.mock('../../analytics/client', () => ({ captureAnalyticsEvent: vi.fn() }));
vi.mock('posthog-js', () => ({ default: { has_opted_out_capturing: () => false } }));
vi.mock(import('../../analytics/measurement'), async importOriginal => ({
    ...await importOriginal(), canMeasureView: () => true,
}));

// Independently authored readback. No values are copied from the planner or claim.
function observation(customerId = 'customer-contact', agentId = 'agent-contact', owner = 'regional-admin') {
    const requestId = 'example-request';
    const deal = ['deal', 'example-deal'];
    const customer = ['contact', customerId];
    const agent = ['contact', agentId];
    const area = ['area', 'boulder-city'];
    return {
        source: 'independent-readback', requestId, assignmentRevision: 'assignment-v1',
        target: { environment: 'offline', account: 'sample', form: 'introduction', revision: 'form-v1' },
        coverage: { customers: 'complete', deals: 'complete', forward: 'complete', reverse: 'complete' },
        customers: [{ stableKey: 'customer-key', contactId: customerId }],
        deals: [{ requestId, dealId: 'example-deal', service: 'agent', owner, title: 'Alex Example - Boulder, CO' }],
        links: [
            { requestId, from: deal, role: 'customer', to: customer },
            { requestId, from: customer, role: 'customer-referral', to: deal },
            { requestId, from: deal, role: 'assigned-agent', to: agent },
            { requestId, from: agent, role: 'assigned-referral', to: deal },
            { requestId, from: deal, role: 'transaction-area', to: area },
            { requestId, from: area, role: 'transaction-referral', to: deal },
        ],
    };
}

function initial(value = observation()) {
    return { ...value, deals: value.deals.map(deal => ({
        ...deal, pipeline: 'Customer transactions', stage: 'New Lead', agentStatus: 'Pending', state: 'CO',
    })) };
}

function journey() {
    vi.mocked(randomUUID).mockReset().mockReturnValueOnce('00000000-0000-4000-8000-000000000001')
        .mockReturnValue('00000000-0000-4000-8000-000000000002');
    const scope = { requestId: 'example-request', state: 'CO' };
    const identity = { environment: 'offline', account: 'sample', form: 'introduction', revision: 'form-v1' };
    const selection = {
        ...scope, verified: true, identity, directoryVersion: 'directory-v1', assignmentRevision: 'assignment-v1',
        binding: { contact: 'agent-contact', areaId: 'front-range-coverage' },
        transaction: { areaId: 'boulder-city', city: 'Boulder' },
    } as const;
    const form = {
        ...scope, verified: true, service: 'agent', bucket: 'chose_an_agent', observed: { ...identity },
    } as const;
    const current = {
        ...scope, verified: true, service: 'agent', directoryVersion: 'directory-v1',
        coverageAreaId: 'front-range-coverage',
        assignment: { ...scope, agentId: 'agent-contact', revision: 'assignment-v1', status: 'eligible' },
        area: { ...scope, verified: true, areaId: 'boulder-city', city: 'Boulder' },
    } as const;
    const entries = [
        ['firstname', 'Alex'], ['lastname', 'Example'], ['email', 'alex@example.test'],
        ['vpcs_destination_state', 'co'], ['vpcs_customer_intake_bucket', 'chose_an_agent'],
    ];
    const input = [entries, selection, form, current, { outcome: 'new' }] as const;
    const region = 'BETH';
    const resolved = {
        requestId: 'example-request', customerKey: 'customer-key', contactId: 'customer-contact',
        currentIdentityRevision: 'resolution-v2',
        identityEvidence: {
            source: 'independent-server', coverage: 'complete', resolution: 'verified-existing',
            revision: 'resolution-v2', distinctIdentities: 1, unresolved: 0, conflicts: 0,
            requestId: 'example-request', target: { ...identity }, customerKey: 'customer-key', contactId: 'customer-contact',
        },
    };
    const customerBinding = JSON.stringify(resolved.identityEvidence);
    const accepted = {
        customerBinding,
        originalSelection: JSON.stringify({
            requestId: 'example-request', state: 'CO', verified: true, identity: { ...identity },
            directoryVersion: 'directory-v1', assignmentRevision: 'assignment-v1',
            binding: { contact: 'agent-contact', areaId: 'front-range-coverage' },
            transaction: { areaId: 'boulder-city', city: 'Boulder' },
        }),
        source: 'independent-server', status: 'accepted', matches: 1,
        binding: {
            requestId: 'example-request', identity: { ...identity }, optIn: null,
            fields: { firstname: 'Alex', lastname: 'Example', email: 'alex@example.test', mobilephone: '',
                vpcs_destination_state: 'co', vpcs_customer_intake_bucket: 'chose_an_agent' },
        },
    } as const;
    const expected = {
        accepted,
        requestId: 'example-request', customerKey: 'customer-key', contactId: 'customer-contact',
        currentIdentityRevision: 'resolution-v2',
        identityEvidence: {
            source: 'independent-server', coverage: 'complete', resolution: 'verified-existing',
            revision: 'resolution-v2', distinctIdentities: 1, unresolved: 0, conflicts: 0,
            requestId: 'example-request', target: { ...identity }, customerKey: 'customer-key', contactId: 'customer-contact',
        },
        dealId: 'example-deal', ownerByRegion: { [region]: 'regional-admin' },
        original: {
            retainedBinding: JSON.stringify(accepted.binding),
            target: { ...identity }, region, assignmentRevision: 'assignment-v1', agentId: 'agent-contact',
            areaId: 'boulder-city', city: 'Boulder', state: 'CO', title: 'Alex Example - Boulder, CO',
        },
    };
    const observed = initial();
    const plan = planSelectedAgentForm(...input);
    if (plan.kind !== 'plan') throw new Error('Expected selected-agent plan');
    expect(plan.referral).toMatchObject({
        route: 'selected-agent', title: 'Alex Example - Boulder, CO', owner: { role: 'regional-intake', region },
        agent: { role: 'assigned-agent', id: 'agent-contact' }, area: { role: 'transaction-area', id: 'boulder-city' },
    });

    // Separate synthetic commit input prepared before the claim. No write is performed.
    const commit: SelectedAgentCommit = {
        source: 'independent-commit', status: 'committed', requestId: 'example-request',
        holderId: '00000000-0000-4000-8000-000000000001',
        customerBinding, originalSelection: JSON.stringify(selection), retained: JSON.stringify(plan),
    };

    // One test-local receipt only. The external provider owns durability and atomic insertion.
    const receipts: SelectedAgentClaim[] = [];
    const store: SelectedAgentClaimStore = {
        async createIfAbsent(requestId, claim) {
            if (requestId !== scope.requestId) return { status: 'uncertain' };
            if (receipts.length) return { status: 'exists' };
            receipts.push(structuredClone(claim));
            return { status: 'created', requestId, claim: structuredClone(claim) };
        },
    };
    return { entries, selection, form, current, input, accepted, resolved, expected, observed, plan, commit,
        receipts, store, identity, customerBinding };
}

it('proposes once for Colorado coverage and confirms only the independently observed Boulder referral', async () => {
    const { entries, selection, form, current, input, accepted, resolved, expected, observed, plan, commit,
        receipts, store, identity, customerBinding } = journey();
    const submit = () => claimSelectedAgent(store, 1000, accepted, resolved, ...input);
    const results = await Promise.all([submit(), submit()]);
    const [receipt] = receipts;
    if (!receipt) throw new Error('Missing claim');
    expect(receipts).toHaveLength(1);
    expect(results.filter(result => result === 'hold')).toHaveLength(1);
    expect(results.find(result => result !== 'hold')).toEqual({
        initialDeal: { pipeline: 'Customer transactions', stage: 'New Lead', agentStatus: 'Pending', state: 'CO' },
        kind: 'propose-first-write', customerBinding, originalSelection: receipt.originalSelection, retained: receipt.retained,
    });
    expect(JSON.parse(receipt.originalSelection)).toEqual(selection);
    expect(JSON.parse(receipt.retained)).toEqual(plan);

    expect(verifyIntakeReadback(plan, expected, observation())).toBe('verified');
    expect(confirmSelectedAgent(receipt, commit, current, expected, observation())).toBe('hold');
    for (const field of ['pipeline', 'stage', 'agentStatus', 'state']) {
        const incomplete = initial();
        Reflect.deleteProperty(incomplete.deals[0]!, field);
        expect(confirmSelectedAgent(receipt, commit, current, expected, incomplete)).toBe('hold');
    }
    for (const patch of [{ state: 'AZ' }, { pipeline: 'lender' }, { stage: 'In Progress' },
        { agentStatus: 'Accepted' }, { dealId: 'other' }, { requestId: 'other' }]) {
        const changed = { ...observed, deals: observed.deals.map(deal => ({ ...deal, ...patch })) };
        expect(confirmSelectedAgent(receipt, commit, current, expected, changed)).toBe('hold');
    }
    const wrongTarget = { ...observed, target: { ...identity, environment: 'other' } };
    expect(confirmSelectedAgent(receipt, commit, current, expected, wrongTarget)).toBe('hold');
    expect(confirmSelectedAgent(receipt, commit, current, expected, observed)).toBe('verified');
    const mixed = initial();
    mixed.links.push(
        { requestId: 'other', from: ['deal', 'other'], role: 'assigned-agent', to: ['contact', 'customer-contact'] },
        { requestId: 'other', from: ['contact', 'customer-contact'], role: 'assigned-referral', to: ['deal', 'other'] },
    );
    expect(confirmSelectedAgent(receipt, commit, current, expected, mixed)).toBe('verified');

    const replacement = { ...expected, contactId: 'other', identityEvidence: { ...expected.identityEvidence,
        contactId: 'other' } };
    const changed = { customerBinding: JSON.stringify(replacement.identityEvidence) };
    const swapped = initial(observation('other'));
    expect(verifyIntakeReadback(plan, replacement, observation('other'))).toBe('verified');
    expect(confirmSelectedAgent(receipt, commit, current, replacement, swapped)).toBe('hold');
    expect(confirmSelectedAgent({ ...receipt, ...changed }, { ...commit, ...changed }, current, replacement, swapped))
        .toBe('hold');
    expect(confirmSelectedAgent(receipt, { ...commit, ...changed }, current, expected, observed)).toBe('hold');

    const pending = Object.defineProperty({ ...commit }, 'pending', { value: true });
    const conflict = Object.defineProperty({ ...receipt }, 'conflict', { value: true });
    expect.soft(confirmSelectedAgent(receipt, pending, current, expected, observed), 'hidden pending').toBe('hold');
    expect.soft(confirmSelectedAgent(conflict, commit, current, expected, observed), 'hidden conflict').toBe('hold');
    const status = vi.fn(() => 'committed');
    const holder = vi.fn(() => receipt.holderId);
    const statusAccessor = Object.defineProperty({ ...commit }, 'status', { get: status });
    const holderAccessor = Object.defineProperty({ ...receipt }, 'holderId', { get: holder });
    expect.soft(confirmSelectedAgent(receipt, statusAccessor, current, expected, observed)).toBe('hold');
    expect.soft(confirmSelectedAgent(holderAccessor, commit, current, expected, observed)).toBe('hold');
    expect.soft(status, 'commit status').not.toHaveBeenCalled();
    expect.soft(holder, 'winner holder').not.toHaveBeenCalled();

    for (const path of ['standalone', 'committed']) {
        const check = (value: unknown) => path === 'standalone'
            ? verifyIntakeReadback(plan, expected, value)
            : confirmSelectedAgent(receipt, commit, current, expected, value);
        const sample = path === 'standalone' ? observation : initial;
        const withheld = path === 'standalone' ? 'unverified' : 'hold';
        expect.soft(check(Object.create(sample())), path + ' inherited observation').toBe(withheld);
        const hidden = Object.defineProperty(sample(), 'conflict', { value: true });
        expect.soft(check(hidden), path + ' hidden conflict').toBe(withheld);

        const variable = sample();
        const [deal] = variable.deals;
        if (!deal) throw new Error('Missing synthetic Deal');
        const get = vi.fn().mockReturnValueOnce('regional-admin').mockReturnValue('other-regional-admin');
        Object.defineProperty(deal, 'owner', { get });
        expect.soft(check(variable), path + ' variable owner').toBe(withheld);
        expect.soft(get, path + ' owner getter').not.toHaveBeenCalled();
    }

    for (const identityEvidence of [
        { ...expected.identityEvidence, unresolved: 2 }, { ...expected.identityEvidence, revision: 'older' },
        { ...expected.identityEvidence, contactId: 'other' }, undefined,
    ]) {
        expect(confirmSelectedAgent(receipt, commit, current, { ...expected, identityEvidence }, observed)).toBe('hold');
    }
    const native = { ...expected.identityEvidence, resolution: 'verified-new-native' };
    expect(confirmSelectedAgent(receipt, commit, current, { ...expected, identityEvidence: native }, observed))
        .toBe('hold');
    const nativeBinding = JSON.stringify(native);
    const nativeAccepted = { ...accepted, customerBinding: nativeBinding };
    const nativeRows: SelectedAgentClaim[] = [];
    const nativeProposal = await claimSelectedAgent({
        async createIfAbsent(requestId, claim) {
            nativeRows.push(claim);
            return { status: 'created', requestId, claim };
        },
    }, 1000, nativeAccepted, { ...resolved, identityEvidence: native }, ...input);
    expect(nativeProposal).toMatchObject({ kind: 'propose-first-write', customerBinding: nativeBinding });
    const nativeCommit = { ...commit, holderId: '00000000-0000-4000-8000-000000000002', customerBinding: nativeBinding };
    expect(confirmSelectedAgent(nativeRows[0], nativeCommit, current,
        { ...expected, accepted: nativeAccepted, identityEvidence: native }, observed)).toBe('verified');
    expect(confirmSelectedAgent(receipt, null, current, expected, observed)).toBe('hold');
    expect(confirmSelectedAgent(null, commit, current, expected, observed)).toBe('hold');
    expect(confirmSelectedAgent(receipt, commit, current, expected, undefined)).toBe('hold');

    const newVersion = JSON.stringify({ ...selection, directoryVersion: 'directory-v2' });
    expect(confirmSelectedAgent({ ...receipt, originalSelection: newVersion },
        { ...commit, originalSelection: newVersion }, { ...current, directoryVersion: 'directory-v2' },
        expected, observed)).toBe('hold');
    for (const changed of [
        { ...accepted, originalSelection: newVersion },
        { ...accepted, binding: { ...accepted.binding, requestId: 'other-request' } },
        { ...accepted, binding: { ...accepted.binding, optIn: true } },
    ]) {
        expect(confirmSelectedAgent(receipt, commit, current, { ...expected, accepted: changed }, observed)).toBe('hold');
    }
    const newPlan = JSON.stringify({ ...plan, attempt: 2 });
    for (const patch of [
        { holderId: '00000000-0000-4000-8000-000000000002' }, { originalSelection: newVersion },
        { retained: newPlan }, { requestId: 'other-request' }, { status: 'uncertain' },
        { source: 'browser-callback' }, { status: 'initial-grant' },
    ]) {
        const altered = { ...commit, ...patch } as SelectedAgentCommit;
        expect(confirmSelectedAgent(receipt, altered, current, expected, observed)).toBe('hold');
    }
    for (const patch of [{ holderId: 'other' }, { originalSelection: newVersion }, { retained: newPlan }]) {
        expect(confirmSelectedAgent({ ...receipt, ...patch }, commit, current, expected, observed)).toBe('hold');
    }
    for (const patch of [{ originalSelection: newVersion }, { retained: newPlan }, { retained: '{' }]) {
        expect(confirmSelectedAgent({ ...receipt, ...patch }, { ...commit, ...patch }, current, expected, observed))
            .toBe('hold');
    }
    for (const changed of [
        { ...current, directoryVersion: 'directory-v2' },
        { ...current, coverageAreaId: 'another-coverage' },
        { ...current, assignment: { ...current.assignment, status: 'ineligible' as const } },
        { ...current, assignment: { ...current.assignment, agentId: 'other-agent' } },
        { ...current, assignment: { ...current.assignment, revision: 'other-revision' } },
        { ...current, area: { ...current.area, areaId: 'other-city' } },
    ]) {
        expect(confirmSelectedAgent(receipt, commit, changed, expected, observed)).toBe('hold');
    }
    const wrongRegion = { ...expected, original: { ...expected.original, region: 'other-region' },
        ownerByRegion: { 'other-region': 'regional-admin' } };
    expect(confirmSelectedAgent(receipt, commit, current, wrongRegion, observed)).toBe('hold');

    const relationships = observation();
    const invalid = [
        observation('alternate-contact'),
        observation(undefined, 'alternate-agent'),
        observation(undefined, undefined, 'alternate-owner'),
        { ...relationships, assignmentRevision: 'stale' },
        ...relationships.links.filter(edge => edge.to[0] === 'deal').map(reverse => ({
            ...relationships, links: relationships.links.filter(edge => edge !== reverse),
        })),
    ];
    for (const evidence of invalid) {
        expect(verifyIntakeReadback(plan, expected, evidence)).toBe('unverified');
        expect(confirmSelectedAgent(receipt, commit, current, expected, initial(evidence))).toBe('hold');
    }

    const stale = planSelectedAgentForm(entries, { ...selection, directoryVersion: 'directory-v2' }, form,
        { ...current, directoryVersion: 'directory-v2' }, {
            outcome: 'committed', originalSelection: receipt.originalSelection,
            binding: plan.binding, request: plan.request, attempt: plan.attempt,
        });
    expect(stale.kind).toBe('conflict');
});

it('keeps one selected referral when the callback bridge changes or is absent on recovery', async ({ onTestFinished }) => {
    vi.stubGlobal('location', new URL('http://127.0.0.1/contact-agent?form=agent&state=colorado&id=001000000000001'));
    onTestFinished(() => { vi.unstubAllGlobals(); });
    const { entries, selection, form, current, accepted, resolved, expected, observed, plan, commit, receipts, store }
        = journey();
    const measured = measureForm({
        path: '/contact-agent', id: crypto.randomUUID(), instances: new Map(), seen: new Set(), context: {},
    }, 'contact_agent');
    if (!measured) throw new Error('Expected measurement');
    const bridge = (recovery: boolean) => {
        const attempt = measured.attempt(recovery);
        if (!attempt) throw new Error('Expected attempt');
        return attempt.bridge();
    };
    const first = bridge(false);
    const changed = bridge(false);
    const recovery = bridge(true);
    expect(first).toMatchObject({ measurement_version: 2, attempt_id: expect.any(String) });
    expect(changed.attempt_id).not.toBe(first.attempt_id);
    expect(recovery).toStrictEqual({});

    const reserve = vi.spyOn(store, 'createIfAbsent');
    for (const metadata of [first, changed, recovery]) {
        const callback = { ...Object.fromEntries(entries), ...metadata };
        const { business, measurement } = splitCustomerCallback(Object.entries(callback));
        expect(measurement).toStrictEqual(metadata === recovery ? null : metadata);
        expect(business).toStrictEqual(entries);
        const input = [business, selection, form, current, { outcome: 'new' }] as const;
        expect(planSelectedAgentForm(...input)).toStrictEqual(plan);
        expect(plan.binding).toStrictEqual(accepted.binding);
        const result = await claimSelectedAgent(store, 1000, accepted, resolved, ...input);
        if (metadata === first) expect(result).toMatchObject({ kind: 'propose-first-write', retained: commit.retained });
        else expect(result).toBe('hold');
    }
    expect(reserve).toHaveBeenCalledTimes(3);
    expect(receipts).toHaveLength(1);
    for (const [key, claim] of reserve.mock.calls) {
        expect(key).toBe(accepted.binding.requestId);
        expect(claim).toMatchObject({ retained: commit.retained, originalSelection: accepted.originalSelection,
            customerBinding: accepted.customerBinding });
        for (const field of Object.keys(first)) expect(JSON.stringify(claim)).not.toContain(field);
    }
    expect(confirmSelectedAgent(receipts[0], commit, current, expected, observed)).toBe('verified');
});

it('binds the offline website answers from projection through one claim and independent confirmation', async () => {
    const base = journey();
    const { identity, current, resolved, customerBinding, receipts, store, observed } = base;
    const websiteProfile = { kind: 'offline-selected-website', verified: true, target: { ...identity, environment: 'offline' } } as const;
    const selection = { ...base.selection, websiteProfile };
    const form = { ...base.form, optIn: false };
    const attempt = 'aaaaaaaa-0000-4000-8000-000000000004';
    const callback = Object.entries({
        submission_attempt_id: attempt, firstName: 'Alex', lastName: 'Example', email: 'alex@example.test',
        state: 'CO', phone: '+1 (202) 555-0100', currentBase: 'North / A', destinationBase: 'Other City, AZ',
        howDidYouHear: 'Base Event', tellusMore: 'Expo\r\nHall B', additionalComments: 'Résumé\nCall later',
    });
    const projection = projectWebsiteAgent(callback, attempt, selection, form, current, 'Sam Example');
    if (!projection) throw new Error('Missing projected answers');
    const input = [projection.entries, selection, form, current, { outcome: 'new' }] as const;
    const extra = {
        vpcs_destination_base: 'Other City, AZ', vpcs_current_base: 'North / A', vpcs_how_heard: 'base_event',
        vpcs_how_heard_details: 'Expo\r\nHall B', vpcs_additional_comments: 'Résumé\nCall later',
    };
    const fields = { ...base.accepted.binding.fields, mobilephone: '+12025550100', ...extra };
    const binding = { ...base.accepted.binding, optIn: false, fields, websiteProfile };
    expect(JSON.parse(projection.retainedBinding)).toStrictEqual(binding);
    const lookup = { requestId: selection.requestId, target: identity, submissionKey: 'native-original' };
    const originalSelection = JSON.stringify(selection);
    const pin = { ...lookup, originalSelection, customerBinding, retainedBinding: projection.retainedBinding };
    const row = { ...lookup, originalSelection, status: 'accepted', optIn: false, entries: Object.entries(fields) } as const;
    const readOriginal = vi.fn(async () => ({
        source: 'native-submission', coverage: 'complete', matches: [row],
    } as const));
    const reader = { readOriginal };
    const core = [projection.entries, base.selection, form, current, { outcome: 'new' }] as const;
    expect(planSelectedAgentForm(...core).kind).toBe('invalid');
    expect(await readNativeSubmission(reader, { ...pin, originalSelection: base.commit.originalSelection },
        resolved, ...core)).toBe('hold');
    for (const target of [{ ...identity, revision: 'other' }, { ...identity, environment: 'live' }]) {
        const changed = { ...selection, websiteProfile: { ...websiteProfile, target } as typeof websiteProfile };
        expect(planSelectedAgentForm(projection.entries, changed, form, current, { outcome: 'new' }).kind).toBe('invalid');
    }
    const unverified = { ...selection, websiteProfile: { ...websiteProfile, verified: false } } as unknown as typeof selection;
    expect(await readNativeSubmission(reader, { ...pin, originalSelection: JSON.stringify(unverified) }, resolved,
        projection.entries, unverified, form, current, { outcome: 'new' })).toBe('hold');
    expect(withdrawnAgentContext(selection, form, {
        ...current, assignment: { ...current.assignment, status: 'ineligible' },
    })).toBeNull();
    expect(readOriginal).not.toHaveBeenCalled();
    for (const additional of [['vpcs_current_base', extra.vpcs_current_base], ['websiteProfile', 'offline-selected-website'],
        ['attempt_id', attempt], ['agent_id', 'agent-contact']]) {
        readOriginal.mockResolvedValueOnce({ source: 'native-submission', coverage: 'complete',
            matches: [{ ...row, entries: [...row.entries, additional as [string, string]] }] });
        expect(await readNativeSubmission(reader, pin, resolved, ...input)).toBe('hold');
    }
    const receipt = await readNativeSubmission(reader, pin, resolved, ...input);
    if (receipt === 'hold') throw new Error('Missing native receipt');
    expect(receipt.binding).toStrictEqual(binding);
    const plan = planSelectedAgentForm(...input);
    if (plan.kind !== 'plan') throw new Error('Missing selected plan');
    expect(plan.referral).toStrictEqual(base.plan.referral);
    const prior = { outcome: 'committed', originalSelection, binding: plan.binding,
        request: plan.request, attempt: plan.attempt } as const;
    expect(planSelectedAgentForm(projection.entries, selection, form, current, prior).kind).toBe('duplicate');
    const expected = { ...base.expected, accepted: receipt,
        original: { ...base.expected.original, retainedBinding: JSON.stringify(binding) } };
    const commit = { ...base.commit, originalSelection, retained: JSON.stringify(plan) };
    const reserve = vi.spyOn(store, 'createIfAbsent');
    for (const [key, value] of Object.entries(extra)) {
        const changed = { ...fields, [key]: key === 'vpcs_how_heard' ? 'google' : value + '!' };
        const entries = Object.entries(changed);
        readOriginal.mockResolvedValueOnce({ source: 'native-submission', coverage: 'complete', matches: [{ ...row, entries }] });
        expect(await readNativeSubmission(reader, pin, resolved, ...input)).toBe('hold');
        expect(planSelectedAgentForm(entries, selection, form, current, prior).kind).toBe('conflict');
        expect(await claimSelectedAgent(store, 1000, receipt, resolved, entries, selection, form, current,
            { outcome: 'new' })).toBe('hold');
    }
    expect(reserve).not.toHaveBeenCalled();
    const submit = () => claimSelectedAgent(store, 1000, receipt, resolved, ...input);
    const results = await Promise.all([submit(), submit()]);
    expect(results.filter(result => result !== 'hold')).toEqual([expect.objectContaining({
        kind: 'propose-first-write', retained: commit.retained, originalSelection,
    })]);
    expect(receipts).toHaveLength(1);
    expect(confirmSelectedAgent(receipts[0], commit, current, expected, observed)).toBe('verified');
    expect(confirmSelectedAgent(receipts[0], commit, current, { ...expected, original: {
        ...expected.original, retainedBinding: JSON.stringify({ ...binding, fields: {
            ...fields, vpcs_additional_comments: 'Changed',
        } }),
    } }, observed)).toBe('hold');
    expect(confirmSelectedAgent(receipts[0], commit, current, expected, initial(observation('other')))).toBe('hold');
    expect(confirmSelectedAgent(receipts[0], commit, { ...current, assignment: {
        ...current.assignment, status: 'ineligible',
    } }, expected, observed)).toBe('hold');
});
