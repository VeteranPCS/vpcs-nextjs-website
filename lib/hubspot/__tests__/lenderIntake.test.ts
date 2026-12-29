import { describe, expect, it, vi } from 'vitest';
import { territories } from '../../../config/routing/customer-admins.json';
import { planLenderIntake, type LenderRequest } from '../lenderIntake';

vi.mock('server-only', () => ({}));

const target = { environment: 'offline', account: 'example', form: 'lender-form', revision: 'form-v1' };
const scope = { requestId: 'example-request', target, service: 'lender' } as const;
const fields = { firstName: 'Alex', lastName: 'Example', email: 'alex@example.test', phone: null };
const choice = { kind: 'selected', lenderId: 'lender-one', revision: 'selection-v1' } as const;
const selected: LenderRequest = {
    ...scope, source: 'contact_lender', state: 'CO', customerKey: 'customer-key', fields, choice, optIn: null,
};
const matching: LenderRequest = { ...selected, choice: { kind: 'matching' } };
const regionFor = (state: string) => Object.entries(territories).find(([, codes]) => codes.includes(state))?.[0];
const receivedAt = '2026-03-06T15:00:00Z';
const dueAt = '2026-03-09T21:00:00.000Z';

function selectionSnapshot(manual: boolean, state: string, time = receivedAt, due = dueAt) {
    const common = {
        requestId: scope.requestId, service: 'lender', state, customer: { role: 'customer', contactId: 'customer-one' },
        owner: { role: 'regional-intake', region: regionFor(state), ownerId: 'regional-owner' },
    };
    const plan = manual ? { ...common, kind: 'manual', lender: null, dueAt: due } : {
        ...common, kind: 'plan', pipeline: 'lender', title: 'Alex Example - CO',
        lender: { role: 'assigned-lender', contactId: 'lender-one', revision: 'selection-v1' },
    };
    return JSON.stringify({ service: 'lender', receivedAt: time, plan });
}

// Server fixture authored separately from the candidate. No claim is created or consumed here.
function evidence(manual = false, state = 'CO', acceptedFields: Record<string, unknown> = {}) {
    const verified = { ...scope, verified: true, matches: 1 };
    const identityEvidence = {
        source: 'independent-server', coverage: 'complete', resolution: 'verified-existing',
        revision: 'resolution-v1', requestId: scope.requestId, target: { ...target },
        customerKey: 'customer-key', contactId: 'customer-one', distinctIdentities: 1, unresolved: 0, conflicts: 0,
    };
    const customerBinding = JSON.stringify(identityEvidence);
    const original = JSON.stringify({
        ...scope, source: 'contact_lender', state, customerKey: 'customer-key',
        fields: { firstName: 'Alex', lastName: 'Example', email: 'alex@example.test', phone: null, ...acceptedFields },
        choice: manual ? { kind: 'matching' } : { kind: 'selected', lenderId: 'lender-one', revision: 'selection-v1' },
        optIn: null,
    });
    return {
        ...scope, authenticated: true, invocationId: 'holder',
        acceptance: { ...verified, source: 'independent-server', status: 'accepted', original, receivedAt, customerBinding },
        customer: { ...verified, customerKey: 'customer-key', contactId: 'customer-one', unresolved: 0, conflicts: 0,
            currentIdentityRevision: 'resolution-v1', identityEvidence },
        ownership: { ...verified, region: regionFor(state), ownerId: 'regional-owner', pipeline: 'lender' },
        current: manual ? null : { ...verified, role: 'lender', state, lenderId: 'lender-one',
            revision: 'selection-v1', status: 'eligible' },
        calendar: manual ? { verified: true, from: '2026-03-06', through: '2026-03-10', holidays: [] } : null,
        deadline: manual ? { ...verified, receivedAt, dueAt } : null,
        writer: { ...scope, source: 'durable-claim', status: 'initial-grant', matches: 1,
            holderId: 'holder', retained: original, customerBinding, originalSelection: selectionSnapshot(manual, state) },
    };
}

describe('independently accepted lender requests', () => {
    it('plans a state-only lender referral without emitting customer fields or a delivery claim', () => {
        expect(planLenderIntake(selected, evidence())).toStrictEqual({
            requestId: scope.requestId, service: 'lender', state: 'CO', kind: 'plan',
            customer: { role: 'customer', contactId: 'customer-one' },
            owner: { role: 'regional-intake', region: regionFor('CO'), ownerId: 'regional-owner' },
            pipeline: 'lender', title: 'Alex Example - CO',
            lender: { role: 'assigned-lender', contactId: 'lender-one', revision: 'selection-v1' },
        });
    });

    it.each(['CO', 'FL', 'PR', 'DC'])('keeps explicit matching unassigned in %s', state => {
        expect(planLenderIntake({ ...matching, state }, evidence(true, state))).toStrictEqual({
            requestId: scope.requestId, service: 'lender', state, kind: 'manual', lender: null, dueAt,
            customer: { role: 'customer', contactId: 'customer-one' },
            owner: { role: 'regional-intake', region: regionFor(state), ownerId: 'regional-owner' },
        });
    });

    it.each([
        { service: 'agent' }, { source: 'contact_agent' }, { choice: null }, { choice: { kind: 'unknown' } },
        { loanPurpose: 'other' }, { areaId: 'city' }, { agentId: 'agent' }, { state: null },
        { fields: { ...fields, email: null } }, { fields: { ...fields, firstName: 'Alex\n' } },
    ])('holds missing or unsupported request values %#', patch => {
        expect(planLenderIntake({ ...selected, ...patch }, evidence())).toEqual({ kind: 'hold', reason: 'request' });
    });

    it.each([
        { fields: { ...fields, email: 'other@example.test' } }, { fields: { ...fields, phone: '2025550100' } },
        { fields: { ...fields, firstName: 'Taylor' } }, { optIn: true }, { customerKey: 'other' },
        { choice: matching.choice },
    ])('rejects changed accepted fields or intent %#', patch => {
        expect(planLenderIntake({ ...selected, ...patch }, evidence())).toEqual({ kind: 'hold', reason: 'acceptance' });
    });

    it.each([{ lenderId: 'other' }, { revision: 'selection-v2' }])('holds coordinated lender replacements %#', patch => {
        const proof = evidence();
        const candidate = { ...selected, choice: { ...choice, ...patch } };
        expect(planLenderIntake(candidate, { ...proof, current: { ...proof.current, ...patch } }))
            .toEqual({ kind: 'hold', reason: 'acceptance' });
    });

    it('holds a same-region state replacement against the retained selection', () => {
        const proof = evidence();
        expect(planLenderIntake({ ...selected, state: 'UT' }, { ...proof, current: { ...proof.current, state: 'UT' } }))
            .toEqual({ kind: 'hold', reason: 'acceptance' });
    });

    it.each([{ status: 'inactive' }, { status: 'placeholder' }, { matches: 2 }, { verified: false },
        { role: 'agent' }, { state: 'FL' }, { revision: 'old' }, { lenderId: 'other' }])(
        'never turns ineligible or mismatched evidence into an assignment or generic request %#', patch => {
            const proof = evidence();
            expect(planLenderIntake(selected, { ...proof, current: { ...proof.current, ...patch } }))
                .toEqual({ kind: 'hold', reason: 'eligibility' });
        });

    it.each([false, true])('requires one customer, regional owner and exclusive writer for manual=%s', manual => {
        const proof = evidence(manual);
        const input = manual ? matching : selected;
        for (const key of ['customer', 'ownership', 'writer', 'acceptance'] as const) {
            for (const patch of [{ matches: 2 }, { requestId: 'other' }, { target: { ...target, revision: 'old' } }]) {
                expect(planLenderIntake(input, { ...proof, [key]: { ...proof[key], ...patch } }))
                    .toEqual({ kind: 'hold', reason: key });
            }
        }
        for (const patch of [{ status: 'pending' }, { status: 'committed' }, { holderId: 'other' }, { retained: '{}' },
            { originalSelection: undefined }, { originalSelection: '' }, { originalSelection: '{}' }]) {
            expect(planLenderIntake(input, { ...proof, writer: { ...proof.writer, ...patch } }))
                .toEqual({ kind: 'hold', reason: 'writer' });
        }
        for (const patch of [{ region: regionFor('FL') }, { pipeline: 'agent' }, { ownerId: '' }]) {
            expect(planLenderIntake(input, { ...proof, ownership: { ...proof.ownership, ...patch } }))
                .toEqual({ kind: 'hold', reason: 'ownership' });
        }
        expect(planLenderIntake(input, { ...proof, customer: { ...proof.customer, unresolved: 1 } }))
            .toEqual({ kind: 'hold', reason: 'customer' });
    });

    it('rejects a one-second deadline even with a matching receipt', () => {
        const proof = evidence(true);
        const deadline = { ...proof.deadline, dueAt: '2026-03-06T15:00:01Z' };
        expect(planLenderIntake(matching, { ...proof, deadline })).toEqual({ kind: 'hold', reason: 'deadline' });
    });

    it.each([
        ['2026-03-06T15:00:00Z', '2026-03-06', '2026-03-10', ['2026-03-09'], '2026-03-10T21:00:00.000Z'],
        ['2026-12-31T17:00:00Z', '2026-12-31', '2027-01-04', ['2027-01-01'], '2027-01-04T22:00:00.000Z'],
        ['2026-11-01T01:30:00-04:00', '2026-11-01', '2026-11-02', [], '2026-11-02T22:00:00.000Z'],
    ] as const)('calculates 5 pm Eastern from %s and rejects stale deadlines', (time, from, through, holidays, due) => {
        const proof = evidence(true);
        const deadline = { ...scope, verified: true, matches: 1, receivedAt: time };
        const context = { ...proof, acceptance: { ...proof.acceptance, receivedAt: time },
            writer: { ...proof.writer, originalSelection: selectionSnapshot(true, 'CO', time, due) },
            calendar: { verified: true, from, through, holidays }, deadline };
        expect(planLenderIntake(matching, context)).toMatchObject({ kind: 'manual', lender: null, dueAt: due });
        expect(planLenderIntake(matching, { ...context, deadline: { ...deadline, dueAt: due } }))
            .toMatchObject({ kind: 'manual', dueAt: due });
        expect(planLenderIntake(matching, { ...context, deadline: { ...deadline, dueAt } }))
            .toEqual({ kind: 'hold', reason: 'deadline' });
    });

    it.each([null, undefined, { verified: false }, { from: '2026-03-07' }, { through: '2026-03-08' },
        { holidays: ['2026-02-30'] }])('retains the manual owner without verified coverage %#', patch => {
        const proof = evidence(true);
        const calendar = patch ? { ...proof.calendar, ...patch } : patch;
        expect(planLenderIntake(matching, { ...proof, calendar })).toMatchObject({
            kind: 'manual', lender: null, dueAt: null,
            owner: { role: 'regional-intake', region: regionFor('CO'), ownerId: 'regional-owner' },
        });
    });

    it('requires independently verified manual timing and no current selection', () => {
        const proof = evidence(true);
        for (const deadline of [null, { ...proof.deadline, receivedAt: dueAt }, { ...proof.deadline, dueAt: receivedAt }]) {
            expect(planLenderIntake(matching, { ...proof, deadline })).toEqual({ kind: 'hold', reason: 'deadline' });
        }
        expect(planLenderIntake(matching, { ...proof, current: evidence().current }))
            .toEqual({ kind: 'hold', reason: 'manual-context' });
    });

    it('holds untrusted, incomplete and accessor evidence without reading getters', () => {
        const get = vi.fn(() => 'eligible');
        const proof = evidence();
        const current = Object.defineProperty({ ...proof.current }, 'status', { get });
        for (const server of [undefined, { ...proof, authenticated: false }, { ...proof, current },
            Object.defineProperty(evidence(), 'conflict', { value: true })]) {
            expect(planLenderIntake(selected, server)).toEqual({ kind: 'hold', reason: 'authentication' });
        }
        expect(get).not.toHaveBeenCalled();
    });
});

describe.each([false, true])('lender contact parity, manual=%s', manual => {
    const input = manual ? matching : selected;
    const send = (patch: Record<string, unknown>, retained: Record<string, unknown> = {}) =>
        planLenderIntake({ ...input, fields: { ...fields, ...patch } }, evidence(manual, 'CO', retained));

    it('holds a fully attested phone-only request', () => {
        const phoneOnly = { email: null, phone: '2025550100' };
        expect(send(phoneOnly, phoneOnly)).toEqual({ kind: 'hold', reason: 'request' });
    });

    it.each([undefined, '', '  ', 'invalid', 'alex@example.test\n'])('requires a valid email %#', email => {
        expect(send({ email, phone: '2025550100' })).toEqual({ kind: 'hold', reason: 'request' });
    });

    it.each([undefined, null, '', '   '])('accepts email alone with optional phone representation %#', phone => {
        expect(send({ email: ' ALEX@example.test ', phone }, { phone: undefined }).kind)
            .toBe(manual ? 'manual' : 'plan');
    });

    it('compares normalized phone values without exposing them', () => {
        const formatted = { phone: ' +1 (202) 555-0100 ' };
        const normalized = { phone: '+12025550100' };
        expect(send(formatted, normalized)).toStrictEqual(send({}));
        expect(send(normalized, formatted)).toStrictEqual(send({}));
        expect(send(formatted, { phone: '+12025550101' })).toEqual({ kind: 'hold', reason: 'acceptance' });
        expect(send({ phone: '---' })).toEqual({ kind: 'hold', reason: 'request' });
    });

    it('binds both location hints to the request without changing routing or exposing them', () => {
        const hints = { currentBase: 'São José – East', destinationBase: 'O’Fallon / 東京, FL' };
        const raw = Object.freeze({ ...fields, currentBase: ' São José – East  ', destinationBase: ' O’Fallon / 東京, FL ' });
        const proof = evidence(manual, 'CO', hints);
        const before = structuredClone(proof);
        expect(planLenderIntake({ ...input, fields: raw }, proof)).toStrictEqual(send({}));
        expect(proof).toStrictEqual(before);
        expect(send({ currentBase: '   ', destinationBase: '' })).toStrictEqual(send({}));
        for (const key of ['currentBase', 'destinationBase']) {
            expect(send({ ...hints, [key]: 'Other' }, hints)).toEqual({ kind: 'hold', reason: 'acceptance' });
            expect(send({ ...hints, [key]: undefined }, hints)).toEqual({ kind: 'hold', reason: 'acceptance' });
            expect(send({ [key]: hints.currentBase })).toEqual({ kind: 'hold', reason: 'acceptance' });
        }
    });

    it.each(['currentBase', 'destinationBase'])('checks %s before and after trimming', key => {
        const maximum = 'é'.repeat(255);
        expect(send({ [key]: ' ' + maximum + ' ' }, { [key]: maximum })).toStrictEqual(send({}));
        for (const text of [maximum + 'x', 'City\n', '\u202eTown', 'A\0B', '\ud800', 12]) {
            expect(send({ [key]: text })).toEqual({ kind: 'hold', reason: 'request' });
        }
    });
});

it.each([false, true])('pins resolution to the accepted request and grant for manual=%s', manual => {
    const input = manual ? matching : selected;
    const proof = evidence(manual);
    const { customer, acceptance, writer } = proof;
    for (const patch of [{ contactId: 'alternate' }, { customerKey: 'alternate' }, { revision: 'later' },
        { resolution: 'verified-new-native' }]) {
        const identityEvidence = { ...customer.identityEvidence, ...patch };
        const changed = { ...customer, identityEvidence, currentIdentityRevision: identityEvidence.revision,
            contactId: identityEvidence.contactId, customerKey: identityEvidence.customerKey };
        const customerBinding = JSON.stringify(identityEvidence);
        expect(planLenderIntake(input, { ...proof, customer: changed })).toMatchObject({ kind: 'hold' });
        expect(planLenderIntake(input, { ...proof, customer: changed, writer: { ...writer, customerBinding } }))
            .toMatchObject({ kind: 'hold' });
        expect(planLenderIntake(input, { ...proof, customer: changed, acceptance: { ...acceptance, customerBinding } }))
            .toMatchObject({ kind: 'hold' });
    }
    for (const patch of [{ unresolved: 1 }, { conflicts: 1 }, { distinctIdentities: 2 }, { coverage: 'partial' },
        { requestId: 'other' }, { target: { ...target, environment: 'other' } }, { revision: 'stale' }]) {
        const identityEvidence = { ...customer.identityEvidence, ...patch };
        const customerBinding = JSON.stringify(identityEvidence);
        expect(planLenderIntake(input, { ...proof, customer: { ...customer, identityEvidence },
            acceptance: { ...acceptance, customerBinding }, writer: { ...writer, customerBinding } }))
            .toEqual({ kind: 'hold', reason: 'customer' });
    }
    for (const key of ['acceptance', 'writer'] as const) {
        const missing = structuredClone(proof);
        Reflect.deleteProperty(missing[key], 'customerBinding');
        expect(planLenderIntake(input, missing)).toMatchObject({ kind: 'hold' });
    }
});
