import { expect, it, vi } from 'vitest';
import { readIsolatedContactConversion, type IsolatedContactConversionPort } from '../isolatedContactConversion';

vi.mock('server-only', () => ({}));

const url = 'https://api.hubapi.com/contacts/v1/contact/vid/201/profile' +
    '?property=hs_object_id&propertyMode=value_only&formSubmissionMode=all&showListMemberships=false';

function setup() {
    const requestId = 'request-one';
    const target = { environment: 'dev-test', account: '101',
        form: '00000000-0000-4000-8000-000000000001', revision: 'copy-v1' } as const;
    const original = { requestId, verified: true, state: 'CO', identity: target,
        assignmentRevision: 'a1', directoryVersion: 'd1',
        binding: { contact: '202', areaId: '301' }, transaction: { areaId: '302', city: 'Boulder' },
        regionalOwner: { environment: 'dev-test', account: '101', requestId, purpose: 'colorado-stand-in',
            state: 'CO', region: 'BETH', ownerId: '401' } };
    const person = { requestId, customerKey: 'synthetic', contactId: '201' };
    const identityEvidence = { ...person, target, source: 'independent-server', coverage: 'complete',
        resolution: 'verified-new-native', revision: 'i1', distinctIdentities: 1, unresolved: 0, conflicts: 0 };
    const customer = { ...person, currentIdentityRevision: 'i1', identityEvidence };
    const scope = { deployment: 'hubspot-dev-test', protection: 'protected', audience: 'contact-profile:GET',
        purpose: 'exclusive-new-synthetic', requestId, target, originalSelection: JSON.stringify(original),
        customerBinding: JSON.stringify(identityEvidence), fromMs: 1000, throughMs: 2000,
        heldOriginal: { form: '00000000-0000-4000-8000-000000000002', revision: 'held-v1' } } as const;
    const verified = structuredClone(scope);
    const event = { 'conversion-id': 'conversion-one', timestamp: 1600, 'form-id': target.form as string,
        'portal-id': 101, title: 'Discard' };
    const identity = { vid: 201, identities: [{ type: 'EMAIL', 'is-primary': true, value: 'example@example.test' }] };
    const body = { vid: 201, 'canonical-vid': 201, 'merged-vids': [] as number[], 'portal-id': 101, 'is-contact': true,
        properties: { hs_object_id: { value: '201' }, unrelated: { value: 'discard' } },
        'identity-profiles': [identity], 'form-submissions': [event] };
    const json = vi.fn(async () => body);
    const response = { url, status: 200, redirected: false, headers: new Headers({ 'content-type': 'application/json' }), json };
    const authenticatedGet = vi.fn<IsolatedContactConversionPort['authenticatedGet']>(async () => response);
    const verifiedScope = vi.fn<IsolatedContactConversionPort['verifiedScope']>(() => verified);
    const read = (timeout = 1000) => readIsolatedContactConversion(scope, customer, { authenticatedGet, verifiedScope }, timeout);
    return { read, customer, original, scope, verified, verifiedScope, body, event, identity, response, json, authenticatedGet };
}

it('performs one minimal direct profile read and releases only the exact conversion and milliseconds', async () => {
    const f = setup();
    expect(f.authenticatedGet).not.toHaveBeenCalled();
    const result = await f.read();
    expect(result).toStrictEqual({ conversionId: 'conversion-one', submittedAt: 1600 });
    expect(Object.isFrozen(result)).toBe(true);
    expect(f.authenticatedGet).toHaveBeenCalledExactlyOnceWith(url, {
        method: 'GET', redirect: 'error', cache: 'no-store', signal: expect.any(AbortSignal),
    });
    expect(f.json).toHaveBeenCalledOnce();
});

it.each(['missing', 'account', 'revision', 'request', 'selection', 'window', 'deployment', 'audience',
    'original', 'existing', 'ambiguous', 'self', 'stale', 'invalid vid'])('blocks %s before GET', async fault => {
    const f = setup();
    if (fault === 'missing') f.verifiedScope.mockReturnValue(null);
    if (fault === 'account') Object.assign(f.verified.target, { account: '102' });
    if (fault === 'revision') Object.assign(f.verified.target, { revision: 'other' });
    if (fault === 'request') Object.assign(f.verified, { requestId: 'other' });
    if (fault === 'selection') Object.assign(f.verified, { originalSelection: '{}' });
    if (fault === 'window') Object.assign(f.verified, { throughMs: 1800 });
    if (fault === 'stale') f.customer.currentIdentityRevision = 'i2';
    if (fault === 'invalid vid') f.customer.contactId = '201/other';
    if (fault === 'existing') f.customer.identityEvidence.resolution = 'verified-existing';
    if (fault === 'ambiguous') f.customer.identityEvidence.distinctIdentities = 2;
    if (fault === 'self') f.original.binding.contact = '201';
    for (const pin of [f.scope, f.verified]) {
        if (fault === 'deployment') Object.assign(pin, { deployment: 'preview' });
        if (fault === 'audience') Object.assign(pin, { audience: 'forms-submissions:GET' });
        if (fault === 'original') Object.assign(pin.heldOriginal, { form: pin.target.form });
        if (fault === 'existing' || fault === 'ambiguous')
            Object.assign(pin, { customerBinding: JSON.stringify(f.customer.identityEvidence) });
        if (fault === 'self') Object.assign(pin, { originalSelection: JSON.stringify(f.original) });
    }
    expect(await f.read()).toBe('hold');
    expect(f.authenticatedGet).not.toHaveBeenCalled();
});

it.each(['vid', 'canonical', 'merged', 'object', 'profile', 'alias', 'alternate', 'portal', 'event portal',
    'form', 'duplicate', 'other history', 'empty', 'early', 'late', 'fraction', 'conversion', 'missing metadata',
    'redirect', 'status', 'url', 'drift', 'lost', 'decode'])('holds %s without retry', async fault => {
    const f = setup();
    const { body, event, identity, response } = f;
    if (fault === 'vid') body.vid = 202;
    if (fault === 'canonical') body['canonical-vid'] = 202;
    if (fault === 'merged') body['merged-vids'].push(202);
    if (fault === 'object') body.properties.hs_object_id.value = '0201';
    if (fault === 'profile') identity.vid++;
    if (fault === 'alias') identity.identities.push({ type: 'EMAIL', value: 'other@example.test', 'is-primary': false });
    if (fault === 'alternate') body['identity-profiles'].push({ ...identity, vid: 202 });
    if (fault === 'portal') body['portal-id']++;
    if (fault === 'event portal') event['portal-id']++;
    if (fault === 'form') event['form-id'] = f.scope.heldOriginal.form;
    if (fault === 'duplicate') body['form-submissions'].push(event);
    if (fault === 'other history') body['form-submissions'].push({ ...event, timestamp: 900 });
    if (fault === 'empty') body['form-submissions'] = [];
    if (fault === 'early') event.timestamp = 999;
    if (fault === 'late') event.timestamp = 2001;
    if (fault === 'fraction') event.timestamp += 0.1;
    if (fault === 'conversion') event['conversion-id'] = f.scope.requestId;
    if (fault === 'missing metadata') Reflect.deleteProperty(body, 'merged-vids');
    if (fault === 'redirect') response.redirected = true;
    if (fault === 'status') response.status = 206;
    if (fault === 'url') response.url += '&extra=true';
    if (fault === 'drift') f.json.mockImplementationOnce(async () => {
        Object.assign(f.verified, { throughMs: 1800 });
        return body;
    });
    if (fault === 'lost') f.authenticatedGet.mockRejectedValueOnce(new Error('discard detail'));
    if (fault === 'decode') f.json.mockRejectedValueOnce(new Error('discard detail'));
    expect(await f.read()).toBe('hold');
    expect(f.authenticatedGet).toHaveBeenCalledOnce();
});

it('aborts a stalled body without a retry', async () => {
    const f = setup();
    f.json.mockImplementationOnce(() => new Promise(() => {}));
    expect(await f.read(20)).toBe('hold');
    expect(f.authenticatedGet.mock.calls[0]![1].signal.aborted).toBe(true);
    expect(f.authenticatedGet).toHaveBeenCalledOnce();
});

it.each(['partial', 'paging.next', 'Content-Range'])('holds an incomplete HTTP 200 with %s', async indicator => {
    const f = setup();
    if (indicator === 'partial') Object.assign(f.body, { partial: true });
    if (indicator === 'paging.next') Object.assign(f.body, { paging: { next: { after: 'more' } } });
    if (indicator === 'Content-Range') f.response.headers.set('Content-Range', 'items 0-0/2');
    expect(await f.read()).toBe('hold');
    expect(f.authenticatedGet).toHaveBeenCalledOnce();
    if (indicator === 'Content-Range') expect(f.json).not.toHaveBeenCalled();
});
