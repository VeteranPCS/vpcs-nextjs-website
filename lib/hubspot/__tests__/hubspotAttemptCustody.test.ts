import { createHubSpotAttemptCustody } from '../hubspotAttemptCustody';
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
    const marker = { ...index, requestProperty: 'sample_marker', evidenceProperty: 'sample_evidence' };
    const markerMetadata = { ...metadata, ...marker };
    const reply = (url: string, status: number, properties: Record<string, string>, id: string) => ({
        url, status, redirected: false, headers: new Headers({ 'content-type': 'application/json' }),
        json: async () => ({ id, archived: false, createdAt: '2025-01-01T00:00:00Z',
            updatedAt: '2025-01-01T00:00:00Z', properties }),
    });
    type MarkerPort = Parameters<typeof createHubSpotAttemptCustody>[3];
    let stored: Record<string, string> | undefined;
    let claimed: Record<string, string> | undefined;
    const markerPost = vi.fn<MarkerPort['post']>(async (url, init) => {
        if (stored) return reply(url, 409, {}, '101');
        const saved = JSON.parse(init.body).properties;
        stored = saved;
        return reply(url, 201, saved, '101');
    });
    const markerGet = vi.fn<MarkerPort['get']>(async (key, url) => {
        const receipt = { ...key, coverage: 'complete', consistency: 'strong' } as const;
        return stored ? { receipt, response: reply(url, 200, stored, '101') } : {
            receipt, response: reply(url, 404, {}, '101'),
            absence: { ...key, coverage: 'complete', records: [] },
        };
    });
    const markerPort = { authenticated: true, isolated: true, boundIndex: structuredClone(marker),
        inspect: async () => markerMetadata, get: markerGet, post: markerPost } as const;
    const claimPost = vi.fn<MarkerPort['post']>(async (url, init) => {
        if (claimed) return reply(url, 409, {}, '102');
        const saved = JSON.parse(init.body).properties;
        claimed = saved;
        return reply(url, 201, saved, '102');
    });
    const build = () => {
        const custody = createHubSpotAttemptCustody(lookup, marker, reservation, markerPort);
        return createHubSpotClaimTransport(lookup, pin, reservation, {
            authenticated: true, isolated: true, boundIndex: index, ...custody,
            inspect: async () => metadata, post: claimPost,
            get: async (key, url) => ({
                receipt: { ...key, coverage: 'complete', consistency: 'strong' },
                response: reply(url, claimed ? 200 : 404, claimed ?? {}, '102'),
            }),
        });
    };
    const run = () => claimNativeAgent(index, build(), 1000, { readOriginal }, pin, customer,
        Object.entries(fields), selection, form, current, { outcome: 'new' });
    return { run, build, marker, reservation, requestId, markerPost, markerGet, markerMetadata, markerPort,
        claimPost, reply, stored: () => stored, save: (data: Record<string, string>) => { stored = data; } };
}

it('uses the single successful atomic insert through the actual claim transport and restart', async () => {
    const f = fixture();
    const results = await Promise.all([f.run(), f.run()]);
    expect(results.filter(r => r !== 'hold')).toEqual([expect.objectContaining({ kind: 'propose-first-write' })]);
    expect(f.markerPost).toHaveBeenCalledTimes(2);
    const url = 'https://api.hubapi.com/crm/v3/objects/2-999';
    expect(f.markerPost.mock.calls[0]).toEqual([url, {
        method: 'POST', redirect: 'error', cache: 'no-store', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ properties: { sample_marker: f.requestId, sample_evidence: f.stored()!.sample_evidence, intake_row_key: 'm-' + f.requestId } }),
    }]);
    expect(f.markerGet.mock.calls[0]![1]).toBe(url + '/' + f.requestId +
        '?idProperty=sample_marker&properties=sample_marker%2Csample_evidence%2Cintake_row_key');
    expect(JSON.parse(f.claimPost.mock.calls[0]![1].body).properties.sample_original).toBe(f.stored()!.sample_evidence);
    expect(await f.run()).toBe('hold');
    expect(f.markerPost).toHaveBeenCalledTimes(2);
    expect(f.claimPost).toHaveBeenCalledTimes(1);
});

it.each(['bare miss', 'wrong key', 'unavailable', 'retention', 'target'])('rejects %s before insert', async fault => {
    const f = fixture();
    if (fault === 'retention') Object.assign(f.markerMetadata, { immutable: false });
    else if (fault === 'unavailable') f.markerGet.mockRejectedValueOnce(new Error('unavailable'));
    else f.markerGet.mockImplementationOnce(async (key, url) => ({
        receipt: { ...key, requestId: fault === 'target' ? 'other' : key.requestId,
            coverage: 'complete', consistency: 'strong' },
        response: f.reply(url, 404, {}, '101'),
        ...(fault !== 'bare miss' && { absence: { ...key, requestId: fault === 'wrong key' ? 'other' : key.requestId,
            coverage: 'complete' as const, records: [] } }),
    }));
    expect(await f.run()).toBe('hold');
    expect(f.markerPost).not.toHaveBeenCalled();
    expect(f.claimPost).not.toHaveBeenCalled();
});

it.each(['lost', 'bad ack', 'primary ack', 'primary read', 'missing', 'changed row', 'changed evidence', 'drift'])(
    'retains a spent marker through %s and restart', async fault => {
        const f = fixture();
        f.markerPost.mockImplementationOnce(async (url, init) => {
            const saved = JSON.parse(init.body).properties;
            f.save(saved);
            if (fault === 'primary ack') return f.reply(url, 201, { ...saved, intake_row_key: 'c-' + f.requestId }, '101');
            if (fault === 'primary read') f.save({ ...saved, intake_row_key: 'm-other' });
            if (fault === 'lost') throw new Error('reply lost');
            if (fault === 'drift') Object.assign(f.markerMetadata, { unique: false });
            if (fault === 'missing') f.markerGet.mockRejectedValueOnce(new Error('missing'));
            if (fault === 'changed row' || fault === 'changed evidence') {
                f.markerGet.mockImplementationOnce(async (key, href) => ({
                    receipt: { ...key, coverage: 'complete', consistency: 'strong' },
                    response: f.reply(href, 200, fault === 'changed evidence'
                        ? { ...saved, sample_evidence: 'changed' } : saved, fault === 'changed row' ? '999' : '101'),
                }));
            }
            return f.reply(url, 201, fault === 'bad ack' ? {} : saved, '101');
        });
        expect(await f.run()).toBe('hold');
        Object.assign(f.markerMetadata, { unique: true });
        expect(await f.run()).toBe('hold');
        expect(f.markerPost).toHaveBeenCalledTimes(1);
        expect(f.claimPost).not.toHaveBeenCalled();
    });

it('rejects overlapping claim and reservation keys before transport', () => {
    const f = fixture();
    for (const name of ['intake_row_key', 'sample_request', 'sample_original', f.reservation.attemptProperty, f.reservation.properties.request]) {
        f.marker.requestProperty = name;
        f.markerPort.boundIndex.requestProperty = name;
        expect(f.build).toThrow('Attempt custody unavailable');
    }
    expect(f.markerGet).not.toHaveBeenCalled();
});
