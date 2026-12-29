import { describe, expect, it, vi } from 'vitest';
import { defaultAdmin, territories } from '../../../config/routing/customer-admins.json';
import { planAgentForm, type AgentFormEnvelope, type AgentFormCurrent, type AgentFormEvidence } from '../agentForm';

vi.mock('server-only', () => ({}));

const identity = { environment: 'offline', account: 'example-account', form: 'example-form', revision: 'v1' };
const envelope = {
    requestId: 'example-request', original: null,
    verified: true, expected: identity, observed: { ...identity },
    service: 'agent', bucket: 'chose_an_agent', state: 'CO',
} as const;
const customer = { firstname: ' Alex ', lastname: ' Example ', email: 'alex@example.test' };
const fields = { ...customer, vpcs_customer_intake_bucket: envelope.bucket, vpcs_destination_state: 'co' };
const scope = { requestId: 'example-request', state: 'CO' };
const partner = { agentId: 'example-agent', revision: 'v1' };
const area = { areaId: 'example-area', city: 'Boulder' };
type Selection = {
    original: NonNullable<AgentFormEnvelope['original']>;
    current: AgentFormCurrent;
    evidence: AgentFormEvidence;
};
const selection: Selection = {
    original: { ...scope, ...partner, area, verified: true },
    current: {
        ...scope, verified: true, service: 'agent',
        area: { ...scope, ...area, verified: true },
        assignment: { ...scope, ...partner, status: 'eligible' },
    },
    evidence: { outcome: 'new' },
};
function submit(fields: object, trusted: AgentFormEnvelope, selected: Selection | null) {
    return planAgentForm(Object.entries(fields), { ...trusted, original: selected?.original ?? null },
        selected?.current ?? null, selected?.evidence ?? { outcome: 'new' });
}

const match = 'asked_to_be_matched';
const unknown = 'moving_destination_unknown';

describe('native agent field snapshot', () => {
    it('plans a verified selection without inferring opt-in or producing writes', () => {
        const result = submit(fields, envelope, selection);
        expect(result).toMatchObject({
            kind: 'plan', optIn: null,
            referral: { title: 'Alex Example - Boulder, CO', agent: { role: 'assigned-agent', id: partner.agentId } },
        });
        expect(Object.keys(result).sort()).toEqual(['attempt', 'binding', 'kind', 'optIn', 'referral', 'request']);
    });

    it.each(['dc', 'pr'])('cross-checks %s for a state-only selection', code => {
        const state = code.toUpperCase();
        const original = { ...selection.original, state, area: null };
        const assignment = { ...selection.current.assignment, state };
        const current = { ...selection.current, state, assignment, area: null };
        const input = { ...fields, vpcs_destination_state: code };
        expect(submit(input, { ...envelope, state }, { ...selection, current, original }))
            .toMatchObject({ kind: 'plan', referral: { title: 'Alex Example - ' + state, area: null } });
    });

    it.each([{ mobilephone: 'bad' }, { email: '' }, { owner: 'other' }, { vpcs_destination_state: 'zz' }])(
        'rejects unsupported matching answers %#', patch => {
            const input = { ...fields, vpcs_customer_intake_bucket: match, ...patch };
            const state = input.vpcs_destination_state.toUpperCase();
            expect(submit(input, { ...envelope, bucket: match, state }, null).kind).toBe('invalid');
        });

    it.each([true, false])('preserves explicit opt-in %s and mobilephone', optIn => {
        const input = { ...fields, mobilephone: ' +1 202 555 0100 ' };
        expect(submit(input, { ...envelope, optIn }, selection)).toMatchObject({
            kind: 'plan', optIn, request: { values: { phone: '+12025550100' } },
        });
    });

    const otherRegion = Object.keys(territories).find(region => region !== defaultAdmin);
    it.each([
        ['co', otherRegion], ['fl', defaultAdmin], ['dc', defaultAdmin], ['pr', defaultAdmin],
    ] as const)('keeps matching manual for %s', (code, region) => {
        const input = { ...fields, vpcs_destination_state: code, vpcs_customer_intake_bucket: match };
        const trusted = { ...envelope, bucket: match, state: code.toUpperCase(), optIn: false } as const;
        expect(region).toBeTruthy();
        expect(submit(input, trusted, null)).toStrictEqual({
            kind: 'manual', bucket: match, state: code.toUpperCase(), optIn: false,
            owner: { role: 'regional-intake', region }, binding: expect.any(Object),
        });
        expect(submit(input, trusted, selection).kind).toBe('invalid');
    });

    it('keeps an unknown destination manual and rejects contradictory state or assignment', () => {
        const input = { ...customer, vpcs_customer_intake_bucket: unknown };
        const trusted = { ...envelope, bucket: unknown, state: null } as const;
        expect(submit(input, trusted, null)).toStrictEqual({
            kind: 'manual', bucket: unknown, state: null, optIn: null,
            owner: { role: 'regional-intake', region: defaultAdmin }, binding: expect.any(Object),
        });
        expect(submit(input, trusted, selection).kind).toBe('invalid');
        expect(submit({ ...input, vpcs_destination_state: 'co' }, trusted, null).kind).toBe('invalid');
    });

    it('rejects browser routing overrides and a destination different from the verified state', () => {
        const input = { ...fields, vpcs_customer_intake_bucket: match };
        const manual = { ...envelope, bucket: match } as const;
        for (const patch of [{ region: defaultAdmin }, { owner: defaultAdmin }, { vpcs_destination_state: 'fl' }]) {
            expect(submit({ ...input, ...patch }, manual, null)).toEqual({ kind: 'invalid' });
        }
        expect(submit(customer, manual, null)).toEqual({ kind: 'invalid' });
    });

    it.each(['contact', 'lender'])('does not route %s service as a manual agent request', service => {
        const input = { ...fields, vpcs_customer_intake_bucket: match };
        const manual = { ...envelope, bucket: match, service } as AgentFormEnvelope;
        expect(submit(input, manual, null)).toEqual({ kind: 'invalid' });
    });

    it('withholds a second owner decision on repeat or coordinated destination change', () => {
        const input = { ...fields, vpcs_customer_intake_bucket: match };
        const manual = { ...envelope, bucket: match } as const;
        const first = submit(input, manual, null);
        if (first.kind !== 'manual') throw new Error('Expected manual intake');
        const evidence = { outcome: 'manual', binding: first.binding } as const;
        expect(planAgentForm(Object.entries(input), manual, null, evidence)).toEqual({ kind: 'duplicate' });
        const changed = Object.entries({ ...input, vpcs_destination_state: 'fl' });
        expect(planAgentForm(changed, { ...manual, state: 'FL' }, null, evidence)).toEqual({ kind: 'conflict' });
    });

    it.each(['agent_id', 'vpcs_requested_agent_email', 'area_key', 'region', 'owner', 'record_id',
        'request_token', 'service', 'optIn', 'lender_id', 'unsupported_answer'])('rejects extra %s', key => {
        expect(submit({ ...fields, [key]: 'other' }, envelope, selection)).toEqual({ kind: 'invalid' });
    });

    it.each([
        { firstname: ' ' }, { lastname: undefined }, { email: '' }, { email: 'invalid' },
        { mobilephone: 'bad' }, { firstname: 'Alex\0' }, { vpcs_destination_state: 'CO' },
        { vpcs_destination_state: 'fl' }, { vpcs_destination_state: 'ﬂ' }, { vpcs_destination_state: undefined },
        { vpcs_customer_intake_bucket: match }, { vpcs_customer_intake_bucket: undefined },
        { vpcs_customer_intake_bucket: 'lender' },
    ])('rejects invalid or conflicting fields %#', patch => {
        expect(submit({ ...fields, ...patch }, envelope, selection).kind).toBe('invalid');
    });

    it.each(['environment', 'account', 'form', 'revision'])('requires the expected %s', key => {
        const observed = { ...identity, [key]: 'different' };
        expect(submit(fields, { ...envelope, observed }, selection).kind).toBe('invalid');
    });

    it.each([{ verified: false }, { service: 'lender' }, { service: undefined }, { observed: undefined }])(
        'requires an independently verified agent envelope %#', patch => {
            expect(submit(fields, { ...envelope, ...patch } as AgentFormEnvelope, selection).kind)
                .toBe('invalid');
        });

    it('checks current state and defers stale selections and replays to the planner', () => {
        expect(submit(fields, envelope, null).kind).toBe('invalid');
        const current = { ...selection.current, state: 'FL' };
        expect(submit(fields, envelope, { ...selection, current }).kind).toBe('invalid');
        const original = { ...selection.original, revision: 'older' };
        expect(submit(fields, envelope, { ...selection, original }).kind).toBe('conflict');
        const first = submit(fields, envelope, selection);
        if (first.kind !== 'plan') throw new Error('Expected plan');
        const evidence = { outcome: 'committed', binding: first.binding, request: first.request, attempt: first.attempt } as const;
        expect(submit(fields, envelope, { ...selection, evidence })).toEqual({ kind: 'duplicate' });
    });

    it.each(['firstname', 'email', 'vpcs_customer_intake_bucket', 'vpcs_destination_state'])(
        'rejects repeated %s before conversion', key => {
            const entries = [...Object.entries(fields), [key, fields[key as keyof typeof fields]]];
            expect(planAgentForm(entries, trusted, selection.current, selection.evidence).kind).toBe('invalid');
        });

    const trusted = { ...envelope, original: selection.original };
    it('rejects pre-collapsed objects and malformed entries', () => {
        for (const input of [fields, [['email']], [...Object.entries(fields), ['__proto__', 'x']]]) {
            expect(planAgentForm(input, trusted, selection.current, selection.evidence).kind).toBe('invalid');
        }
    });

    it.each([true, 42, 'bad', null, []])('rejects malformed current context %#', current => {
        expect(planAgentForm(Object.entries(fields), trusted, current as unknown as AgentFormCurrent,
            selection.evidence)).toEqual({ kind: 'invalid' });
    });

    it('rejects a same-state selection from a different request', () => {
        expect(submit(fields, { ...envelope, requestId: 'other' }, selection).kind).toBe('invalid');
    });

    const parts = { ...fields, firstname: ' Alex Taylor ', lastname: 'Example' };
    function replay() {
        const first = submit(parts, envelope, selection);
        if (first.kind !== 'plan') throw new Error('Expected plan');
        const evidence = { outcome: 'no-write', binding: first.binding,
            request: first.request, attempt: first.attempt } as const;
        return { ...selection, evidence };
    }

    it('retains absent phone and normalized evidence through a JSON round trip', () => {
        const retry = replay();
        const evidence: AgentFormEvidence = JSON.parse(JSON.stringify(retry.evidence));
        expect(submit(parts, envelope, { ...selection, evidence })).toMatchObject({ kind: 'plan', attempt: 2 });
    });

    it('preserves normalized name parts and rejects the same full name repartitioned', () => {
        const retry = replay();
        expect(submit({ ...parts, firstname: 'Alex Taylor' }, envelope, retry))
            .toMatchObject({ kind: 'plan', attempt: 2 });
        expect(submit({ ...parts, firstname: 'Alex', lastname: 'Taylor Example' }, envelope, retry))
            .toEqual({ kind: 'conflict' });
    });

    it.each(['environment', 'account', 'form', 'revision'])('rejects coordinated %s changes on replay', key => {
        const changed = { ...identity, [key]: 'replacement' };
        expect(submit(parts, { ...envelope, expected: changed, observed: changed }, replay()).kind)
            .toBe('conflict');
    });

    it('rejects a coordinated same-state partner replacement on replay', () => {
        const retry = replay();
        const original = { ...retry.original, agentId: 'replacement' };
        const assignment = { ...retry.current.assignment, agentId: 'replacement' };
        const current = { ...retry.current, assignment };
        expect(submit(parts, envelope, { ...retry, original, current }).kind).toBe('conflict');
    });

    it.each([true, false])('rejects changing unknown consent to %s on replay', optIn => {
        expect(submit(parts, { ...envelope, optIn }, replay()).kind).toBe('conflict');
    });

    it('prevents switching a replay into manual matching or back to a selection', () => {
        const entries = Object.entries({ ...parts, vpcs_customer_intake_bucket: match });
        const manual = { ...envelope, bucket: match } as const;
        expect(planAgentForm(entries, manual, null, replay().evidence).kind).toBe('conflict');
        const first = planAgentForm(entries, manual, null, { outcome: 'new' });
        if (first.kind !== 'manual') throw new Error('Expected manual intent');
        const prior = { outcome: 'manual', binding: first.binding } as const;
        expect(planAgentForm(entries, manual, null, prior).kind).toBe('duplicate');
        expect(planAgentForm(Object.entries(parts), trusted, selection.current, prior).kind).toBe('conflict');
    });
});

describe('optional Destination Base/City', () => {
    const base = 'São José – O’Fallon / 東京 (West), FL';
    const answers = { ...fields, mobilephone: '2025550100', vpcs_destination_base: '  ' + base + '  ' };
    const manual = { ...envelope, bucket: match } as const;
    const matching = { ...fields, vpcs_customer_intake_bucket: match };

    it.each(['', '   '])('keeps blank text equivalent to absent for both routes %#', value => {
        expect(submit({ ...matching, vpcs_destination_base: value }, manual, null))
            .toStrictEqual(submit(matching, manual, null));
        expect(submit({ ...fields, vpcs_destination_base: value }, envelope, selection))
            .toStrictEqual(submit(fields, envelope, selection));
    });

    it.each(['selected', 'matching'])('enforces the trimmed location limit for %s', route => {
        const send = (value: string) => route === 'selected'
            ? submit({ ...answers, vpcs_destination_base: value }, envelope, selection)
            : submit({ ...matching, vpcs_destination_base: value }, manual, null);
        const limit = 'é'.repeat(255);
        expect(send('  ' + limit + '  ')).toMatchObject({ binding: { fields: { vpcs_destination_base: limit } } });
        expect(send('  ' + limit + 'x  ')).toStrictEqual({ kind: 'invalid' });
        for (const unsafe of ['\t' + limit, limit + '\r', limit + '\u2028']) {
            expect(send(unsafe)).toStrictEqual({ kind: 'invalid' });
        }
    });

    it('accepts all seven fields and changes only the normalized binding', () => {
        const plain = submit({ ...fields, mobilephone: answers.mobilephone }, envelope, selection);
        if (plain.kind !== 'plan') throw new Error('Expected selected plan');
        expect(submit(answers, envelope, selection)).toStrictEqual({
            ...plain, binding: { ...plain.binding, fields: { ...plain.binding.fields, vpcs_destination_base: base } },
        });
        const stateOnly = { ...selection, original: { ...selection.original, area: null },
            current: { ...selection.current, area: null } };
        expect(submit(answers, envelope, stateOnly)).toMatchObject({
            kind: 'plan', referral: { title: 'Alex Example - CO', area: null },
        });
    });

    it('keeps matching unassigned and detects changed or removed text on replay', () => {
        const entries = { ...matching, vpcs_destination_base: base };
        const first = submit(entries, manual, null);
        const plain = submit(matching, manual, null);
        if (first.kind !== 'manual' || plain.kind !== 'manual') throw new Error('Expected matching');
        expect(first).toStrictEqual({
            ...plain, binding: { ...plain.binding, fields: { ...plain.binding.fields, vpcs_destination_base: base } },
        });
        const prior = { outcome: 'manual', binding: first.binding } as const;
        expect(planAgentForm(Object.entries(entries), manual, null, prior).kind).toBe('duplicate');
        for (const value of ['', 'Other']) {
            expect(planAgentForm(Object.entries({ ...entries, vpcs_destination_base: value }), manual, null, prior).kind)
                .toBe('conflict');
        }
    });

    it('requires the original normalized text for selected retries', () => {
        const first = submit(answers, envelope, selection);
        if (first.kind !== 'plan') throw new Error('Expected selected plan');
        const evidence = { outcome: 'no-write', binding: first.binding, request: first.request, attempt: first.attempt } as const;
        const retry = { ...selection, evidence };
        expect(submit({ ...answers, vpcs_destination_base: base }, envelope, retry))
            .toMatchObject({ kind: 'plan', attempt: 2 });
        expect(submit({ ...answers, vpcs_destination_base: 'Other' }, envelope, retry).kind).toBe('conflict');
    });

    it.each(['\nBase', 'City\r', '\t', 'A\0B', 'A\u2028B', '\u202eCity', '\u200b', '\ud800', 42, null])(
        'rejects malformed free text before trimming %#', value => {
            expect(submit({ ...fields, vpcs_destination_base: value }, envelope, selection).kind).toBe('invalid');
        });

    it('rejects duplicate and unsupported native fields within the seven-pair limit', () => {
        const pairs = Object.entries({ ...matching, vpcs_destination_base: base });
        for (const key of ['vpcs_destination_base', 'vpcs_destination_city']) {
            expect(planAgentForm([...pairs, [key, base]], manual, null, { outcome: 'new' }).kind).toBe('invalid');
        }
    });
});

describe.each(['chose_an_agent', match] as const)('customer boundaries for %s', bucket => {
    const selected = bucket === 'chose_an_agent';
    const trusted = { ...envelope, bucket, optIn: true, original: selected ? selection.original : null };
    const kind = selected ? 'plan' : 'manual';
    const email = 'a'.repeat(60) + '@' + ('b'.repeat(60) + '.').repeat(2) + 'c'.repeat(12) + '.test';
    function run(patch: object, prior: AgentFormEvidence = { outcome: 'new' }) {
        const entries = Object.entries({ ...fields, vpcs_customer_intake_bucket: bucket, ...patch });
        return planAgentForm(entries, trusted, selected ? selection.current : null, prior);
    }

    it('allows both maximum name parts and a 200-character email after trimming', () => {
        const firstname = 'A'.repeat(120);
        const lastname = 'B'.repeat(120);
        expect(email).toHaveLength(200);
        const plan = run({ firstname: ' ' + firstname, lastname: lastname + ' ', email: ' ' + email });
        expect(plan).toMatchObject({ kind, binding: { fields: { firstname, lastname, email } } });
        if (plan.kind === 'plan') expect(plan.referral.title).toBe(firstname + ' ' + lastname + ' - Boulder, CO');
    });

    it.each([
        { firstname: 'A'.repeat(121) }, { lastname: 'B'.repeat(121) }, { email: 'x' + email },
        { email: '\n' + customer.email }, { email: '', mobilephone: '2025550100' },
        ...['5550100', '202555010', '0123456789', '+0123456789', '1234567890123456', '()',
            '\t2025550100', '2025550100\n', '202\u200b5550100'].map(mobilephone => ({ mobilephone })),
    ])('rejects invalid contact values %#', patch => {
        expect(run(patch).kind).toBe('invalid');
    });

    it.each(['2025550100', '+123456789012345'])('allows the phone boundary %s', mobilephone => {
        expect(run({ mobilephone })).toMatchObject({ kind, binding: { fields: { mobilephone } } });
    });

    it('freezes the canonical binding and compares replay without changing original evidence', () => {
        const mobilephone = ' +1 (202) 555-0100 ';
        const entries = Object.entries({ ...fields, vpcs_customer_intake_bucket: bucket, mobilephone });
        const raw = JSON.stringify(entries);
        const plan = planAgentForm(entries, trusted, selected ? selection.current : null, { outcome: 'new' });
        if (plan.kind !== 'plan' && plan.kind !== 'manual') throw new Error('Expected original');
        expect(JSON.stringify(entries)).toBe(raw);
        expect(plan.binding.fields.mobilephone).toBe('+12025550100');
        for (const part of [plan.binding, plan.binding.identity, plan.binding.fields]) expect(Object.isFrozen(part)).toBe(true);
        const prior: AgentFormEvidence = plan.kind === 'manual' ? { outcome: 'manual', binding: plan.binding }
            : { outcome: 'committed', binding: plan.binding, request: plan.request, attempt: plan.attempt };
        const retained = JSON.stringify(prior);
        expect(run({ mobilephone: '+12025550100' }, prior).kind).toBe('duplicate');
        for (const changed of ['12025550100', '+12025550101', '']) {
            expect(run({ mobilephone: changed }, prior).kind).toBe('conflict');
        }
        const legacy = { ...prior, binding: { ...prior.binding, fields: { ...prior.binding.fields, mobilephone } } };
        expect(run({ mobilephone }, legacy).kind).toBe('conflict');
        expect(JSON.stringify(prior)).toBe(retained);
    });
});
