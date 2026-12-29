import { describe, expect, it, vi } from 'vitest';
import { planAgentForm } from '../agentForm';
import { mapAgentCallback, splitCustomerCallback, uniqueCallbackFields } from '../customerCallback';
import { resolveIntakeOwner } from '../intake';
import { planLenderIntake } from '../lenderIntake';

vi.mock('server-only', () => ({}));

const bridge = {
    form_instance_id: '00000000-0000-4000-8000-000000000001',
    attempt_id: '00000000-0000-4000-8000-000000000002',
    view_id: '00000000-0000-4000-8000-000000000003',
    measurement_version: 2,
};
const target = { environment: 'offline', account: 'example', form: 'agent', revision: 'v1' };
const agent = Object.entries({
    firstname: 'Alex', lastname: 'Example', email: 'alex@example.test',
    vpcs_destination_state: 'co', vpcs_customer_intake_bucket: 'asked_to_be_matched',
});
const planAgent = (entries: unknown) => planAgentForm(entries, {
    verified: true, requestId: 'agent-request', original: null, expected: target, observed: target,
    service: 'agent', bucket: 'asked_to_be_matched', state: 'CO',
}, null, { outcome: 'new' });

const lender = Object.entries({ firstName: 'Alex', lastName: 'Example', email: 'alex@example.test' });
const scope = { requestId: 'lender-request', target: { ...target, form: 'lender' }, service: 'lender' };
const request = {
    ...scope, source: 'contact_lender', state: 'CO', customerKey: 'customer-key',
    fields: { firstName: 'Alex', lastName: 'Example', email: 'alex@example.test', phone: null },
    choice: { kind: 'matching' }, optIn: null,
};
const original = JSON.stringify(request);
const verified = { ...scope, verified: true, matches: 1 };
const identityEvidence = {
    source: 'independent-server', coverage: 'complete', resolution: 'verified-existing', revision: 'v1',
    requestId: scope.requestId, target: scope.target, customerKey: request.customerKey, contactId: 'customer',
    distinctIdentities: 1, unresolved: 0, conflicts: 0,
};
const customerBinding = JSON.stringify(identityEvidence);
const receivedAt = '2026-03-06T15:00:00Z';
const dueAt = '2026-03-09T21:00:00.000Z';
const owner = { ...resolveIntakeOwner('CO'), ownerId: 'owner' };
const plan = {
    requestId: scope.requestId, service: 'lender', state: 'CO', customer: { role: 'customer', contactId: 'customer' },
    owner, kind: 'manual', lender: null, dueAt,
};
const server = {
    ...scope, authenticated: true, invocationId: 'holder',
    acceptance: { ...verified, source: 'independent-server', status: 'accepted', original, receivedAt, customerBinding },
    customer: { ...verified, customerKey: request.customerKey, contactId: 'customer', unresolved: 0, conflicts: 0,
        currentIdentityRevision: 'v1', identityEvidence },
    ownership: { ...verified, region: owner.region, ownerId: owner.ownerId, pipeline: 'lender' },
    current: null, calendar: { verified: true, from: '2026-03-06', through: '2026-03-10', holidays: [] },
    deadline: { ...verified, receivedAt, dueAt },
    writer: { ...scope, source: 'durable-claim', status: 'initial-grant', matches: 1, holderId: 'holder',
        retained: original, customerBinding, originalSelection: JSON.stringify({ service: 'lender', receivedAt, plan }) },
};
const planLender = (fields: unknown) => planLenderIntake({ ...request, fields }, server);

describe('customer callback before service mapping', () => {
    it.each([
        ['measured', Object.entries(bridge), bridge],
        ['disabled', [], null],
        ['recovery', [], null],
        ['partial', Object.entries({ attempt_id: 'other' }), null],
        ['wrong version', Object.entries({ ...bridge, measurement_version: '2' }), null],
        ['invalid ID', Object.entries({ ...bridge, view_id: {} }), null],
        ['duplicate telemetry', [...Object.entries(bridge), ...Object.entries(bridge)], null],
    ] as const)('isolates %s without changing either request', (_, metadata, measurement) => {
        const a = splitCustomerCallback([...agent, ...metadata]);
        const l = splitCustomerCallback([...lender, ...metadata]);
        expect(a).toStrictEqual({ business: agent, measurement });
        expect(l).toStrictEqual({ business: lender, measurement });
        expect(planAgent(a.business)).toMatchObject({ kind: 'manual', binding: { requestId: 'agent-request' } });
        expect(planLender(uniqueCallbackFields(l.business))).toStrictEqual(plan);
    });

    it.each(['email', 'owner', 'Attempt_id', 'nested'])('preserves %s for strict rejection', key => {
        const extra = [key, key === 'nested' ? bridge : 'alex@example.test'] as const;
        for (const fields of [agent, lender]) {
            const { business } = splitCustomerCallback([extra, ...Object.entries(bridge), ...fields]);
            expect(business).toStrictEqual([extra, ...fields]);
            if (fields === agent) expect(planAgent(business)).toEqual({ kind: 'invalid' });
            else expect(planLender(uniqueCallbackFields(business))).toEqual({ kind: 'hold', reason: 'request' });
        }
    });

    it('does not relax either planner for unsplit evidence', () => {
        expect(planAgent([...agent, ['attempt_id', bridge.attempt_id]])).toEqual({ kind: 'invalid' });
        expect(planLender({ ...request.fields, ...bridge })).toEqual({ kind: 'hold', reason: 'request' });
    });
});

describe('admitted selected-agent callback', () => {
    const reference = 'aaaaaaaa-0000-4000-8000-000000000004';
    const caller = ['submission_attempt_id', reference] as const;
    const core = Object.entries({
        firstname: 'Alex', lastname: 'Example', email: 'alex@example.test',
        vpcs_destination_state: 'co', vpcs_customer_intake_bucket: 'chose_an_agent',
    });
    const scope = { requestId: 'server-request', state: 'CO' };
    const partner = { agentId: 'example-agent', revision: 'v1' };
    const area = { areaId: 'city', city: 'Boulder' };
    const selected = (entries: unknown) => planAgentForm(entries, {
        ...scope, verified: true, expected: target, observed: target, service: 'agent', bucket: 'chose_an_agent',
        original: { ...scope, ...partner, area, verified: true },
    }, {
        ...scope, verified: true, service: 'agent', area: { ...scope, ...area, verified: true },
        assignment: { ...scope, ...partner, status: 'eligible' },
    }, { outcome: 'new' });

    it('matches the independent caller reference without changing the native request', () => {
        const native = selected(core);
        expect(native).toMatchObject({ kind: 'plan', binding: { requestId: 'server-request' } });
        expect(selected([...core, caller])).toEqual({ kind: 'invalid' });
        for (const metadata of [bridge, null]) {
            const mapped = mapAgentCallback([...core, caller, ...Object.entries(metadata ?? {})], reference);
            expect(mapped).toStrictEqual({ business: core, measurement: metadata });
            expect(selected(mapped?.business)).toStrictEqual(native);
        }
    });

    it('holds missing, repeated, conflicting or malformed references even with analytics', () => {
        const other = ['submission_attempt_id', bridge.attempt_id] as const;
        for (const refs of [[], [caller, caller], [caller, other], [other], [[caller[0], 42] as const]]) {
            expect(mapAgentCallback([...core, ...refs, ...Object.entries(bridge)], reference)).toBeNull();
        }
        for (const value of ['', ' ', 'invalid', reference.toUpperCase(), reference + ' ']) {
            expect(mapAgentCallback([...core, [caller[0], value]], value)).toBeNull();
        }
        expect(mapAgentCallback([...core, caller], bridge.attempt_id)).toBeNull();
    });

    it.each(['email', 'captchaToken', 'spam', 'legacy'])('keeps %s in order for strict rejection', key => {
        const extra = [key, 'example'] as const;
        const mapped = mapAgentCallback([extra, caller, ...Object.entries(bridge), ...core], reference);
        expect(mapped?.business).toStrictEqual([extra, ...core]);
        expect(selected(mapped?.business)).toEqual({ kind: 'invalid' });
    });
});
