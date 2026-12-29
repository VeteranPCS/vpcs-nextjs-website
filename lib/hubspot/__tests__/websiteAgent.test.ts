import { describe, expect, it, vi } from 'vitest';
import { validateCustomerWebsiteForm } from '../../validation/contactForms';
import { planAgentForm } from '../agentForm';
import { claimNativeManualIntake, type DurableClaimTransport } from '../durableClaim';
import type { NativeManualIntent, NativeSubmissionReader } from '../nativeSubmission';
import { rebuildManualClaim } from '../claimSelectedAgent';
import { confirmManualIntake } from '../confirmSelectedAgent';
import { matchesWebsiteAgentSubmission, projectWebsiteAgent, projectWebsiteMatchingAgent } from '../websiteAgent';
import { planSelectedAgentForm } from '../selectedAgentForm';

vi.mock('server-only', () => ({}));

const target = { environment: 'offline', account: 'sample', form: 'intro', revision: 'form-v1' };
const scope = { requestId: 'request-one', state: 'CO' };
const selection = {
    ...scope, verified: true, identity: target, assignmentRevision: 'assignment-v1', directoryVersion: 'directory-v1',
    binding: { contact: 'agent-one', areaId: 'coverage-one' }, transaction: null,
} as const;
const form = { ...scope, verified: true, service: 'agent', bucket: 'chose_an_agent', observed: target, optIn: false } as const;
const current = {
    ...scope, verified: true, service: 'agent', coverageAreaId: 'coverage-one', directoryVersion: 'directory-v1',
    assignment: { ...scope, agentId: 'agent-one', revision: 'assignment-v1', status: 'eligible' }, area: null,
} as const;
const context = [selection, form, current, 'Sam Example'] as const;
const attempt = 'aaaaaaaa-0000-4000-8000-000000000004';
const minimal = {
    firstName: 'Alex', lastName: 'Example', email: 'alex@example.test', state: 'CO', submission_attempt_id: attempt,
};
const full = {
    ...minimal, phone: '+1 (202) 555-0100', currentBase: 'North / A', destinationBase: 'Other City, AZ',
    howDidYouHear: 'Base Event', tellusMore: 'Expo\r\nHall B', additionalComments: 'Résumé\nCall later',
};
const fields = {
    firstname: 'Alex', lastname: 'Example', email: 'alex@example.test', mobilephone: '+12025550100',
    vpcs_destination_state: 'co', vpcs_customer_intake_bucket: 'chose_an_agent',
    vpcs_destination_base: 'Other City, AZ', vpcs_current_base: 'North / A', vpcs_how_heard: 'base_event',
    vpcs_how_heard_details: 'Expo\r\nHall B', vpcs_additional_comments: 'Résumé\nCall later',
};
const pin = {
    requestId: scope.requestId, target, submissionKey: 'native-one', originalSelection: JSON.stringify(selection),
    retainedBinding: JSON.stringify({ identity: target, requestId: scope.requestId, optIn: false, fields }),
};
const row = {
    requestId: scope.requestId, target, submissionKey: 'native-one', originalSelection: JSON.stringify(selection),
    status: 'accepted', optIn: false, entries: Object.entries(fields).reverse(),
};
const observed = { source: 'native-submission', coverage: 'complete', matches: [row] };
const project = (values: object) => projectWebsiteAgent(Object.entries(values), attempt, ...context);

describe('admitted website values to selected agent candidate', () => {
    it('keeps event details, comments and both hints independent of verified geography', () => {
        const result = project(full);
        expect(Object.fromEntries(result!.entries)).toStrictEqual(fields);
        expect(result?.originalSelection).toBe(pin.originalSelection);
        expect(matchesWebsiteAgentSubmission(pin, observed, Object.entries(full), attempt, ...context)).toBe(true);
        expect(planSelectedAgentForm(result?.entries, selection, form, current, { outcome: 'new' }).kind).toBe('invalid');
    });

    it('projects the existing website validator output without using query state', async () => {
        const admitted = await validateCustomerWebsiteForm(full, 'contact_agent', '');
        if (!admitted.ok) throw new Error('Expected valid synthetic website values');
        expect(project(admitted.data)).toStrictEqual(project(full));
        expect(projectWebsiteAgent([...Object.entries(full), ['__proto__', 'other']], attempt, ...context)).toBeNull();
    });

    it('keeps minimal and blank optional values compatible with state-only core intake', () => {
        const result = project(minimal);
        expect(project({ ...minimal, phone: ' ', currentBase: '', destinationBase: '', howDidYouHear: '',
            tellusMore: '', additionalComments: '' })).toEqual(result);
        expect(planSelectedAgentForm(result?.entries, selection, form, current, { outcome: 'new' }))
            .toMatchObject({ kind: 'plan', referral: { title: 'Alex Example - CO', area: null } });
    });

    it.each([
        ['Google', 'google'], ['Facebook', 'facebook'], ['Instagram', 'instagram'], ['Linkedin', 'linkedin'],
        ['Tiktok', 'tiktok'], ['Base Event', 'base_event'], ['Transition Brief', 'transition_brief'],
        ['Agent Referral', 'agent_referral'], ['Friend Referral', 'friend_referral'], ['Skillbridge', 'skillbridge'],
        ['Youtube', 'youtube'], ['Other', 'other'],
    ])('maps exactly %s', (label, code) => {
        expect(project({ ...minimal, howDidYouHear: label })?.entries).toContainEqual(['vpcs_how_heard', code]);
    });

    it.each([
        { email: '' }, { state: 'AZ' }, { state: '' }, { howDidYouHear: 'google' }, { howDidYouHear: 'Unknown' },
        { currentBase: 'a'.repeat(256) }, { destinationBase: 'x\n' }, { additionalComments: 'x'.repeat(5001) },
        { tellusMore: 'x\0' }, { captchaToken: '' }, { spam: '' }, { query: '?state=CO' }, { agent_id: 'other' },
        { vpcs_destination_state: 'co' }, { submission_attempt_id: 'other' },
    ])('rejects conflicts or unsupported values %#', change => {
        expect(project({ ...full, ...change })).toBeNull();
    });

    it('rejects duplicate entries and revoked prefill', () => {
        expect(projectWebsiteAgent([...Object.entries(full), ['phone', full.phone]], attempt, ...context)).toBeNull();
        expect(projectWebsiteAgent(Object.entries(full), attempt, selection, form, null, 'Sam Example')).toBeNull();
    });

    it('requires complete original and observed values even when both later copies change', () => {
        const compare = (matches: unknown[]) => matchesWebsiteAgentSubmission(pin, { ...observed, matches },
            Object.entries(full), attempt, ...context);
        expect(compare([row, row])).toBe(false);
        for (const patch of [{ optIn: true }, { submissionKey: 'other' }, { requestId: 'other' },
            { entries: [...row.entries, ['attempt_id', attempt]] }, { entries: [...row.entries, row.entries[0]] }]) {
            expect(compare([{ ...row, ...patch }])).toBe(false);
        }
        for (const key of Object.keys(fields)) {
            expect(compare([{ ...row, entries: row.entries.filter(([name]) => name !== key) }])).toBe(false);
        }
        const changed = { ...row, entries: Object.entries({ ...fields, vpcs_how_heard_details: 'Other event' }) };
        expect(compare([changed])).toBe(false);
        expect(matchesWebsiteAgentSubmission(pin, { ...observed, matches: [changed] },
            Object.entries({ ...full, tellusMore: 'Other event' }), attempt, ...context)).toBe(false);
    });
});

describe('explicit website matching intent', () => {
    const websiteProfile = { kind: 'offline-matching-website', verified: true,
        target: { ...target, environment: 'offline' } } as const;
    const bucket = 'asked_to_be_matched';
    const envelope = { ...form, bucket, original: null, current: null, expected: target, websiteProfile } as const;
    const values = { ...fields, vpcs_customer_intake_bucket: bucket } as const;
    const projectMatching = (data: object) => projectWebsiteMatchingAgent(Object.entries(data), attempt, envelope);

    it('keeps phone optional and never infers matching from missing selection or a failed lookup', () => {
        const projected = projectMatching(minimal);
        expect(projected?.originalSelection).toBe('null');
        expect(Object.fromEntries(projected!.entries)).toStrictEqual({
            firstname: 'Alex', lastname: 'Example', email: minimal.email,
            vpcs_customer_intake_bucket: bucket, vpcs_destination_state: 'co',
        });
        for (const change of [{ email: '' }, { state: 'AZ' }, { state: '' }, { id: '' }, { agent_id: 'missing' },
            { service: 'agent' }, { websiteProfile }, { bucket }, { captchaToken: '' }, { query: '?form=agent' }]) {
            expect(projectMatching({ ...full, ...change })).toBeNull();
        }
        expect(projectWebsiteMatchingAgent([...Object.entries(full), ['email', full.email]], attempt, envelope)).toBeNull();
        for (const change of [{ original: selection }, { current }, { verified: false }, { service: 'lender' },
            { state: null }, { bucket: 'moving_destination_unknown' }, { bucket: 'chose_an_agent' }, { requestId: '' },
            { observed: { ...target, revision: 'other' } }, { websiteProfile: undefined },
            { websiteProfile: { ...websiteProfile, kind: 'offline-selected-website' } },
            { websiteProfile: { ...websiteProfile, target: { ...target, account: 'different' } } },
            { websiteProfile: { ...websiteProfile, verified: false } }]) {
            expect(projectWebsiteMatchingAgent(Object.entries(full), attempt,
                { ...envelope, ...change } as typeof envelope)).toBeNull();
        }
        for (const key of ['current', 'original', 'websiteProfile', 'bucket', 'requestId']) {
            const missing = { ...envelope };
            Reflect.deleteProperty(missing, key);
            expect(projectWebsiteMatchingAgent(Object.entries(full), attempt, missing)).toBeNull();
        }
        const core = { ...form, expected: target, original: null, bucket } as const;
        expect(planAgentForm(Object.entries(values), core, null, { outcome: 'new' }).kind).toBe('invalid');
        expect(planAgentForm(Object.entries(values), envelope, null, { outcome: 'new' }).kind).toBe('manual');
    });

    it('binds all admitted answers through native acquisition, one queue claim and confirmation', async () => {
        const admitted = await validateCustomerWebsiteForm(full, 'contact_agent', '');
        if (!admitted.ok) throw new Error('Expected admitted website fields');
        const projection = projectMatching(admitted.data);
        if (!projection) throw new Error('Expected matching projection');
        expect(Object.fromEntries(projection.entries)).toStrictEqual(values);
        const { requestId } = scope;
        const submissionKey = 'native-one';
        const person = { requestId, customerKey: 'customer-key', contactId: 'customer' };
        const identityEvidence = { ...person, target, source: 'independent-server', coverage: 'complete',
            resolution: 'verified-existing', revision: 'r1', distinctIdentities: 1, unresolved: 0, conflicts: 0 };
        const customer = { ...person, currentIdentityRevision: 'r1', identityEvidence };
        const customerBinding = JSON.stringify(identityEvidence);
        const receivedAt = '2026-03-06T15:00:00Z';
        const dueAt = '2026-03-10T21:00:00.000Z';
        const calendar = { verified: true as const, from: '2026-03-06', through: '2026-03-12', holidays: ['2026-03-09'] };
        const binding = { requestId, identity: target, fields: values, optIn: false, websiteProfile };
        const accepted = { source: 'independent-server', status: 'accepted', matches: 1, customerBinding, binding,
            region: 'BETH', receivedAt, dueAt, calendar: structuredClone(calendar) } as const;
        const manualPin = { requestId, submissionKey, target, originalSelection: projection.originalSelection,
            retainedBinding: projection.retainedBinding, customerBinding,
            retainedAcceptance: JSON.stringify({ submissionKey, accepted }) };
        const intent: NativeManualIntent = { kind: 'manual', accepted, input: [
            projection.entries, envelope, null, { outcome: 'new' }, { verified: true, requestId, receivedAt }, calendar,
        ] };
        const native = { ...row, status: 'accepted' as const, originalSelection: 'null', receivedAt, entries: Object.entries(values).reverse() };
        const readOriginal = vi.fn<NativeSubmissionReader['readOriginal']>(async () => ({ ...observed,
            source: 'native-submission', coverage: 'complete', matches: [native] }));
        const index = { environment: 'offline', account: 'sample', objectType: 'fixture', requestProperty: 'request',
            evidenceProperty: 'evidence', revision: 'v1' };
        let marker: string | undefined;
        let saved: string | undefined;
        const transport: DurableClaimTransport = {
            inspect: async () => ({ ...index, purpose: 'dedicated-request-claims', unique: true, writable: true, immutable: true }),
            custody: {
                readMarker: async () => ({ coverage: 'complete', records: marker ? [marker] : [] }),
                createOnce: async (_, value) => marker ? null : (marker = value),
            },
            create: async (_, value) => saved ? null : (saved = value),
            read: async lookup => ({ ...lookup, coverage: 'complete', records: saved ? [saved] : [] }),
        };
        const submit = () => claimNativeManualIntake(index, transport, 5000, { readOriginal }, manualPin, customer, intent);
        for (const change of [{ optIn: true }, { receivedAt: dueAt }, { originalSelection: '{}' },
            ...Object.keys(values).map(key => ({ entries: Object.entries({ ...values, [key]: 'changed' }) }))]) {
            readOriginal.mockResolvedValueOnce({ source: 'native-submission', coverage: 'complete',
                matches: [{ ...native, ...change }] });
            expect(await submit()).toBe('hold');
        }
        expect(marker).toBeUndefined();
        const rebuilt = rebuildManualClaim(intent, customer);
        if (!rebuilt) throw new Error('Expected independent manual intent');
        expect(await submit()).toStrictEqual({ kind: 'propose-manual-queue', requestId, state: 'CO',
            owner: { role: 'regional-intake', region: 'BETH' }, dueAt });
        expect(await submit()).toBe('hold');
        const winner = JSON.parse(saved!).claim;
        expect(JSON.parse(winner.retained).binding).toStrictEqual(binding);
        const commit = { ...rebuilt.claim, holderId: winner.holderId, requestId,
            source: 'independent-commit', status: 'committed' } as const;
        const expected = { ...customer, ownerByRegion: { BETH: 'owner' }, intent };
        const snapshot = { source: 'independent-readback', requestId, target,
            coverage: { customers: 'complete', queue: 'complete', assignments: 'complete', deals: 'complete' },
            customers: [{ stableKey: 'customer-key', contactId: 'customer' }], deals: [], assignments: [],
            queue: [{ requestId, contactId: 'customer', service: 'agent', status: 'unassigned', owner: 'owner',
                bucket, state: 'CO', area: null, receivedAt, dueAt }] };
        expect(confirmManualIntake(winner, commit, expected, snapshot)).toBe('verified');
        expect(confirmManualIntake(winner, commit, expected, { ...snapshot, deals: ['other'] })).toBe('hold');
    });
});
