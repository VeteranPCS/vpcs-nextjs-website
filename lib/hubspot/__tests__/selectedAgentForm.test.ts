import { describe, expect, it, vi } from 'vitest';
import {
    planSelectedAgentForm, type SelectedAgentCurrent, type SelectedAgentEvidence, type SelectedAgentRequest,
} from '../selectedAgentForm';
import { decideAgentAttempt } from '../attemptDecision';

vi.mock('server-only', () => ({}));

const scope = { requestId: 'example-request', state: 'CO' };
const identity = { environment: 'offline', account: 'example-account', form: 'example-form', revision: 'f1' };
const retained = {
    ...scope, verified: true, identity, directoryVersion: 'directory-v2',
    binding: { contact: 'example-agent', areaId: 'coverage-front-range' },
    assignmentRevision: 'assignment-v3',
    transaction: { areaId: 'transaction-boulder', city: 'Boulder' },
} satisfies SelectedAgentRequest;
const form = {
    ...scope, verified: true, observed: { ...identity }, service: 'agent', bucket: 'chose_an_agent',
} as const;
const current = {
    ...scope, verified: true, service: 'agent', directoryVersion: 'directory-v2',
    coverageAreaId: 'coverage-front-range',
    assignment: { ...scope, agentId: 'example-agent', revision: 'assignment-v3', status: 'eligible' },
    area: { ...scope, areaId: 'transaction-boulder', city: 'Boulder', verified: true },
} as const;
const entries = [
    ['firstname', 'Alex'], ['lastname', 'Example'], ['email', 'alex@example.test'],
    ['vpcs_destination_state', 'co'], ['vpcs_customer_intake_bucket', 'chose_an_agent'],
];
const resolved = {
    requestId: scope.requestId, customerKey: 'customer', contactId: 'contact', currentIdentityRevision: 'resolution-v2',
    identityEvidence: {
        source: 'independent-server', coverage: 'complete', resolution: 'verified-existing',
        revision: 'resolution-v2', distinctIdentities: 1, unresolved: 0, conflicts: 0,
        requestId: scope.requestId, target: { ...identity }, customerKey: 'customer', contactId: 'contact',
    },
};
const customerBinding = JSON.stringify(resolved.identityEvidence);
const fresh = { outcome: 'new' } as const;

function firstAttempt() {
    const originalSelection = JSON.stringify(retained);
    const result = planSelectedAgentForm(entries, retained, form, current, fresh);
    if (result.kind !== 'plan') throw new Error('Expected a selected agent plan');
    return { originalSelection, binding: result.binding, attempt: result.attempt, request: result.request };
}

describe('verified directory selection to agent form', () => {
    it('uses the transaction Area for the title and relationship, independently of coverage', () => {
        const result = planSelectedAgentForm(entries, retained, form, current, fresh);
        expect(result).toMatchObject({
            kind: 'plan', attempt: 1, optIn: null,
            referral: {
                title: 'Alex Example - Boulder, CO', route: 'selected-agent',
                owner: { role: 'regional-intake', region: 'BETH' },
                agent: { role: 'assigned-agent', id: 'example-agent' },
                area: { role: 'transaction-area', id: 'transaction-boulder' },
            },
        });
        if (result.kind !== 'plan') throw new Error('Expected a selected agent plan');
        expect(result.request.context.original.area).toEqual(retained.transaction);
        expect(decideAgentAttempt(result, 'example-claim', {
            customerBinding, source: 'durable-claim', holderId: 'example-claim', status: 'initial-grant', retained: JSON.stringify(result),
        }, resolved)).toBe('propose-first-write');
        const prior = firstAttempt();
        expect(planSelectedAgentForm(entries, retained, form, current, { ...prior, outcome: 'committed' }))
            .toEqual({ kind: 'duplicate' });
        expect(planSelectedAgentForm(entries, retained, form, current, { ...prior, outcome: 'timeout' }))
            .toEqual({ kind: 'reconcile' });
    });

    it('permits a second plan only for an unchanged verified selection after a proven no-write', () => {
        const prior = { ...firstAttempt(), outcome: 'no-write' } as const;
        const retry = planSelectedAgentForm(entries, structuredClone(retained), form, current, prior);
        expect(retry).toMatchObject({ kind: 'plan', attempt: 2 });
        expect(decideAgentAttempt(retry, 'example-claim', {
            customerBinding, source: 'durable-claim', holderId: 'example-claim', status: 'initial-grant', retained: JSON.stringify(retry),
        }, resolved)).toBe('hold');
    });

    it.each([
        ['directory-v3', current.coverageAreaId],
        [current.directoryVersion, 'other-coverage'],
        ['directory-v3', 'other-coverage'],
    ])('rejects a jointly changed original and current selection %s / %s', (directoryVersion, coverageAreaId) => {
        const prior = { ...firstAttempt(), outcome: 'no-write' } as const;
        const changed = { ...retained, directoryVersion, binding: { ...retained.binding, areaId: coverageAreaId } };
        const latest = { ...current, directoryVersion, coverageAreaId };
        expect(planSelectedAgentForm(entries, changed, form, latest, prior)).toEqual({ kind: 'conflict' });
    });

    it.each(['no-write', 'committed', 'timeout', 'unknown'] as const)(
        'requires independent original selection evidence on %s', outcome => {
            const { binding, attempt, request } = firstAttempt();
            const missing = { outcome, binding, attempt, request } as SelectedAgentEvidence;
            expect(planSelectedAgentForm(entries, retained, form, current, missing)).toEqual({ kind: 'invalid' });
            const corrupt = { outcome, binding, attempt, request, originalSelection: '{' };
            expect(planSelectedAgentForm(entries, retained, form, current, corrupt)).toEqual({ kind: 'invalid' });
            const changed = { ...retained, directoryVersion: 'other' };
            const swapped = { ...corrupt, originalSelection: JSON.stringify(changed) };
            expect(planSelectedAgentForm(entries, retained, form, current, swapped)).toEqual({ kind: 'conflict' });
        });

    it('accepts matching Area IDs only with separately verified transaction geography', () => {
        const areaId = retained.transaction.areaId;
        const selected = { ...retained, binding: { ...retained.binding, areaId } };
        const latest = { ...current, coverageAreaId: areaId };
        expect(planSelectedAgentForm(entries, selected, form, latest, fresh)).toMatchObject({
            kind: 'plan', referral: { title: 'Alex Example - Boulder, CO', area: { id: areaId } },
        });
        expect(planSelectedAgentForm(entries, selected, form, { ...latest, area: null }, fresh))
            .toEqual({ kind: 'invalid' });
        const listing = { ...selected, transaction: { ...selected.transaction, kind: 'service' } };
        expect(planSelectedAgentForm(entries, listing, form, latest, fresh)).toEqual({ kind: 'invalid' });
    });

    it.each([
        { verified: false }, { requestId: 'other' }, { directoryVersion: 'directory-v1' },
        { binding: null }, { binding: { ...retained.binding, contact: 'other' } },
        { binding: { ...retained.binding, areaId: 'other-coverage' } },
        { transaction: null }, { transaction: { areaId: 'coverage-front-range' } },
    ])('requires the independent original request %#', patch => {
        const original = { ...retained, ...patch } as SelectedAgentRequest;
        expect(planSelectedAgentForm(entries, original, form, current, fresh)).toEqual({ kind: 'invalid' });
    });

    it.each([
        { verified: false }, { requestId: 'other' }, { directoryVersion: 'directory-v3' },
        { coverageAreaId: 'other-coverage' }, { area: null },
        { area: { ...current.area, verified: false } }, { area: { ...current.area, requestId: 'other' } },
        { area: { ...current.area, areaId: 'coverage-front-range' } },
        { area: { ...current.area, city: 'Denver' } }, { area: { ...current.area, state: 'FL' } },
    ])('requires fresh coverage and independent transaction evidence %#', patch => {
        const latest = { ...current, ...patch } as SelectedAgentCurrent;
        expect(planSelectedAgentForm(entries, retained, form, latest, fresh)).toEqual({ kind: 'invalid' });
    });

    it.each([
        { status: 'ineligible' }, { status: 'placeholder' }, { requestId: 'other' },
        { revision: 'assignment-v4' }, { agentId: 'other' }, { state: 'FL' },
    ] as const)('rejects an unavailable or substituted assignment %#', patch => {
        const latest = { ...current, assignment: { ...current.assignment, ...patch } };
        expect(planSelectedAgentForm(entries, retained, form, latest, fresh)).toEqual({ kind: 'invalid' });
    });

    it.each(['environment', 'account', 'form', 'revision'])('checks independent form %s', field => {
        const changed = { ...form, observed: { ...identity, [field]: 'other' } };
        expect(planSelectedAgentForm(entries, retained, changed, current, fresh)).toEqual({ kind: 'invalid' });
    });

    it('rejects a switched request and refuses to reconstruct missing server evidence from hidden fields', () => {
        const other = { ...form, requestId: 'other' };
        expect(planSelectedAgentForm(entries, retained, other, current, fresh)).toEqual({ kind: 'invalid' });
        expect(planSelectedAgentForm(entries, retained, form, null, fresh)).toEqual({ kind: 'invalid' });
        const tampered = [...entries, ['agentId', 'other']];
        expect(planSelectedAgentForm(tampered, retained, form, current, fresh)).toEqual({ kind: 'invalid' });
        const coverageOnly = { ...current, area: null };
        expect(planSelectedAgentForm([...entries, ['areaId', 'transaction-boulder']], retained,
            form, coverageOnly, fresh)).toEqual({ kind: 'invalid' });
    });
});

it('requires explicit state-only evidence on both sides with separate eligible coverage', () => {
    const original = { ...retained, transaction: null };
    const latest = { ...current, area: null };
    const check = (saved: unknown, now: unknown) => planSelectedAgentForm(entries, saved as SelectedAgentRequest,
        form, now as SelectedAgentCurrent, fresh);
    const plan = check(original, latest);
    expect(plan).toMatchObject({ kind: 'plan', referral: { title: 'Alex Example - CO', area: null } });
    const get = vi.fn(() => null);
    const omitted = { ...original };
    Reflect.deleteProperty(omitted, 'transaction');
    for (const saved of [omitted, Object.assign(Object.create({ transaction: null }), omitted),
        Object.defineProperty({ ...original }, 'transaction', { get }), { ...original, transaction: undefined },
        { ...original, transaction: {} }, { ...original, state: null }, { ...original, state: '' },
        { ...original, binding: { contact: 'example-agent' } }, retained]) {
        expect(check(saved, latest).kind).toBe('invalid');
    }
    for (const now of [current, { ...latest, area: undefined }, Object.defineProperty({ ...latest }, 'area', { get }),
        { ...latest, state: 'WY' }, { ...latest, directoryVersion: 'later' }, { ...latest, coverageAreaId: 'other' },
        { ...latest, assignment: { ...latest.assignment, status: 'ineligible' } }]) {
        expect(check(original, now).kind).toBe('invalid');
    }
    expect(get).not.toHaveBeenCalled();
    expect(decideAgentAttempt(plan, 'holder', {
        source: 'durable-claim', holderId: 'holder', status: 'initial-grant', retained: JSON.stringify(plan), customerBinding,
    }, resolved)).toBe('hold');
});
