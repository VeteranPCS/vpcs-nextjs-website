import { submitCustomerWebsiteLead } from '../../leads/customer-action';
import { expect, it, vi } from 'vitest';
import { planSelectedAgentForm } from '../selectedAgentForm';
import { compareWebsiteAdmission, createAdmissionProviderPost, readAdmissionProvider } from '../agentAdmissionProvider';
import { prepareWebsiteAgentAnswers } from '../websiteAgentAnswers';
import type { AdmissionPort } from '../agentAdmissionStorage';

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
    const reservation = { source: 'independent-server', status: 'reserved', requestId, target,
        field, reference, reservedAtMs: 1100, expiresAtMs: 2000 } as const;
    const draft = { kind: 'isolated-colorado-contact-answers', target,
        heldOriginal: { form: 'held', revision: 'original-v1' } } as const;
    const capability = { ...draft, source: 'independent-server', correlation: 'round-trip',
        fields: ['firstname', 'lastname', 'email', 'mobilephone', field] } as const;
    const approval = { attempt, reviewed, href: '/sample', choice, form, current, callback,
        requestId, target, reference, reservedAtMs: 1100, expiresAtMs: 2000 };
    const person = { requestId, customerKey: 'person', contactId: 'customer' };
    const identityEvidence = { ...person, target, source: 'independent-server', coverage: 'complete',
        resolution: 'verified-existing', revision: 'i1', distinctIdentities: 1, unresolved: 0, conflicts: 0 };
    const customer = { ...person, currentIdentityRevision: 'i1', identityEvidence };
    const submissionKey = 'conversion-one';
    const reserved = planSelectedAgentForm(Object.entries(fields), selection, form, current, { outcome: 'new' });
    if (reserved.kind !== 'plan') throw new Error('Invalid reservation fixture');
    const retainedBinding = JSON.stringify(reserved.binding);
    const record = JSON.stringify({ requestId, attempt, reviewed, retainedBinding });
    const pin = { target, requestId, submissionKey, originalSelection, retainedBinding,
        customerBinding: JSON.stringify(identityEvidence) };
    const raw = { conversionId: submissionKey, submittedAt: 1600, pageUrl: '', values: [
        { name: 'firstname', value: 'Alex' }, { name: 'lastname', value: 'Example' },
        { name: 'email', value: 'alex@example.test' }, { name: 'mobilephone', value: '+1 (303) 555-0100' },
        { name: field, value: reference },
    ] };
    const audit = { requestId, target, submissionKey, receivedAt: '1970-01-01T00:00:01.600Z',
        originalNative: JSON.stringify(raw) };
    const pair = { requestId, conversionId: submissionKey };
    const admission = { source: 'independent-server', coverage: 'complete', status: 'accepted',
        target, byRequest: [pair], byConversion: [pair], originalSelection, optIn: false };
    const window = { target, requestId, field, fromMs: 1100, throughMs: 1900, maxPages: 1 };

    // A new worker sees serialized evidence and independent readers only.
    const saved = structuredClone({ pin, customer, audit, context: { draft, approval }, window, reservation });
    const readPage = vi.fn(async () => ({ target, after: null, body: { results: [raw] } }));

    const authority = { directory, capability: () => capability };
    const config = { target, objectType: '2-900000000000000001', uiDomain: 'app-na2.hubspot.com',
        schemaRevision: 'sample-schema', uniqueDealProperty: 'sample_deal_request' } as const;
    const origin = 'https://example.test';
    const gate = () => ({ config, origin, requestId, attempt, hostedGate: 'approved-dev-test' as const });
    const providerScope = { config, version: 'one', admission: [saved.context, authority, record] as
        [typeof saved.context, typeof authority, string] };
    type Row = { intake_row_key: string; attempt: string; payload: string };
    const rows = new Map<string, Row>();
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
        return { binding: config, version: 'one', consistency: 'strong', response: reply(url, 200, result.properties) };
    };
    const base = { authenticated: true, isolated: true, restricted: true, unique: true, uniqueAttempt: true,
        immutable: true, boundTarget: target, bound: config, uniqueDealProperty: config.uniqueDealProperty, get } as const;
    const proof = { attempt, reviewed, href: approval.href, choice, form, current, directory, business: Object.entries(fields) };
    const admit = vi.fn(async () => proof);
    const writer = { ...base, post };
    const submit = (body: unknown = callback, ms = 1000) =>
        createAdmissionProviderPost(providerScope, origin, gate, admit, writer, { bound: config, read, insert }, ms)(
            new Request(origin + '/api/v1/hubspot/agent-reservations', { method: 'POST', headers: {
                origin, 'content-type': 'application/json' }, body: JSON.stringify(body) }));
    const recover = () => readAdmissionProvider(providerScope, base, { bound: config, read }, 1000,
        saved.pin, saved.customer, saved.audit, saved.window, saved.reservation, {
            isolated: true, boundTarget: target, coverage: { target, fromMs: 1100, throughMs: 1900, coverage: 'complete' },
            readPage, readAdmission: async () => admission,
        });
    const server = { directory, reviewed, retainedAttempt: attempt, form, current, evidence: { outcome: 'new' } } as const;
    return { writer, base, proof, readPage, submit, recover, post, rows, raw, saved, callback, requestId, server, approval, choice, admit };
}

it('reserves one reviewed Colorado core request and independently reads its Boulder intent after browser exit', async () => {
    const f = fixture();
    expect((await f.submit()).status).toBe(201);
    expect((await f.submit()).status).toBe(409);
    f.callback.length = 0;
    expect(await f.recover()).toMatchObject({ dealRequestId: f.requestId, proof: {
        serverPlan: { referral: { route: 'selected-agent', title: 'Alex Example - Boulder, CO',
            agent: { id: 'agent-one' }, area: { id: 'city-one' } } },
    } });
    f.raw.values[0]!.value = 'Other';
    expect(await f.recover()).toBe('hold');
    expect(f.post).toHaveBeenCalledOnce();
});

it('holds incomplete custody after a lost reply and a changed transaction before recovery', async () => {
    const f = fixture();
    f.post.mockRejectedValueOnce(new Error('Unavailable'));
    expect((await f.submit()).status).toBe(409);
    expect((await f.submit()).status).toBe(409);
    expect(await f.recover()).toBe('hold');
    expect(f.post).toHaveBeenCalledOnce();
    const g = fixture();
    expect((await g.submit()).status).toBe(201);
    Object.assign(g.saved.context.approval.current.area, { city: 'Changed' });
    expect(await g.recover()).toBe('hold');
});

it.each(['email', 'phone'])('keeps full %s website evidence separate from the narrower native contract', async channel => {
    const f = fixture();
    const answers = { firstName: 'Alex', lastName: 'Example', state: 'CO', currentBase: 'West',
        destinationBase: 'Other City', howDidYouHear: 'Other', tellusMore: 'Community event',
        additionalComments: 'First\nSecond', submission_attempt_id: attempt,
        [channel]: channel === 'email' ? 'alex@example.test' : '3035550100' };
    const args = [f.approval.href, f.choice, Object.entries(answers), f.server] as const;
    const original = await prepareWebsiteAgentAnswers(...args);
    if (typeof original === 'string') throw new Error();
    expect(await compareWebsiteAdmission(original.retained, answers, ...args)).toBe(
        channel === 'email' ? 'pending-profile' : 'pending-identity');
    const comparisons: string[] = [];
    const action = await submitCustomerWebsiteLead('contact_agent', {
        ...answers, [channel === 'email' ? 'phone' : 'email']: ' ',
    }, '?form=agent&state=colorado', async (data, query) => {
        if (query !== '?state=colorado' || !data || typeof data !== 'object') throw new Error();
        comparisons.push(await compareWebsiteAdmission(original.retained, data, ...args));
        return { success: false, outcome: 'review_required' };
    });
    expect(comparisons).toEqual([original.kind]);
    expect(action).toStrictEqual({ success: false, outcome: 'review_required' });
    for (const field of ['currentBase', 'destinationBase', 'tellusMore', 'additionalComments']) {
        expect(await compareWebsiteAdmission(original.retained, { ...answers, [field]: 'Changed' }, ...args)).toBe('hold');
        expect(await compareWebsiteAdmission(original.retained, answers, args[0], args[1],
            Object.entries({ ...answers, [field]: 'Changed' }), f.server)).toBe('hold');
    }
    expect((await f.submit(args[2])).status).toBe(409);
    expect(f.rows.size).toBe(0);
});

it('bounds a stalled admission before any storage operation', async () => {
    const f = fixture();
    f.admit.mockImplementationOnce(() => new Promise(() => {}));
    expect((await f.submit(f.callback, 10)).status).toBe(503);
    expect(f.rows.size).toBe(0);
});

it('holds before dispatch when restriction is revoked during admission', async () => {
    const f = fixture();
    f.admit.mockImplementationOnce(async () => {
        Object.assign(f.writer, { restricted: false });
        return f.proof;
    });
    const response = await f.submit();
    expect(f.post).not.toHaveBeenCalled();
    expect(f.rows.size).toBe(0);
    expect(response.status).not.toBe(201);
});

it('withholds recovery when authentication is revoked during GET', async () => {
    const f = fixture();
    expect((await f.submit()).status).toBe(201);
    const get = f.base.get;
    Object.assign(f.base, { get: async (...args: Parameters<typeof get>) => {
        Object.assign(f.base, { authenticated: false });
        return get(...args);
    } });
    expect(await f.recover()).toBe('hold');
    expect(f.readPage).not.toHaveBeenCalled();
});

it.each(['authentication', 'GET identity'])('holds a late change to %s during native proof', async change => {
    const f = fixture();
    expect((await f.submit()).status).toBe(201);
    const original = f.readPage.getMockImplementation()!;
    f.readPage.mockImplementationOnce(async () => {
        Object.assign(f.base, change === 'authentication' ? { authenticated: false } : { get: vi.fn() });
        return original();
    });
    expect(await f.recover()).toBe('hold');
    expect(f.post).toHaveBeenCalledOnce();
});
