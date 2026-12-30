import { expect, it, vi } from 'vitest';
import { createHubSpotReservationProvider } from '../hubspotReservationProvider';
import { createHubSpotReservationStore, type ReservationCreatePort } from '../hubspotReservationCreate';
import { planSelectedAgentForm } from '../selectedAgentForm';
import { reserveAgentSubmission } from '../submissionHandoff';

vi.mock('server-only', () => ({}));

function resolver() {
    return Object.defineProperty(() => ({ contact: 'agent-one', areaId: 'coverage-one' }), 'matchesTarget', {
        value: (env: string, account: string, version: string) =>
            env === 'dev-test' && account === 'sample' && version === 'directory-one',
    });
}

function setup() {
    const requestId = 'aaaaaaaa-0000-4000-8000-000000000001';
    const attempt = 'bbbbbbbb-0000-4000-8000-000000000002';
    const target = { environment: 'dev-test', account: 'sample', form: 'intro', revision: 'form-v1' } as const;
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
    const resolve = resolver();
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
    const fields = { firstname: 'Alex', lastname: 'Example', email: 'alex@example.test',
        vpcs_destination_state: 'co', vpcs_customer_intake_bucket: 'chose_an_agent' };
    const callback = Object.entries({ ...fields, submission_attempt_id: attempt });
    const plan = planSelectedAgentForm(Object.entries(fields), selection, form, current, { outcome: 'new' });
    if (plan.kind !== 'plan') throw new Error('Invalid fixture');
    const retainedBinding = JSON.stringify(plan.binding);
    const pin = { requestId, attempt, ownerId: regionalOwner.ownerId, reservedAtMs: 1100,
        version: 'snapshot-one', reviewed, retainedBinding };
    const bound = { target, objectType: '2-900000000000000001', schemaRevision: 'schema-one', properties: {
        request: 'sample_request', status: 'sample_status', reservedAt: 'sample_time', record: 'sample_record',
    } };
    const config = { ...bound, attemptProperty: 'sample_attempt', ownerProperty: 'sample_owner' };
    const record = JSON.stringify({ requestId, attempt, reviewed, retainedBinding });
    const properties = { sample_request: requestId, sample_attempt: attempt, sample_status: 'pending',
        sample_owner: '42001', sample_time: '1100', sample_record: record, intake_row_key: 'r-' + requestId };
    const row = { id: '900000000000000002', archived: false, createdAt: '2025-01-01T00:00:00Z',
        updatedAt: '2025-01-01T00:00:00Z', properties };
    const reply = (url: string, status: number, body: unknown) => ({
        url, status, redirected: false, headers: new Headers({ 'content-type': 'application/json' }),
        json: async () => body,
    });
    const post = vi.fn<ReservationCreatePort['post']>(async url => reply(url, 201, structuredClone(row)));
    const observed = structuredClone(row);
    const get = vi.fn<ReservationCreatePort['get']>(async url => ({
        binding: bound, consistency: 'strong', version: pin.version, response: reply(url, 200, observed),
    }));
    const port = { bound, approved: structuredClone(config), authenticated: true, unique: true, immutable: true,
        uniqueAttempt: true, restricted: true, isolated: true, post, get } as const;
    const build = () => createHubSpotReservationStore(config, pin, port);
    const store = build();
    const reserve = () => reserveAgentSubmission(store, callback, attempt, directory, '/sample', choice, reviewed, form, current);
    return { reserve, build, store, config, port, pin, properties, record, row, observed, post, get, reply, callback };
}

it('reserves once and reads all seven properties directly, with a scanner-compatible projection', async () => {
    const f = setup();
    expect(await Promise.all([f.reserve(), f.reserve()])).toEqual(['reserved', 'hold']);
    const url = 'https://api.hubapi.com/crm/v3/objects/' + f.config.objectType;
    expect(f.post).toHaveBeenCalledExactlyOnceWith(url, {
        method: 'POST', redirect: 'error', cache: 'no-store', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ properties: f.properties }),
    });
    expect(f.get).toHaveBeenCalledExactlyOnceWith(url + '/' + f.pin.requestId +
        '?idProperty=sample_request&properties=sample_request%2Csample_attempt%2Csample_status%2Csample_owner%2Csample_time%2Csample_record%2Cintake_row_key',
    { method: 'GET', redirect: 'error', cache: 'no-store' });
    const { requestId, attempt, ownerId, reservedAtMs, version } = f.pin;
    const reader = createHubSpotReservationProvider(f.port.bound, {
        requestId, attempt, ownerId, reservedAtMs, version, objectId: f.row.id,
    }, f.port);
    f.get.mockImplementationOnce(async href => {
        const keys = new URL(href).searchParams.get('properties')!.split(',');
        const properties = Object.fromEntries(Object.entries(f.row.properties).filter(([name]) => keys.includes(name)));
        return { binding: f.port.bound, consistency: 'strong', version,
            response: f.reply(href, 200, { ...f.row, properties }) };
    });
    expect(await reader.readPending({ target: f.config.target, version, fromMs: 1000, throughMs: 1200, maxPages: 1 },
        requestId)).toMatchObject({ records: [f.record], status: 'pending' });
});

it.each(['conflict', 'lost', 'wrong ack', 'primary ack', 'primary read', 'missing', 'stale', 'owner', 'attempt', 'record', 'object'])(
    'holds %s without retry or exposing answers', async fault => {
        const f = setup();
        if (fault === 'conflict') f.post.mockImplementationOnce(async url => f.reply(url, 409, f.row));
        if (fault === 'lost') f.post.mockRejectedValueOnce(new Error(f.record));
        if (fault === 'wrong ack') f.row.properties.sample_request = f.pin.attempt;
        if (fault === 'primary ack') f.row.properties.intake_row_key = 'm-' + f.pin.requestId;
        if (fault === 'primary read') f.observed.properties.intake_row_key = 'r-' + f.pin.attempt;
        if (fault === 'missing') f.get.mockRejectedValue(new Error(f.record));
        if (fault === 'stale') f.observed.updatedAt = '2025-01-01T00:01:00Z';
        if (fault === 'owner') f.observed.properties.sample_owner = '999';
        if (fault === 'attempt') f.observed.properties.sample_attempt = f.pin.requestId;
        if (fault === 'record') f.observed.properties.sample_record += ' ';
        if (fault === 'object') f.observed.id = '999';
        expect(await f.reserve()).toBe('hold');
        expect(await f.reserve()).toBe('hold');
        expect(f.post).toHaveBeenCalledTimes(1);
        expect(f.get.mock.calls.length).toBeLessThanOrEqual(1);
        await expect(f.store.readMarker('wrong')).rejects.toThrow(/^Reservation unavailable$/);
    });

it.each(['schema', 'collision', 'unique', 'target', 'answers', 'owner', 'pin'])(
    'blocks changed %s before sending', async fault => {
        const f = setup();
        if (fault === 'schema') f.config.schemaRevision = 'changed';
        if (fault === 'collision') {
            f.config.attemptProperty = f.config.ownerProperty;
            f.port.approved.attemptProperty = f.config.ownerProperty;
            expect(f.build).toThrow(/^Invalid reservation binding$/);
        }
        if (fault === 'unique') Object.assign(f.port, { uniqueAttempt: false });
        if (fault === 'target') Object.assign(f.config.target, { account: 'other' });
        if (fault === 'answers') f.callback[0]![1] = 'Other';
        if (fault === 'owner') f.pin.ownerId = '123';
        if (fault === 'pin') {
            f.pin.retainedBinding = 'alex@example.test';
            expect(f.build).toThrow(/^Invalid reservation binding$/);
        }
        expect(await f.reserve()).toBe('hold');
        expect(f.post).not.toHaveBeenCalled();
    });
