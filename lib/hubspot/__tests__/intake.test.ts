import { describe, expect, it, vi } from 'vitest';
import { planAgentIntake, type AgentIntakeContext } from '../intake';

vi.mock('server-only', () => ({}));

const scope = { requestId: 'example-request', state: 'CO' };
const partner = { agentId: 'example-agent', revision: 'v1' };
const area = { ...scope, verified: true, areaId: 'example-area', city: ' Boulder ' } as const;
const context: AgentIntakeContext = {
    ...scope,
    verified: true,
    service: 'agent',
    original: { ...scope, ...partner, verified: true, area: { areaId: 'example-area', city: 'Boulder' } },
    assignment: { ...scope, ...partner, status: 'eligible' },
    area,
};
function withoutArea(state: string | null): AgentIntakeContext {
    return {
        ...context, state, area: null,
        original: { ...context.original, state, area: null },
        assignment: { ...context.assignment, state },
    };
}

const values = { name: ' Alex Example ', email: ' Alex@Example.test ' };
const fresh = { outcome: 'new' } as const;

function initialPlan() {
    const result = planAgentIntake(context, values, fresh);
    if (result.kind !== 'plan') throw new Error('Expected an intake plan');
    return result;
}

describe('agent intake', () => {
    it('keeps assignment on the referral and contact fields separate', () => {
        const { referral, request, attempt } = initialPlan();
        expect(attempt).toBe(1);
        expect(request.values).toEqual({ name: 'Alex Example', email: 'alex@example.test' });
        expect(referral).toEqual({
            title: 'Alex Example - Boulder, CO',
            owner: { role: 'regional-intake', region: expect.any(String) },
            route: 'selected-agent',
            customer: { role: 'customer', email: 'alex@example.test' },
            agent: { role: 'assigned-agent', id: 'example-agent' },
            area: { role: 'transaction-area', id: 'example-area' },
        });
    });

    it('uses the state alone without an area and resolves a different territory', () => {
        const other = { ...withoutArea('FL'), state: ' fl ' };
        const result = planAgentIntake(other, { ...values, phone: ' +1 202 555 0100 ' }, fresh);
        expect(result).toMatchObject({
            kind: 'plan', request: { values: { phone: '+12025550100' } },
            referral: { title: 'Alex Example - FL', area: null },
        });
        if (result.kind === 'plan') {
            expect(result.referral.owner.region).not.toBe(initialPlan().referral.owner.region);
        }
    });

    it.each(['placeholder', 'ineligible'] as const)('routes %s to accountable intake', status => {
        const assignment = { ...context.assignment, status };
        expect(planAgentIntake({ ...context, assignment }, values, fresh)).toMatchObject({
            kind: 'plan', referral: { route: 'intake', agent: null, owner: initialPlan().referral.owner },
        });
    });

    it.each([
        { email: '' }, { email: 'bad' }, { email: undefined }, { name: '  ' }, { phone: 'bad' },
        { agentId: 'other' }, { areaId: 'other' }, { owner: 'other' }, { requestId: 'other' },
        { service: 'lender' }, { state: 'FL' }, { environment: 'production' },
    ])('rejects malformed or unauthorized values %#', patch => {
        const submitted = { ...values, ...patch };
        expect(planAgentIntake(context, submitted as typeof values, fresh)).toEqual({ kind: 'invalid' });
    });

    it.each([
        { verified: false }, { requestId: ' ' }, { service: 'lender' }, { state: 'ZZ', area: null,
            assignment: { ...context.assignment, state: 'ZZ' } },
        { assignment: { ...context.assignment, requestId: 'other' } },
        { assignment: { ...context.assignment, agentId: ' ' } },
        { area: { ...context.area, verified: false } },
        { area: { ...context.area, requestId: 'other' } },
        { area: { ...context.area, state: 'FL' } },
        { area: { ...context.area, city: ' ' } },
    ])('rejects invalid context or another service %#', patch => {
        const input = { ...context, ...patch } as AgentIntakeContext;
        expect(planAgentIntake(input, values, fresh)).toEqual({ kind: 'invalid' });
    });

    it.each([
        'A\ud800B', 'A\udc00B',
        'A\0B', 'A\u2028B', 'A\u2029B', 'A\u202eB', '\u2066Alex\u2069', 'Alex\n',
        '\u200b', '\u034f', '\u3164', '\u2800', '\u0301', '\ufeff', '\ufe0f',
    ])('rejects unsafe names and cities before title construction %#', text => {
        expect(planAgentIntake(context, { ...values, name: text }, fresh).kind).toBe('invalid');
        const original = { ...context.original, area: { areaId: area.areaId, city: text } };
        const input = { ...context, original, area: { ...area, city: text } };
        expect(planAgentIntake(input, values, fresh).kind).toBe('invalid');
    });

    it('preserves a valid surrogate pair in a name', () => {
        expect(planAgentIntake(context, { ...values, name: '𠮷田' }, fresh))
            .toMatchObject({ referral: { title: '𠮷田 - Boulder, CO' } });
    });

    it('preserves visible multilingual names', () => {
        expect(planAgentIntake(context, { ...values, name: ' Zoë 李 ' }, fresh))
            .toMatchObject({ referral: { title: 'Zoë 李 - Boulder, CO' } });
    });

    it.each(['\ufb02', 'ſC', 'ZZ', ' ', '', 'Colorado', 'C0'])('rejects supplied state %#', state => {
        expect(planAgentIntake(withoutArea(state), values, fresh)).toEqual({ kind: 'invalid' });
    });

    it('reserves manual triage for explicit verified absence', () => {
        const input = withoutArea(null);
        expect(planAgentIntake(input, values, fresh)).toEqual({
            kind: 'triage', owner: { role: 'regional-intake', region: expect.any(String) },
        });
        for (const patch of [{ state: undefined }, { area }, { verified: false }]) {
            expect(planAgentIntake({ ...input, ...patch } as AgentIntakeContext, values, fresh).kind)
                .toBe('invalid');
        }
    });

    it.each([
        { assignment: { ...context.assignment, agentId: 'another-agent' } },
        { assignment: { ...context.assignment, revision: 'v2' } },
        { area: { ...area, areaId: 'another-area' } },
        { area: { ...area, city: 'Denver' } },
        { area: null },
    ])('rejects changed same-state selection before any attempt %#', patch => {
        expect(planAgentIntake({ ...context, ...patch }, values, fresh)).toEqual({ kind: 'conflict' });
    });

    it.each([
        undefined, { ...context.original, verified: false },
        { ...context.original, requestId: 'another-request' }, { ...context.original, state: 'FL' },
    ])('requires independent verified original selection %#', original => {
        expect(planAgentIntake({ ...context, original } as AgentIntakeContext, values, fresh).kind)
            .toBe('invalid');
    });

    it('permits one retry with explicit no-write evidence', () => {
        const { request, attempt } = initialPlan();
        const prior = { outcome: 'no-write', request, attempt } as const;
        const retry = planAgentIntake(context, { ...values, phone: ' ' }, prior);
        expect(retry).toMatchObject({ kind: 'plan', attempt: 2, request });
        expect(planAgentIntake(context, values, { ...prior, attempt: 2 })).toEqual({ kind: 'reconcile' });
    });

    it.each(['timeout', 'unknown', 'committed'] as const)('holds a %s replay', outcome => {
        const { request, attempt } = initialPlan();
        expect(planAgentIntake(context, values, { outcome, request, attempt }))
            .toEqual({ kind: outcome === 'committed' ? 'duplicate' : 'reconcile' });
    });

    it('rejects conflicts in customer, area or assignment on retry', () => {
        const { request, attempt } = initialPlan();
        const prior = { outcome: 'no-write', request, attempt } as const;
        const changed = { ...context.assignment, agentId: 'other' };
        expect(planAgentIntake(context, { ...values, name: 'Other Example' }, prior).kind).toBe('conflict');
        expect(planAgentIntake({ ...context, area: null }, values, prior).kind).toBe('conflict');
        expect(planAgentIntake({ ...context, assignment: changed }, values, prior).kind).toBe('conflict');
    });

    it('fails closed on missing or incomplete evidence', () => {
        // @ts-expect-error Simulate a caller omitting evidence at runtime.
        expect(planAgentIntake(context, values)).toEqual({ kind: 'invalid' });
        // @ts-expect-error A no-write claim alone cannot authorize a retry.
        expect(planAgentIntake(context, values, { outcome: 'no-write' })).toEqual({ kind: 'invalid' });
    });
});

it('keeps city length independent and never upgrades a formatted prior request to retry evidence', () => {
    const city = 'A'.repeat(121);
    const updated = { ...context, area: { ...area, city },
        original: { ...context.original, area: { areaId: area.areaId, city } } };
    expect(planAgentIntake(updated, values, fresh).kind).toBe('invalid');
    const raw = { ...values, phone: '+1 202 555 0100' };
    const plan = planAgentIntake(context, raw, fresh);
    if (plan.kind !== 'plan') throw new Error('Expected selected plan');
    const request = { ...plan.request, values: { ...plan.request.values, phone: raw.phone } };
    expect(planAgentIntake(context, raw, { outcome: 'no-write', attempt: 1, request }).kind).toBe('conflict');
});
