import { it, expect, vi } from 'vitest';
import { admissionJournalRows, admissionJournalReaders } from '../admissionJournalRows';
import { createAgentAdmissionStorage, recoverAgentAdmissionStorage, type AdmissionPort } from '../agentAdmissionStorage';
import { planSelectedAgentForm } from '../selectedAgentForm';

vi.mock('server-only', () => ({}));
const attempt = 'aaaaaaaa-0000-4000-8000-000000000001';

function fixture(requestId = 'bbbbbbbb-0000-4000-8000-000000000002') {
    const target = { environment: 'dev-test', account: 'sample', form: 'isolated-copy', revision: 'draft-v2' } as const;
    const scope = { requestId, state: 'CO' } as const;
    const region = { ...scope, environment: 'dev-test', account: 'sample', purpose: 'colorado-stand-in', region: 'BETH' } as const;
    const regionalOwner = { ...region, ownerId: '42001' };
    const transaction = { areaId: 'city-one', city: 'Boulder' };
    const binding = { contact: 'agent-one', areaId: 'coverage-one' };
    const selection = { ...scope, verified: true, identity: target, assignmentRevision: 'assignment-one',
        directoryVersion: 'directory-one', regionalOwner, transaction, binding } as const;
    const originalSelection = JSON.stringify(selection);
    const choice = { alias: 'sample-agent', area: 'North', state: 'CO' };
    const reviewed = JSON.stringify({ choice, originalSelection });
    const resolve = Object.defineProperty(() => binding, 'matchesTarget', {
        value: (env: string, account: string, version: string) =>
            env === 'dev-test' && account === 'sample' && version === 'directory-one',
    });
    const directory = {
        snapshot: { targetVersion: 'directory-one', confirmAgentCard: () => ({
            ...choice, displayName: 'Sam Example', imageUrl: '/fictional.webp',
        }) },
        resolverForCard: () => resolve,
    };
    const current = { ...scope, verified: true, service: 'agent', directoryVersion: 'directory-one',
        coverageAreaId: 'coverage-one', assignment: { ...scope, agentId: 'agent-one', revision: 'assignment-one', status: 'eligible' },
        area: { ...scope, ...transaction, verified: true }, ownerEvidence: { ...region, source: 'independent-server',
            coverage: 'complete', matches: [{ ownerId: '42001', active: true, assignable: true }] } } as const;
    const form = { ...scope, verified: true, service: 'agent', observed: target, bucket: 'chose_an_agent', optIn: false } as const;
    const fields = { firstname: 'Alex', lastname: 'Example', email: 'alex@example.test', mobilephone: '+1 (303) 555-0100',
        vpcs_destination_state: 'co', vpcs_customer_intake_bucket: 'chose_an_agent' };
    const callback = Object.entries({ ...fields, submission_attempt_id: attempt, measurement_version: 2 });
    const reference = '1234567890abcdef1234567890abcdef';
    const field = 'synthetic_join';
    const draft = { kind: 'isolated-colorado-contact-answers', target,
        heldOriginal: { form: 'held', revision: 'original-v1' } } as const;
    const capability = { ...draft, source: 'independent-server', correlation: 'round-trip',
        fields: ['firstname', 'lastname', 'email', 'mobilephone', field] } as const;
    const approval = { attempt, reviewed, href: '/sample', choice, form, current, callback,
        requestId, target, reference, reservedAtMs: 1100, expiresAtMs: 2000 };
    const reserved = planSelectedAgentForm(Object.entries(fields), selection, form, current, { outcome: 'new' });
    if (reserved.kind !== 'plan') throw new Error('Invalid reservation fixture');
    const retainedBinding = JSON.stringify(reserved.binding);
    const record = JSON.stringify({ requestId, attempt, reviewed, retainedBinding });

    const config = { target, objectType: '2-900000000000000001', uiDomain: 'app-na2.hubspot.com',
        schemaRevision: 'sample-schema', uniqueDealProperty: 'sample_deal_request' } as const;
    const input = [{ draft, approval }, { directory, capability: () => capability }, record] as const;
    return { config, input, requestId };
}

function table() {
    type Row = { intake_row_key: string; attempt: string; payload: string };
    const rows = new Map<string, Row>();
    const { config } = fixture();
    const insert = async (properties: Row) => {
        if (rows.has(properties.intake_row_key) || [...rows.values()].some(r => r.attempt === properties.attempt)) return null;
        rows.set(properties.intake_row_key, structuredClone(properties));
        return { binding: config, properties };
    };
    const read = async (key: string) => {
        const properties = rows.get(key);
        if (!properties) throw new Error('Unavailable');
        return { binding: config, consistency: 'strong' as const, properties: structuredClone(properties) };
    };
    const journal = { bound: structuredClone<AdmissionPort['bound']>(config), read, insert };
    const time = '2026-01-01T00:00:00Z';
    const reply = (url: string, status: number, properties: Row) => ({
        url, status, redirected: false, headers: new Headers({ 'content-type': 'application/json' }),
        json: async () => ({ id: '901', createdAt: time, updatedAt: time, archived: false, properties }),
    });
    const post = vi.fn<AdmissionPort['post']>(async (url, init) => {
        const { properties } = JSON.parse(init.body);
        return reply(url, await insert(properties) ? 201 : 409, properties);
    });
    const get: AdmissionPort['get'] = async url => {
        const result = await read(new URL(url).pathname.split('/').at(-1)!);
        return { binding: config, consistency: 'strong', version: 'one', response: reply(url, 200, result.properties) };
    };
    const base = { authenticated: true, isolated: true, restricted: true, unique: true, uniqueAttempt: true,
        immutable: true, boundTarget: config.target, bound: config, uniqueDealProperty: config.uniqueDealProperty, get } as const;
    const open = (f = fixture()) => {
        const storage = createAgentAdmissionStorage(config, 'one',
            { ...base, post, ...admissionJournalRows(config, journal, ...f.input) }, ...f.input);
        if (storage === 'hold') throw new Error();
        return storage;
    };
    const recover = async () => {
        const { input } = fixture();
        const readers = admissionJournalReaders(config, { bound: config, read }, ...input);
        expect(Object.keys(readers.dispatch)).toEqual(['readMarker']);
        const storage = recoverAgentAdmissionStorage(config, 'one', { ...base, ...readers }, ...input);
        return storage === 'hold' ? storage : storage.reconcile();
    };
    return { rows, post, open, recover, journal };
}

it('uses the same two unique indexes for all three roles, with one winner and read-only restart', async () => {
    const t = table();
    const { requestId } = fixture();
    expect(await Promise.all([t.open().createOnce(), t.open().createOnce()])).toEqual(['reserved', 'hold']);
    expect(await t.open(fixture('cccccccc-0000-4000-8000-000000000003')).createOnce()).toBe('hold');
    expect([...t.rows.keys()]).toEqual(['d-' + requestId, 'r-' + requestId, 'a-' + requestId]);
    expect([...t.rows.values()].map(r => r.attempt)).toEqual(['d-' + attempt, attempt, 'a-' + attempt]);
    expect(await t.recover()).toStrictEqual({ coverage: 'complete', records: [t.rows.get('r-' + requestId)] });
    expect(t.post).toHaveBeenCalledOnce();
});

it('rejects role substitution, missing evidence and a changed endpoint binding', async () => {
    const t = table();
    const { requestId } = fixture();
    expect(await t.open().createOnce()).toBe('reserved');
    t.rows.set('a-' + requestId, t.rows.get('d-' + requestId)!);
    expect(await t.recover()).toBe('hold');
    t.rows.delete('a-' + requestId);
    expect(await t.recover()).toBe('hold');
    t.journal.bound = { ...t.journal.bound, objectType: '2-999' };
    expect(await t.open().createOnce()).toBe('hold');
    expect(t.post).toHaveBeenCalledOnce();
});
