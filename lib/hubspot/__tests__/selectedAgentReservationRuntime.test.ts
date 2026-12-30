import { expect, it, vi } from 'vitest';
import { POST } from '@/app/api/v1/hubspot/agent-reservations/route';
import type { ReservationCreatePort } from '../hubspotReservationCreate';
import { planSelectedAgentForm } from '../selectedAgentForm';
import { createSelectedAgentReservationPost } from '../selectedAgentReservationRuntime';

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
    const origin = 'https://protected.example.test';
    const approval = { hostedGate: 'approved-dev-test' as const, origin, config: structuredClone(config), requestId, attempt };
    const proof = { attempt, reviewed, choice, directory, href: '/sample', form, current, business: Object.entries(fields) };
    const admit = vi.fn(async () => proof);
    const readApproval = vi.fn(() => approval);
    const handler = createSelectedAgentReservationPost({ origin, config, pin }, readApproval, admit, port);
    const request = () => new Request(origin + '/api/v1/hubspot/agent-reservations', {
        method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(callback),
    });
    const run = () => handler(request());
    return { run, request, proof, admit, approval, callback, pin, post, get, properties, observed, row, reply };
}

it('leaves the route disabled and admits one Colorado reservation only after independent GET', async () => {
    const f = setup();
    expect((await POST(f.request())).status).toBe(503);
    expect(f.post).not.toHaveBeenCalled();
    const responses = await Promise.all([f.run(), f.run()]);
    expect(responses.map(r => r.status).sort()).toEqual([201, 409]);
    expect(await responses.find(r => r.status === 201)!.json()).toEqual({ status: 'reserved' });
    expect(f.post).toHaveBeenCalledTimes(1);
    expect(f.get).toHaveBeenCalledTimes(1);
    expect(f.post).toHaveBeenCalledBefore(f.get);
    expect(JSON.parse(f.post.mock.calls[0]![1].body)).toEqual({ properties: f.properties });
    expect(f.get.mock.calls[0]![0]).toContain('/' + f.pin.requestId + '?idProperty=sample_request&' +
        'properties=sample_request%2Csample_attempt%2Csample_status%2Csample_owner%2Csample_time%2Csample_record%2Cintake_row_key');
});

it.each(['approval', 'schema', 'attempt', 'review', 'agent', 'area', 'owner', 'business', 'admission'])(
    'holds changed %s before create', async fault => {
        const f = setup();
        if (fault === 'approval') f.approval.requestId = f.pin.attempt;
        if (fault === 'schema') f.approval.config.schemaRevision = 'other';
        if (fault === 'attempt') f.proof.attempt = f.pin.requestId;
        if (fault === 'review') f.proof.reviewed = f.pin.reviewed.replace('agent-one', 'agent-two');
        if (fault === 'agent') Object.assign(f.proof.current.assignment, { agentId: 'agent-two' });
        if (fault === 'area') f.proof.choice.area = 'South';
        if (fault === 'owner') Object.assign(f.proof.current.ownerEvidence.matches[0]!, { ownerId: '123' });
        if (fault === 'business') f.callback[0]![1] = 'Other';
        if (fault === 'admission') f.admit.mockRejectedValueOnce(new Error('unavailable'));
        const result = await f.run();
        expect(await result.json()).toEqual({ status: 'hold' });
        expect(f.post).not.toHaveBeenCalled();
        expect(f.get).not.toHaveBeenCalled();
    });

it.each(['lost', 'different row', 'revoked'])('holds %s and never reissues the operation', async fault => {
    const f = setup();
    if (fault === 'lost') f.post.mockRejectedValueOnce(new Error('unknown outcome'));
    if (fault === 'different row') f.observed.properties.sample_owner = '999';
    if (fault === 'revoked') f.post.mockImplementationOnce(async url => {
        f.approval.origin = 'https://other.example.test';
        return f.reply(url, 201, f.row);
    });
    expect(await (await f.run()).json()).toEqual({ status: 'hold' });
    expect(await (await f.run()).json()).toEqual({ status: 'hold' });
    expect(f.post).toHaveBeenCalledTimes(1);
    expect(f.get).toHaveBeenCalledTimes(fault === 'lost' ? 0 : 1);
});
