import { expect, it, vi } from 'vitest';
import { claimNativeAgent } from '../durableClaim';
import { createHubSpotClaimTransport } from '../hubspotClaimCreate';
import { planSelectedAgentForm } from '../selectedAgentForm';
import type { NativeSubmissionReader } from '../nativeSubmission';

vi.mock('server-only', () => ({}));

function fixture() {
    const index = {
        environment: 'dev-test', account: 'sample', objectType: '2-999',
        requestProperty: 'sample_request', evidenceProperty: 'sample_original', revision: 'schema1',
    };
    const scope = { requestId: 'sample-request', state: 'CO' } as const;
    const target = { environment: 'dev-test', account: 'sample', form: 'sample-form', revision: 'v1' } as const;
    const area = { areaId: 'transaction', city: 'Boulder' };
    const owner = { ...scope, environment: 'dev-test', account: 'sample',
        purpose: 'colorado-stand-in', region: 'BETH' } as const;
    const selection = {
        regionalOwner: { ...owner, ownerId: '999' },
        ...scope, verified: true, identity: target, assignmentRevision: 'a1', directoryVersion: 'd1',
        binding: { contact: 'agent', areaId: 'coverage' }, transaction: area,
    } as const;
    const form = { ...scope, verified: true, service: 'agent', bucket: 'chose_an_agent', observed: target } as const;
    const current = {
        ownerEvidence: { ...owner, source: 'independent-server', coverage: 'complete',
            matches: [{ ownerId: '999', active: true, assignable: true }] },
        ...scope, verified: true, service: 'agent', coverageAreaId: 'coverage', directoryVersion: 'd1',
        assignment: { ...scope, agentId: 'agent', revision: 'a1', status: 'eligible' },
        area: { ...scope, ...area, verified: true },
    } as const;
    const person = { requestId: scope.requestId, customerKey: 'person', contactId: 'customer' };
    const identityEvidence = {
        ...person, target, source: 'independent-server', coverage: 'complete', resolution: 'verified-existing',
        revision: 'i1', distinctIdentities: 1, unresolved: 0, conflicts: 0,
    };
    const customer = { ...person, currentIdentityRevision: 'i1', identityEvidence };
    const fields = {
        firstname: 'Alex', lastname: 'Example', email: 'alex@example.test', mobilephone: '',
        vpcs_destination_state: 'co', vpcs_customer_intake_bucket: 'chose_an_agent',
    };
    const plan = planSelectedAgentForm(Object.entries(fields), selection, form, current, { outcome: 'new' });
    if (plan.kind !== 'plan') throw new Error('synthetic fixture invalid');
    const pin = {
        submissionKey: 'native-one', requestId: scope.requestId, target, originalSelection: JSON.stringify(selection),
        customerBinding: JSON.stringify(identityEvidence),
        retainedBinding: JSON.stringify(plan.binding),
    };
    const row = {
        requestId: scope.requestId, submissionKey: 'native-one', target: { ...target }, status: 'accepted',
        originalSelection: pin.originalSelection, optIn: null, entries: Object.entries(fields) as [string, string][],
    } as const;
    const readOriginal = vi.fn<NativeSubmissionReader['readOriginal']>(async () => ({
        source: 'native-submission', coverage: 'complete', matches: [row],
    }));
    const { requestId } = scope;
    const lookup = { index, requestId };
    const reservation = { target, objectType: index.objectType, schemaRevision: index.revision,
        properties: { request: 'reservation_request', status: 'reservation_status', reservedAt: 'reserved_at', record: 'record' },
        attemptProperty: 'reservation_attempt', ownerProperty: 'reservation_owner' };
    const metadata = { ...index, purpose: 'dedicated-request-claims', unique: true, writable: true, immutable: true } as const;
    const records: string[] = [];
    const createOnce = vi.fn(async (key: string, value: string) => {
        if (key !== requestId || records.length) return null;
        records.push(value);
        return value;
    });
    const readMarker = vi.fn(async () => ({ coverage: 'complete' as const, records: records.slice() }));
    const reply = (url: string, status: number, properties: Record<string, string>) => ({
        url, status, redirected: false, headers: new Headers({ 'content-type': 'application/json' }),
        json: async () => ({ id: '123', archived: false, createdAt: '2025-01-01T00:00:00Z',
            updatedAt: '2025-01-01T00:00:00Z', properties }),
    });
    const post = vi.fn(async (url: string, init: { body: string }) =>
        reply(url, 201, JSON.parse(init.body).properties));
    const get = vi.fn(async (_key: unknown, url: string) => ({
        receipt: { ...lookup, coverage: 'complete' as const, consistency: 'strong' as const },
        response: reply(url, 200, { sample_request: requestId, sample_original: records[0]!, intake_row_key: 'c-' + requestId }),
    }));
    const port = { authenticated: true, isolated: true, boundIndex: { ...index }, inspect: async () => metadata,
        get, post, createOnce, readMarker } as const;
    const build = () => createHubSpotClaimTransport(lookup, structuredClone(pin), reservation, port);
    const transport = build();
    const run = (service = transport) => claimNativeAgent(index, service, 1000, { readOriginal }, pin, customer,
        Object.entries(fields), selection, form, current, { outcome: 'new' });
    return { run, build, transport, lookup, records, post, get, createOnce, readMarker, reply, metadata, reservation, pin };
}

it('emits one claim-only POST for the actual winner and verifies it by direct unique GET', async () => {
    const f = fixture();
    expect(await f.run()).toMatchObject({ kind: 'propose-first-write' });
    expect(f.post).toHaveBeenCalledExactlyOnceWith('https://api.hubapi.com/crm/v3/objects/2-999', {
        method: 'POST', cache: 'no-store', redirect: 'error', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ properties: { sample_request: f.lookup.requestId, sample_original: f.records[0], intake_row_key: 'c-' + f.lookup.requestId } }),
    });
    expect(f.get.mock.calls[0]![1]).toBe('https://api.hubapi.com/crm/v3/objects/2-999/sample-request' +
        '?idProperty=sample_request&properties=sample_request%2Csample_original%2Cintake_row_key');
    expect(await f.transport.create(f.lookup, f.records[0]!)).toBeNull();
    expect(await f.run(f.build())).toBe('hold');
    expect(f.post).toHaveBeenCalledTimes(1);
    expect(f.createOnce).toHaveBeenCalledTimes(1);
});

it.each(['conflict', 'lost', 'wrong ack', 'primary ack', 'partial', 'different row', 'wrong read', 'redirect', 'stale'])(
    'keeps custody and never reissues after %s', async fault => {
        const f = fixture();
        if (fault === 'lost') f.post.mockRejectedValueOnce(new Error('unknown'));
        if (fault === 'conflict') f.post.mockImplementationOnce(async url => f.reply(url, 409, {}));
        if (fault === 'primary ack') f.post.mockImplementationOnce(async (url, init) => f.reply(url, 201, {
            ...JSON.parse(init.body).properties, intake_row_key: 'r-' + f.lookup.requestId,
        }));
        if (fault === 'wrong ack') f.post.mockImplementationOnce(async url => f.reply(url, 201, {
            sample_request: 'other', sample_original: f.records[0]!, intake_row_key: 'c-' + f.lookup.requestId,
        }));
        if (fault === 'redirect') f.post.mockImplementationOnce(async (url, init) =>
            ({ ...f.reply(url, 201, JSON.parse(init.body).properties), redirected: true }));
        if (fault === 'partial') f.post.mockImplementationOnce(async url => f.reply(url, 202, {}));
        if (fault === 'different row') f.get.mockImplementationOnce(async (_key, url) => {
            const response = f.reply(url, 200, { sample_request: f.lookup.requestId, sample_original: f.records[0]!, intake_row_key: 'c-' + f.lookup.requestId });
            const body = await response.json();
            return { receipt: { ...f.lookup, coverage: 'complete', consistency: 'strong' },
                response: { ...response, json: async () => ({ ...body, id: '456' }) } };
        });
        if (fault === 'wrong read') f.get.mockRejectedValueOnce(new Error('uncertain'));
        if (fault === 'stale') f.post.mockImplementationOnce(async (url, init) => {
            Object.assign(f.metadata, { immutable: false });
            return f.reply(url, 201, JSON.parse(init.body).properties);
        });
        expect(await f.run()).toBe('hold');
        expect(f.records).toHaveLength(1);
        expect(await f.run(f.build())).toBe('hold');
        expect(f.post).toHaveBeenCalledTimes(1);
    });

it('denies direct insertion even with an occupied marker and matching saved evidence', async () => {
    const f = fixture();
    await f.run();
    const fresh = f.build();
    await fresh.inspect();
    await fresh.custody.readMarker(f.lookup.requestId);
    await expect(fresh.create(f.lookup, f.records[0]!)).rejects.toThrow(/^Claim insert uncertain$/);
    expect(f.post).toHaveBeenCalledTimes(1);
});

it.each(['collision', 'attempt', 'metadata', 'native', 'lost marker', 'ambiguous'])(
    'requires separate keys and verified original custody before POST: %s', async fault => {
        const f = fixture();
        if (fault === 'collision') f.reservation.properties.request = f.lookup.index.requestProperty;
        if (fault === 'attempt') f.reservation.attemptProperty = f.lookup.index.evidenceProperty;
        if (fault === 'metadata') Object.assign(f.metadata, { unique: false });
        if (fault === 'native') f.pin.submissionKey = 'other';
        if (fault === 'lost marker') f.createOnce.mockRejectedValueOnce(new Error('unknown'));
        if (fault === 'ambiguous') f.readMarker.mockResolvedValueOnce({ coverage: 'complete', records: ['one', 'two'] });
        expect(await f.run()).toBe('hold');
        expect(f.post).not.toHaveBeenCalled();
    });
