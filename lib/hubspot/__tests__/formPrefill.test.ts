import { describe, expect, it, vi } from 'vitest';
import { planAgentForm } from '../agentForm';
import { planPrefilledAgentForm, prefillAgentForm, type VerifiedAgentSelection } from '../formPrefill';

vi.mock('server-only', () => ({}));

const identity = { environment: 'offline', account: 'example-account', form: 'example-form', revision: 'v1' };
const scope = { requestId: 'example-request', state: 'CO' };
const partner = { ...scope, agentId: 'example-agent', revision: 'v2' };
const city = { areaId: 'example-area', city: 'Boulder' };
const selection = {
    ...partner, verified: true, identity, publicAgentName: 'Jordan Example',
    area: { ...city, kind: 'city' },
} as const;
const display = {
    verified: true, agentId: 'example-agent', revision: 'v2', state: 'CO',
    area: { kind: 'city', areaId: 'example-area', city: 'Boulder' }, publicAgentName: 'Jordan Example',
} as const;
const envelope = {
    ...scope, verified: true, expected: identity, observed: { ...identity },
    service: 'agent', bucket: 'chose_an_agent', optIn: true,
    original: { ...partner, verified: true, area: city },
} as const;
const current = {
    ...scope, verified: true, service: 'agent',
    assignment: { ...partner, status: 'eligible' },
    area: { ...scope, ...city, verified: true },
} as const;
const customer = [['firstname', 'Alex'], ['lastname', 'Example'], ['email', 'alex@example.test']];
const fresh = { outcome: 'new' } as const;

describe('selected agent prefill', () => {
    it.each(['Other Example', 'Jordan example-agent', 'EXAMPLE-REQUEST'])(
        'rejects changed public label %s', publicAgentName => {
            expect(prefillAgentForm({ ...selection, publicAgentName }, envelope, current, display)).toBeNull();
        });

    it('exposes only public display and two native fields and round trips through the planner', () => {
        const prefill = prefillAgentForm(selection, envelope, current, display);
        expect(prefill).toStrictEqual({
            fields: [['vpcs_destination_state', 'co'], ['vpcs_customer_intake_bucket', 'chose_an_agent']],
            display: { agent: 'Jordan Example', destination: 'Boulder, CO' },
        });
        if (!prefill) throw new Error('Expected selected agent');
        const entries = [...customer, ...prefill.fields];
        expect(planPrefilledAgentForm(entries, selection, envelope, current, display, fresh)).toMatchObject({
            kind: 'plan', referral: {
                title: 'Alex Example - Boulder, CO', route: 'selected-agent',
                owner: { role: 'regional-intake' },
                agent: { role: 'assigned-agent', id: partner.agentId },
                area: { role: 'transaction-area', id: city.areaId },
            },
        });
        const altered = [...customer, ['vpcs_destination_state', 'fl'], prefill.fields[1]];
        expect(planPrefilledAgentForm(altered, selection, envelope, current, display, fresh)).toEqual({ kind: 'invalid' });
    });

    it.each(['Jordan example-agent', 'EXAMPLE-REQUEST', 'TextExAmPlE-ArEaText', 'example-ACCOUNT'])(
        'blocks private keys even when both labels agree: %s', publicAgentName => {
            expect(prefillAgentForm({ ...selection, publicAgentName }, envelope, current,
                { ...display, publicAgentName })).toBeNull();
        });

    it('checks private keys in confirmed city text too', () => {
        const place = { ...city, city: 'North EXAMPLE-REQUEST' };
        const area = { ...place, kind: 'city' } as const;
        const form = { ...envelope, original: { ...envelope.original, area: place } };
        const context = { ...current, area: { ...current.area, ...place } };
        expect(prefillAgentForm({ ...selection, area }, form, context, { ...display, area })).toBeNull();
    });

    it.each([
        { agentId: 'other' }, { revision: 'old' }, { state: 'FL' }, { area: null },
        { area: { ...display.area, areaId: 'other' } }, { area: { ...display.area, city: 'Denver' } },
    ])('checks independent display scope %#', patch => {
        expect(prefillAgentForm(selection, envelope, current, { ...display, ...patch })).toBeNull();
    });

    it('rejects a switched request at submit even with identical public fields and display', () => {
        const requestId = 'second-request';
        const other = { ...selection, requestId };
        const form = { ...envelope, requestId, original: { ...envelope.original, requestId } };
        const context = { ...current, requestId, assignment: { ...current.assignment, requestId },
            area: { ...current.area, requestId } };
        const first = prefillAgentForm(selection, envelope, current, display);
        if (!first) throw new Error('Expected selected agent');
        expect(prefillAgentForm(other, form, context, display)).toStrictEqual(first);
        const entries = [...customer, ...first.fields];
        expect(planPrefilledAgentForm(entries, selection, form, context, display, fresh))
            .toEqual({ kind: 'invalid' });
        expect(planPrefilledAgentForm(entries, other, envelope, current, display, fresh))
            .toEqual({ kind: 'invalid' });
        expect(planPrefilledAgentForm(entries, other, form, context, display, fresh).kind).toBe('plan');
    });

    it('keeps a confirmed state-only destination without inventing a city', () => {
        const form = { ...envelope, original: { ...envelope.original, area: null } };
        const context = { ...current, area: null };
        const prefill = prefillAgentForm({ ...selection, area: null }, form, context, { ...display, area: null });
        expect(prefill?.display.destination).toBe('CO');
        if (!prefill) throw new Error('Expected state-only prefill');
        expect(planAgentForm([...customer, ...prefill.fields], form, context, fresh))
            .toMatchObject({ referral: { title: 'Alex Example - CO', area: null } });
    });

    it.each(['account', 'environment', 'form', 'revision'])('rejects a changed %s', key => {
        const changed = { ...identity, [key]: 'replacement' };
        expect(prefillAgentForm(selection, { ...envelope, observed: changed }, current, display)).toBeNull();
        expect(prefillAgentForm(selection, { ...envelope, expected: changed, observed: changed }, current, display))
            .toBeNull();
    });

    it.each([
        { verified: false }, { state: 'FL' }, { requestId: 'another' }, { revision: 'old' },
        { agentId: 'replacement' }, { area: null }, { area: { ...selection.area, areaId: 'other' } },
        { area: { ...selection.area, city: 'Denver' } }, { area: { ...selection.area, kind: 'region' } },
        { area: { ...city } }, { area: [city, city] }, { publicAgentName: 'agent@example.test' },
        { publicAgentName: partner.agentId }, { publicAgentName: scope.requestId },
        { publicAgentName: 'A\u202eB' }, { publicAgentName: '<script>' },
    ])('rejects stale, ambiguous or unsafe selection %#', patch => {
        expect(prefillAgentForm({ ...selection, ...patch } as VerifiedAgentSelection, envelope, current, display))
            .toBeNull();
    });

    it('rejects coordinated same-state replacement and unverified city labels', () => {
        const original = { ...envelope.original, agentId: 'replacement' };
        const assignment = { ...current.assignment, agentId: 'replacement' };
        expect(prefillAgentForm(selection, { ...envelope, original }, { ...current, assignment }, display)).toBeNull();
        const region = { ...city, city: 'Front Range' };
        const untyped = { ...selection, area: region } as VerifiedAgentSelection;
        expect(prefillAgentForm(untyped, { ...envelope, original: { ...envelope.original, area: region } },
            { ...current, area: { ...current.area, ...region } }, display)).toBeNull();
    });

    it.each([
        { assignment: { ...current.assignment, status: 'placeholder' } },
        { assignment: { ...current.assignment, status: 'ineligible' } },
        { assignment: { ...current.assignment, revision: 'new' } },
        { area: { ...current.area, verified: false } },
        { state: 'FL' }, { service: 'lender' },
    ])('requires current verified eligibility and destination %#', patch => {
        expect(prefillAgentForm(selection, envelope, { ...current, ...patch } as typeof current, display)).toBeNull();
    });

    it.each(['asked_to_be_matched', 'moving_destination_unknown'] as const)(
        'keeps %s separate from selected-agent prefill', bucket => {
            const state = bucket === 'asked_to_be_matched' ? 'CO' : null;
            const form = { ...envelope, bucket, state, original: null };
            expect(prefillAgentForm(selection, form, current, display)).toBeNull();
            const entries = [...customer, ['vpcs_customer_intake_bucket', bucket]];
            if (state) entries.push(['vpcs_destination_state', 'co']);
            expect(planAgentForm(entries, form, null, fresh)).toMatchObject({ kind: 'manual', bucket });
        });
});

it.each(['amp', 'Sam AMP', 'Sam-amp-Jones', 'Sam.ＡｍＰ', 'Sam Campbell amp'])(
    'holds an exact or delimited account token in %s', publicAgentName => {
        const target = { ...identity, account: 'amp' };
        expect(prefillAgentForm({ ...selection, identity: target, publicAgentName },
            { ...envelope, expected: target, observed: target }, current, { ...display, publicAgentName })).toBeNull();
    });

it('requires corroboration and still blocks an embedded alphabetic request key', () => {
    const target = { ...identity, account: 'amp' };
    const publicAgentName = 'Sam Campbell';
    const retained = { ...selection, identity: target, publicAgentName };
    const form = { ...envelope, expected: target, observed: target };
    expect(prefillAgentForm(retained, form, current, display)).toBeNull();
    const requestId = 'amp';
    expect(prefillAgentForm({ ...retained, requestId },
        { ...form, requestId, original: { ...form.original, requestId } },
        { ...current, requestId, assignment: { ...current.assignment, requestId }, area: { ...current.area, requestId } },
        { ...display, publicAgentName })).toBeNull();
});

it.each(['camp-bell', 'aMp'])('keeps embedded compound and opaque account keys private: %s', account => {
    const target = { ...identity, account };
    const publicAgentName = 'Sam XCamp-BellY';
    expect(prefillAgentForm({ ...selection, identity: target, publicAgentName },
        { ...envelope, expected: target, observed: target }, current, { ...display, publicAgentName })).toBeNull();
});
