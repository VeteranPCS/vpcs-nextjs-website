import { expect, it, vi } from 'vitest';
import { readHubSpotDeal, type DealReadConfig, type DealReadGet } from '../hubspotDealReadback';

vi.mock('server-only', () => ({}));

const held = { status: 'held' };
const path = 'https://api.hubapi.com/crm/v3/objects/deals/req_01-A' +
    '?idProperty=toy_request&properties=toy_request%2Cdealname%2Chubspot_owner_id';

function fixture() {
    const target = { environment: 'dev-test' as const, account: 'toy-account', form: 'toy-form', revision: 'rev-1' };
    const expected = { requestId: 'req_01-A', title: 'Synthetic referral', owner: '5001', dealId: '9007199254740993' };
    const config = { target, expected, requestProperty: 'toy_request' };
    const fields = { toy_request: expected.requestId, dealname: expected.title, hubspot_owner_id: expected.owner,
        hs_object_id: expected.dealId, hs_lastmodifieddate: '2026-01-01T00:00:00Z' };
    const body = { id: expected.dealId, properties: fields, archived: false, createdAt: '2026-01-01T00:00:00Z' };
    const response = { url: path, status: 200, redirected: false,
        headers: new Headers({ 'content-type': 'application/json; charset=utf-8' }),
        json: vi.fn(async (): Promise<unknown> => body) };
    const reply = { target: { ...target }, response };
    const get = vi.fn<DealReadGet['get']>(async () => reply);
    const transport = { isolated: true as const, boundTarget: { ...target }, uniqueDealProperty: 'toy_request', get };
    const read = () => readHubSpotDeal(config, transport);
    return { read, target, config, expected, body, fields, response, reply, get, transport };
}

it('performs one exact uncached GET and returns only the detached partial Deal projection', async () => {
    const f = fixture();
    const result = await f.read();
    expect(f.get).toHaveBeenCalledTimes(1);
    expect(f.get).toHaveBeenCalledWith(f.target, path, { method: 'GET', redirect: 'error', cache: 'no-store' });
    const [target, , options] = f.get.mock.calls[0]!;
    expect(Object.isFrozen(target) && Object.isFrozen(options)).toBe(true);
    expect(result).toStrictEqual({ status: 'partial', target: f.target, deal: f.expected });
    f.target.account = 'changed';
    f.fields.dealname = 'changed';
    expect(result).toMatchObject({ target: { account: 'toy-account' }, deal: { title: 'Synthetic referral' } });
});

it('requires an independently scoped unique Deal property and exact isolated target before reading', async () => {
    const f = fixture();
    for (const requestProperty of ['toy_other', 'dealname', 'hs_object_id', 'hubspot_owner_id', 'bad&key', '']) {
        expect(await readHubSpotDeal({ ...f.config, requestProperty }, f.transport)).toEqual(held);
    }
    for (const requestId of ['.', '..', '../other', 'a?x', '', 'a/b', 'x#y', 'x%20']) {
        expect(await readHubSpotDeal({ ...f.config, expected: { ...f.expected, requestId } }, f.transport)).toEqual(held);
    }
    for (const change of [{ account: 'other' }, { revision: 'rev-2' }, { form: 'other' }, { environment: 'production' }]) {
        const config = { ...f.config, target: { ...f.target, ...change } } as DealReadConfig;
        expect(await readHubSpotDeal(config, f.transport)).toEqual(held);
    }
    Object.assign(f.transport, { isolated: false });
    expect(await f.read()).toEqual(held);
    expect(f.get).not.toHaveBeenCalled();
});

it.each([404, 403, 429, 500, 207, 302])('holds on HTTP %i without parsing, retry or search', async status => {
    const f = fixture();
    f.response.status = status;
    expect(await f.read()).toEqual(held);
    expect(f.get).toHaveBeenCalledTimes(1);
    expect(f.response.json).not.toHaveBeenCalled();
});

it('rejects redirects, changed routes, non-JSON and wrong-account receipts', async () => {
    for (const change of [{ redirected: true }, { url: path + '&extra=1' }, { headers: new Headers() }]) {
        const f = fixture();
        Object.assign(f.response, change);
        expect(await f.read()).toEqual(held);
    }
    const f = fixture();
    f.reply.target.account = 'other';
    expect(await f.read()).toEqual(held);
    expect(f.response.json).not.toHaveBeenCalled();
});

it('rejects missing, archived, contradictory, malformed or mismatched Deal evidence', async () => {
    const { fields, body } = fixture();
    for (const bad of [null, {}, { results: [body] }, { ...body, archived: true }, { ...body, id: 123 },
        { ...body, id: '01' }, { ...body, id: '456' }, { ...body, errors: [] },
        ...[{}, { toy_request: 'other' }, { toy_request: null }, { dealname: 'Synthetic referral ' },
            { hubspot_owner_id: '5002' }, { hubspot_owner_id: 5001 }, { hs_object_id: 'other' }]
            .map(change => ({ ...body, properties: Object.keys(change).length ? { ...fields, ...change } : {} }))]) {
        const f = fixture();
        f.response.json.mockResolvedValue(bad);
        expect(await f.read()).toEqual(held);
        expect(f.get).toHaveBeenCalledTimes(1);
    }
});

it('holds on mutation across either await, including independently bound receipt drift', async () => {
    for (const where of ['request', 'target', 'receipt', 'property', 'owner']) {
        const f = fixture();
        f.response.json.mockImplementation(async () => {
            if (where === 'receipt') f.reply.target.revision = 'rev-2';
            if (where === 'property') f.transport.uniqueDealProperty = 'changed';
            if (where === 'owner') f.expected.owner = 'changed';
            return f.body;
        });
        const result = f.read();
        if (where === 'request') f.expected.requestId = 'changed';
        if (where === 'target') f.transport.boundTarget.account = 'changed';
        expect(await result).toEqual(held);
    }
});

it('contains uncertain transport, decoding errors and executable data without leaking details', async () => {
    for (const kind of ['get', 'json', 'getter']) {
        const f = fixture();
        const getter = vi.fn(() => 'changed');
        if (kind === 'get') f.get.mockRejectedValue(new Error('synthetic private error'));
        if (kind === 'json') f.response.json.mockRejectedValue(new Error('synthetic private error'));
        if (kind === 'getter') Object.defineProperty(f.fields, 'toy_request', { get: getter });
        expect(await f.read()).toEqual(held);
        expect(f.get).toHaveBeenCalledTimes(1);
        expect(getter).not.toHaveBeenCalled();
    }
});

it('accepts the three requested properties alone and holds if any one is missing', async () => {
    const properties = { toy_request: 'req_01-A', dealname: 'Synthetic referral', hubspot_owner_id: '5001' };
    for (const omit of [null, ...Object.keys(properties)]) {
        const f = fixture();
        f.response.json.mockResolvedValue({
            id: f.expected.dealId, archived: false,
            properties: Object.fromEntries(Object.entries(properties).filter(([key]) => key !== omit)),
        });
        expect(await f.read()).toStrictEqual(omit === null
            ? { status: 'partial', target: f.target, deal: f.expected } : held);
    }
});
