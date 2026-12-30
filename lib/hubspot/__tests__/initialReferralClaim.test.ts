import { expect, it, vi } from 'vitest';
import { initialReferralClaim } from '../initialReferralClaim';
import { createDevTestDealTransport, type DevTestDealPorts } from '../devTestDealTransport';
import { claimSelectedAgent, type SelectedAgentClaim } from '../claimSelectedAgent';
import { buildSelectedAgentDealCreate } from '../selectedAgentDealCreate';
import { planSelectedAgentForm } from '../selectedAgentForm';
import type { ReferralWriter } from '../referralRequestStore';

vi.mock('server-only', () => ({}));

function fixture() {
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

    const args = [Object.entries(fields), selection, {
        ...scope, verified: true, service: 'agent', bucket: 'chose_an_agent', observed: target,
    }, current, { outcome: 'new' }] as const;
    const plan = planSelectedAgentForm(...args);
    if (plan.kind !== 'plan') throw Error('fixture');
    const claim = { originalSelection, customerBinding, retained: JSON.stringify(plan) };
    const attempt = 'aaaaaaaa-0000-4000-8000-000000000001';
    const reference = '1234567890abcdef1234567890abcdef';
    const reservation = { source: 'independent-server', status: 'reserved', target, requestId,
        field: 'synthetic_join', reference, reservedAtMs: 1000, expiresAtMs: 2000 };
    const retained = JSON.stringify({ retainedAttempt: attempt, reviewed: JSON.stringify({ originalSelection }) });
    const entries = Object.entries(fields);
    const record = JSON.stringify({ reservation, retained, blanks: {}, entries });
    const approved = { status: 'published', protection: 'protected', purpose: 'synthetic-only',
        deployment: 'hubspot-dev-test', target };
    const base = { binding: 'fixture', requestId, attempt, reference, record, publication: JSON.stringify(approved),
        payloadBytes: 32000, bodyBytes: 64000 };
    const body = JSON.stringify({ fields: [...entries, ['synthetic_join', reference]].map(
        ([name, value]) => ({ name, value, objectTypeId: '0-1' })) });
    const marker = JSON.stringify({ approved, record, body, dispatchFromMs: 1250 });
    type Row = NonNullable<Awaited<ReturnType<ReferralWriter['insert']>>>['inserted'];
    const rows = new Map<string, Row>();
    for (const [role, payload] of [['r', record], ['m', marker]] as const) {
        const key = role + '-' + requestId;
        rows.set(key, { id: String(rows.size+1), properties: { intake_row_key: key,
            attempt: role === 'r' ? attempt : 'm-' + attempt, payload } });
    }
    const insert = vi.fn<ReferralWriter['insert']>(async (_, actor, role, properties) => {
        if (rows.has(properties.intake_row_key)) return null;
        const inserted = { id: '3', properties };
        rows.set(properties.intake_row_key, structuredClone(inserted));
        return { binding: base.binding, actor, role, inserted };
    });
    let currentProof = true;
    const port: ReferralWriter = {
        current: () => true, granted: (_, actor) => actor === 'first', insert,
        proof: () => currentProof ? { reservation: base, marker, claim, accepted, customer } : null,
        async read(key) {
            const row = rows.get(key);
            return { binding: base.binding, consistency: 'strong', records: row ? [structuredClone(row)] : [] };
        },
    };
    const open = () => initialReferralClaim({ ...base, claim }, 'first', port);
    const winner = { ...claim, holderId: 'cccccccc-0000-4000-8000-000000000003' };
    return { open, requestId, winner, rows, insert, revoke: () => { currentProof = false; },
        args, accepted, customer, current, originalSelection, target };
}

it('uses the actual claim planner and transport for one synthetic invocation', async () => {
    const f = fixture();
    const { requestId, accepted, customer, current, originalSelection, target } = f;
    const invocation = f.open();
    const winners: SelectedAgentClaim[] = [];
    const proposal = await claimSelectedAgent({
        async createIfAbsent(key, claim) {
            const response = await invocation.claims.createIfAbsent(key, claim);
            if (response.status === 'created') winners.push(claim);
            return response;
        },
    }, 5000, accepted, customer, ...f.args);
    const winner = winners[0];
    if (!winner || proposal === 'hold') throw new Error('Fixture held');
    const { holderId, retained } = winner;
    const customerBinding = accepted.customerBinding;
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

    const post = vi.fn<DevTestDealPorts['post']>(async (_, url, init) => ({
        target, response: { status: 201, url, headers: new Headers({ 'content-type': 'application/json' }),
            redirected: false, json: async () => ({ id: '101', archived: false, properties: JSON.parse(init.body).properties }) },
    }));
    const transport = () => createDevTestDealTransport(approval, {
        consumeOnce: invocation.consumeOnce, inspect: () => approval, post, readCommit: async () => null,
    }, 1000);
    const results = await Promise.allSettled([transport(), transport()].map(t => t.consumeAndCreate(winner, command)));
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect(post).toHaveBeenCalledOnce();
    expect(f.insert).toHaveBeenCalledOnce();
    expect(await f.open().consumeOnce(requestId, winner)).toBeNull();
});

it('excludes cold readers and duplicate claim attempts even with the exact persisted winner', async () => {
    const { open, requestId, winner, insert } = fixture();
    const first = open();
    expect((await first.claims.createIfAbsent(requestId, winner)).status).toBe('created');
    const cold = open();
    expect((await cold.claims.createIfAbsent(requestId, winner)).status).toBe('uncertain');
    expect(await cold.consumeOnce(requestId, winner)).toBeNull();
    expect(insert).toHaveBeenCalledOnce();
    first.close();
    expect(await first.consumeOnce(requestId, winner)).toBeNull();
});

it('only the winning concurrent insertion can issue a receipt', async () => {
    const { open, requestId, winner, rows } = fixture();
    const ops = [open(), open()];
    const results = await Promise.all(ops.map(op => op.claims.createIfAbsent(requestId, winner)));
    const receipts = await Promise.all(ops.map(op => op.consumeOnce(requestId, winner)));
    expect(receipts.filter(Boolean)).toHaveLength(1);
    expect(receipts.map(Boolean)).toEqual(results.map(r => r.status === 'created'));
    expect(rows.size).toBe(3);
});

it('withholds a late successful acknowledgment even if the claim survives', async () => {
    const { open, requestId, winner, rows, insert } = fixture();
    const put = insert.getMockImplementation()!;
    const clock = vi.spyOn(performance, 'now').mockReturnValue(1);
    try {
        insert.mockImplementationOnce(async (...args) => {
            const reply = await put(...args);
            clock.mockReturnValue(5001);
            return reply;
        });
        const first = open();
        expect((await first.claims.createIfAbsent(requestId, winner)).status).toBe('uncertain');
        expect(rows.size).toBe(3);
        expect(await first.consumeOnce(requestId, winner)).toBeNull();
        expect(await open().consumeOnce(requestId, winner)).toBeNull();
    } finally {
        clock.mockRestore();
    }
});

it.each(['lost','before','wrong','replacement','revoked','closed','pending'])('burns or withholds on %s', async mode => {
    const f = fixture();
    const { requestId, winner, insert } = f;
    const op = f.open();
    if (mode === 'lost') {
        const put = insert.getMockImplementation()!;
        insert.mockImplementationOnce(async (...args) => { await put(...args); throw Error('lost'); });
    }
    if (mode === 'before') expect(await op.consumeOnce(requestId, winner)).toBeNull();
    const pending = op.claims.createIfAbsent(requestId, winner);
    if (mode === 'pending') expect(await op.consumeOnce(requestId, winner)).toBeNull();
    const result = await pending;
    if (['lost','before','pending'].includes(mode)) expect(result.status).toBe('uncertain');
    else expect(result.status).toBe('created');
    if (mode === 'wrong') expect(await op.consumeOnce(requestId, { ...winner, retained: '{}' })).toBeNull();
    if (mode === 'replacement') f.rows.get('c-' + requestId)!.id = '4';
    if (mode === 'revoked') f.revoke();
    if (mode === 'closed') op.close();
    expect(await op.consumeOnce(requestId, winner)).toBeNull();
    expect(await op.consumeOnce(requestId, winner)).toBeNull();
    expect(insert.mock.calls.length).toBeLessThanOrEqual(1);
});
