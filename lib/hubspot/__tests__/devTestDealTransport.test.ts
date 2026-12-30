import { expect, it, vi } from 'vitest';
import { createDevTestDealTransport, type DevTestDealPorts } from '../devTestDealTransport';
import { claimSelectedAgent, type SelectedAgentClaim } from '../claimSelectedAgent';
import { buildSelectedAgentDealCreate } from '../selectedAgentDealCreate';
import { readHubSpotInitialObservation } from '../hubspotInitialReadback';
import { confirmSelectedAgent } from '../confirmSelectedAgent';

vi.mock('server-only', () => ({}));

async function fixture() {
    const requestId = 'bbbbbbbb-0000-4000-8000-000000000002';
    const target = { environment: 'dev-test', account: 'sample', form: 'copy', revision: 'v1' } as const;
    const scope = { requestId, state: 'CO' } as const;
    const region = { ...scope, environment: 'dev-test', account: 'sample', region: 'BETH', purpose: 'colorado-stand-in' } as const;
    const regionalOwner = { ...region, ownerId: '401' };
    const transaction = { areaId: '301', city: 'Boulder' };
    const selection = { ...scope, verified: true, identity: target, assignmentRevision: 'r1', directoryVersion: 'v1',
        binding: { contact: '202', areaId: '302' }, transaction, regionalOwner } as const;
    const current = { ...scope, verified: true, service: 'agent', directoryVersion: 'v1', coverageAreaId: '302',
        assignment: { ...scope, agentId: '202', revision: 'r1', status: 'eligible' },
        area: { ...scope, ...transaction, verified: true },
        ownerEvidence: { ...region, source: 'independent-server', coverage: 'complete',
            matches: [{ ownerId: '401', active: true, assignable: true }] } } as const;
    const person = { requestId, customerKey: 'person', contactId: '201' };
    const customer = { ...person, currentIdentityRevision: 'v1', identityEvidence: {
        ...person, target, source: 'independent-server', coverage: 'complete', resolution: 'verified-existing',
        revision: 'v1', distinctIdentities: 1, unresolved: 0, conflicts: 0,
    } };
    const fields = { firstname: 'Alex', lastname: 'Example', email: 'sample@example.test', mobilephone: '',
        vpcs_destination_state: 'co', vpcs_customer_intake_bucket: 'chose_an_agent' } as const;
    const originalSelection = JSON.stringify(selection);
    const customerBinding = JSON.stringify(customer.identityEvidence);
    const accepted = { source: 'independent-server', status: 'accepted', matches: 1, customerBinding,
        originalSelection, binding: { identity: target, requestId, optIn: null, regionalOwner, fields } } as const;
    const winners: SelectedAgentClaim[] = [];
    const proposal = await claimSelectedAgent({
        async createIfAbsent(key, claim) {
            winners.push(structuredClone(claim));
            return { status: 'created', requestId: key, claim };
        },
    }, 1000, accepted, customer, Object.entries(fields), selection, {
        ...scope, verified: true, service: 'agent', bucket: 'chose_an_agent', observed: target,
    }, current, { outcome: 'new' });
    const winner = winners[0];
    if (!winner || proposal === 'hold') throw new Error('Fixture held');
    const { holderId, retained } = winner;
    const grant = { source: 'durable-claim', status: 'initial-grant', holderId, retained, customerBinding } as const;
    const configured = {
        uniqueDealProperty: 'vpcs_referral_request_id',
        lifecycle: { target, service: 'agent' as const, pipeline: 'sample-pipe', stage: 'sample-stage' },
        relationships: { target, requestId, customerId: '201', agentId: '202', areaId: '301', areaObjectType: '2-900001',
            forward: { default: 11, customer: 21, agent: 22 }, reverse: { default: 12, customer: 23, agent: 24 },
            toArea: { category: 'USER_DEFINED' as const, typeId: 31 }, fromArea: { category: 'USER_DEFINED' as const, typeId: 32 } },
    };
    const directory = { originalSelection, current, accepted };
    const command = buildSelectedAgentDealCreate(proposal, holderId, grant, winner, customer, directory,
        configured, structuredClone(configured));
    if (command === 'hold') throw new Error('Fixture held');
    const approval = { deployment: 'hubspot-dev-test', protection: 'protected', purpose: 'synthetic-only',
        audience: 'deals:create', configured, customer, directory } as const;
    const observed = structuredClone(approval);
    let spent = false;
    const receipt = { requestId, winner, grant };
    const consumeOnce = vi.fn<DevTestDealPorts['consumeOnce']>(async () => {
        if (spent) return null;
        spent = true;
        return receipt;
    });
    const properties = { vpcs_referral_request_id: requestId, dealname: 'Alex Example - Boulder, CO',
        hubspot_owner_id: '401', pipeline: 'sample-pipe', dealstage: 'sample-stage',
        vpcs_destination_state: 'co', vpcs_agent_acceptance_status: 'pending' };
    const row = { id: '101', archived: false, properties: { ...properties } };
    const response = (url: string, data: unknown, status = 200) => ({ status, url, redirected: false,
        headers: new Headers({ 'content-type': 'application/json' }), json: async () => data });
    const reply = { target: { ...target }, response: response('https://api.hubapi.com/crm/v3/objects/deals', row, 201) };
    const post = vi.fn<DevTestDealPorts['post']>(async () => reply);
    const edge = (toObjectId: number, ...ids: number[]) => ({ toObjectId, associationTypes: ids.map(typeId => ({
        category: typeId < 20 ? 'HUBSPOT_DEFINED' : 'USER_DEFINED', typeId, label: typeId >= 20 && typeId < 30 ? 'Sample' : null,
    })) });
    const graph = new Map([
        ['deals/101/associations/contacts', [edge(201, 11, 21), edge(202, 11, 22)]],
        ['deals/101/associations/2-900001', [edge(301, 31)]],
        ['contacts/201/associations/deals', [edge(101, 12, 23)]],
        ['contacts/202/associations/deals', [edge(101, 12, 24)]],
        ['2-900001/301/associations/deals', [edge(101, 32)]],
    ]);
    const dealId = '101';
    const readDeal = vi.fn(async (_: unknown, url: string) => ({
        target, response: response(url, { id: dealId, archived: false, properties }),
    }));
    const readEdges = vi.fn(async (_: unknown, url: string) => ({
        target, visibility: 'complete' as const, response: response(url, {
            results: graph.get(new URL(url).pathname.slice('/crm/v4/objects/'.length)),
        }),
    }));
    const commit = {
        winner, commit: { ...winner, source: 'independent-commit', status: 'committed', requestId },
        expected: { ...customer, dealId, ownerByRegion: { BETH: '401' }, original: {
            ...transaction, target, assignmentRevision: 'r1', state: 'CO', agentId: '202', region: 'BETH',
            title: 'Alex Example - Boulder, CO', retainedBinding: JSON.stringify(accepted.binding),
        } },
        pins: { relationships: { ...configured.relationships, dealId }, lifecycle: configured.lifecycle,
            deal: { target, requestProperty: configured.uniqueDealProperty, expected: {
                requestId, dealId, owner: '401', title: 'Alex Example - Boulder, CO',
            } } },
        evidence: { source: 'independent-readback', target, requestId, coverage: { customers: 'complete', deals: 'complete' },
            customers: [{ stableKey: 'person', contactId: '201' }], deals: [{ dealId, service: 'agent' }],
            assignment: { revision: 'r1', agentId: '202', status: 'eligible' } },
        deals: { isolated: true, boundTarget: target, uniqueDealProperty: configured.uniqueDealProperty, get: readDeal },
        associations: { isolated: true, boundTarget: target, get: readEdges },
    } as const;
    const readCommit = vi.fn<DevTestDealPorts['readCommit']>(async () => commit);
    const ports = { inspect: () => observed, consumeOnce, post, readCommit };
    const build = () => createDevTestDealTransport(approval, ports, 1000);
    const handler = build();
    const run = () => handler.consumeAndCreate(winner, command);
    const verify = async () => {
        const data = await handler.readCommit();
        if (!data) return 'hold';
        const { pins, evidence, deals, associations, expected } = data;
        const observation = await readHubSpotInitialObservation(JSON.parse(retained), expected, pins, evidence, deals, associations);
        return confirmSelectedAgent(winner, data.commit, current, { ...expected, accepted }, observation);
    };
    return { run, verify, handler, command, winner, ports, observed, receipt, reply, row, graph, readDeal,
        readEdges, build, requestId, target, properties, approval };
}

it('consumes the actual winner once and verifies a distinct unique-key read, lifecycle and reciprocal graph', async () => {
    const f = await fixture();
    const other = f.build();
    const outcomes = await Promise.allSettled([f.run(), other.consumeAndCreate(f.winner, f.command)]);
    expect(outcomes.map(x => x.status)).toEqual(['fulfilled', 'rejected']);
    expect(f.ports.post.mock.calls).toStrictEqual([[f.target, 'https://api.hubapi.com/crm/v3/objects/deals', {
        method: 'POST', redirect: 'error', cache: 'no-store', credentials: 'omit',
        headers: { 'Content-Type': 'application/json' }, body: f.command.body, signal: expect.any(AbortSignal),
    }]]);
    expect(f.ports.readCommit).not.toHaveBeenCalled();
    expect(await f.verify()).toBe('verified');
    expect(f.readDeal.mock.calls[0]?.[1]).toContain('/deals/' + f.requestId + '?idProperty=vpcs_referral_request_id&');
    expect(f.readDeal).toHaveBeenCalledTimes(2);
    expect(f.readEdges).toHaveBeenCalledTimes(5);
    f.graph.delete('contacts/202/associations/deals');
    expect(await f.verify()).toBe('hold');
    await expect(f.run()).rejects.toThrow();
    expect(f.ports.post).toHaveBeenCalledOnce();
});

it.each(['title', 'owner', 'lifecycle', 'area', 'property', 'claim', 'receipt', 'target', 'revoked', 'command'])(
    'does not send for mismatched %s', async fault => {
        const f = await fixture();
        const body = JSON.parse(f.command.body);
        if (fault === 'title') body.properties.dealname = 'Other';
        if (fault === 'owner') body.properties.hubspot_owner_id = '402';
        if (fault === 'lifecycle') body.properties.dealstage = 'later';
        if (fault === 'area') body.associations[2].to.id = '302';
        if (fault === 'property') body.properties.vpcs_referral_request_id = 'other';
        if (fault === 'claim') Object.assign(f.receipt.grant, { status: 'pending' });
        if (fault === 'receipt') Object.assign(f.observed.directory.accepted, { matches: 2 });
        if (fault === 'target') Object.assign(f.observed.configured.lifecycle.target, { account: 'other' });
        if (fault === 'revoked') f.ports.consumeOnce.mockImplementationOnce(async () => {
            Object.assign(f.observed, { protection: 'public' });
            return f.receipt;
        });
        const command = { ...f.command, body: JSON.stringify(body) };
        if (fault === 'command') Object.assign(command, { method: 'PATCH' });
        await expect(f.handler.consumeAndCreate(f.winner, command)).rejects.toThrow();
        expect(f.ports.consumeOnce).toHaveBeenCalledTimes(['claim', 'revoked'].includes(fault) ? 1 : 0);
        expect(f.ports.post).not.toHaveBeenCalled();
    });

it.each(['lost', 'conflict', 'wrong id', 'wrong target', 'redirect', 'wrong property', 'missing commit'])(
    'holds %s without retry or self-confirmation', async fault => {
        const f = await fixture();
        if (fault === 'lost') f.ports.post.mockRejectedValueOnce(new Error('private'));
        if (fault === 'conflict') f.reply.response.status = 409;
        if (fault === 'redirect') f.reply.response.redirected = true;
        if (fault === 'wrong property') f.row.properties.vpcs_referral_request_id = 'other';
        if (fault === 'wrong target') Object.assign(f.reply.target, { account: 'other' });
        if (fault === 'wrong id') f.row.id = '999';
        if (fault === 'missing commit') f.ports.readCommit.mockResolvedValueOnce(null);
        if (fault === 'wrong id' || fault === 'missing commit') await f.run();
        else await expect(f.run()).rejects.toThrow('Deal creation held');
        expect(await f.verify()).toBe('hold');
        await expect(f.run()).rejects.toThrow();
        expect(f.ports.post).toHaveBeenCalledOnce();
    });

it('aborts a stalled POST and never reissues from a fresh instance', async () => {
    const f = await fixture();
    f.ports.post.mockImplementationOnce(() => new Promise(() => {}));
    const handler = createDevTestDealTransport(f.approval, f.ports, 100);
    await expect(handler.consumeAndCreate(f.winner, f.command)).rejects.toThrow('Deal creation held');
    expect(f.ports.post.mock.calls[0]?.[2].signal.aborted).toBe(true);
    expect(await handler.readCommit()).toBeNull();
    await expect(f.build().consumeAndCreate(f.winner, f.command)).rejects.toThrow();
    expect(f.ports.post).toHaveBeenCalledOnce();
});

it('holds a different unique key even if both mappings agree', async () => {
    const f = await fixture();
    for (const binding of [f.approval, f.observed]) binding.configured.uniqueDealProperty = 'other_key';
    expect(() => f.build()).toThrow();
    expect(f.ports.consumeOnce).not.toHaveBeenCalled();
    expect(f.ports.post).not.toHaveBeenCalled();
});

it('holds a changed Area during consumption without another grant or POST', async () => {
    const f = await fixture();
    const command = { ...f.command };
    f.ports.consumeOnce.mockImplementationOnce(async () => {
        const body = JSON.parse(command.body);
        body.associations[2].to.id = '302';
        command.body = JSON.stringify(body);
        return f.receipt;
    });
    await expect(f.handler.consumeAndCreate(f.winner, command)).rejects.toThrow();
    await expect(f.run()).rejects.toThrow();
    expect(f.ports.consumeOnce).toHaveBeenCalledOnce();
    expect(f.ports.post).not.toHaveBeenCalled();
});
