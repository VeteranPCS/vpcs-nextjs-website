import { expect, it, vi } from 'vitest';
import { claimSelectedAgent, type SelectedAgentClaim } from '../claimSelectedAgent';
import { buildSelectedAgentDealCreate } from '../selectedAgentDealCreate';

vi.mock('server-only', () => ({}));

async function fixture() {
    const requestId = 'sample-request';
    const target = { environment: 'dev-test', account: 'sample', form: 'intro', revision: 'v1' } as const;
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
    if (!winner || proposal === 'hold') throw new Error('Fixture did not win');
    const { holderId, retained } = winner;
    const grant = { source: 'durable-claim', status: 'initial-grant', holderId, retained, customerBinding } as const;
    const pins = {
        uniqueDealProperty: 'sample_request',
        lifecycle: { target, service: 'agent' as const, pipeline: 'sample-pipe', stage: 'sample-stage' },
        relationships: { target, requestId, customerId: '201', agentId: '202', areaId: '301', areaObjectType: '2-900001',
            forward: { default: 11, customer: 21, agent: 22 }, reverse: { default: 12, customer: 23, agent: 24 },
            toArea: { category: 'USER_DEFINED' as const, typeId: 31 }, fromArea: { category: 'USER_DEFINED' as const, typeId: 32 } },
    };
    const verified = structuredClone(pins);
    const directory = { originalSelection, current, accepted };
    const args: Parameters<typeof buildSelectedAgentDealCreate> = [
        proposal, holderId, grant, winner, customer, directory, pins, verified,
    ];
    return { args, pins, verified, current, customer, build: () => buildSelectedAgentDealCreate(...args) };
}

it('builds only the first Colorado Deal from the winning assignment and transaction Area', async () => {
    const f = await fixture();
    const command = f.build();
    if (command === 'hold') throw new Error('Held');
    const standard = { associationCategory: 'HUBSPOT_DEFINED', associationTypeId: 11 };
    const custom = (associationTypeId: number) => ({ associationCategory: 'USER_DEFINED', associationTypeId });
    expect(command).toMatchObject({ method: 'POST', path: '/crm/v3/objects/deals', target: f.pins.lifecycle.target });
    expect(JSON.parse(command.body)).toStrictEqual({
        properties: { sample_request: 'sample-request', dealname: 'Alex Example - Boulder, CO', hubspot_owner_id: '401',
            pipeline: 'sample-pipe', dealstage: 'sample-stage', vpcs_agent_acceptance_status: 'pending',
            vpcs_destination_state: 'co' },
        associations: [
            { to: { id: '201' }, types: [standard, custom(21)] },
            { to: { id: '202' }, types: [standard, custom(22)] },
            { to: { id: '301' }, types: [custom(31)] },
        ],
    });
});

it.each(['committed', 'uncertain', 'pending', 'concurrent', 'conflict'] as const)('holds %s claims', async status => {
    const f = await fixture();
    f.args[2] = { ...f.args[2], status };
    expect(f.build()).toBe('hold');
});

it.each(['holder', 'winner', 'recovery', 'stale', 'owner', 'identity', 'title', 'admission', 'target', 'mapping',
    'collision', 'roles', 'area', 'request', 'partner', 'missing'])('holds altered %s evidence', async fault => {
    const f = await fixture();
    const { args, verified, pins, current } = f;
    if (fault === 'holder') args[1] = 'another';
    if (fault === 'winner') args[3] = { ...args[3], originalSelection: '{}' };
    if (fault === 'recovery') Object.assign(args[2], { recovery: true });
    if (fault === 'stale') Object.assign(current.assignment, { revision: 'r2' });
    if (fault === 'owner') Object.assign(current.ownerEvidence.matches[0]!, { ownerId: '402' });
    if (fault === 'identity') f.customer.contactId = '203';
    if (fault === 'title') args[2] = { ...args[2], retained: args[2].retained.replace('Boulder, CO', 'Other, CO') };
    if (fault === 'admission') Object.assign(args[5].accepted, { matches: 2 });
    if (fault === 'target') Object.assign(verified.lifecycle.target, { account: 'other' });
    if (fault === 'mapping') verified.lifecycle.stage = 'progressed';
    if (fault === 'missing') Reflect.deleteProperty(verified, 'uniqueDealProperty');
    for (const p of [verified, pins]) {
        if (fault === 'collision') p.uniqueDealProperty = 'vpcs_destination_state';
        if (fault === 'roles') p.relationships.forward.agent = p.relationships.forward.customer;
        if (fault === 'area') p.relationships.areaId = '302';
        if (fault === 'request') p.relationships.requestId = 'another';
        if (fault === 'partner') p.relationships.agentId = '203';
    }
    expect(f.build()).toBe('hold');
});
