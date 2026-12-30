import { expect, it, vi } from 'vitest';
import { createHubSpotSubmissionSource } from '../hubspotSubmissionPage';
import { createIsolatedFormRead, type IsolatedFormReadPort } from '../isolatedFormRead';

vi.mock('server-only', () => ({}));

const first = 'https://api.hubapi.com/form-integrations/v1/submissions/forms/00000000-0000-4000-8000-000000000001?limit=1';
const next = first + '&after=next%2B%3D';
const options = { method: 'GET', redirect: 'error', cache: 'no-store' } as const;

function setup(timeoutMs = 1000) {
    const approved = {
        deployment: 'hubspot-dev-test', protection: 'protected', audience: 'forms-submissions:GET',
        purpose: 'synthetic-only', fromMs: 1000, throughMs: 2000, limit: 1, maxPages: 2,
        target: { environment: 'dev-test', account: 'sample', form: '00000000-0000-4000-8000-000000000001', revision: 'copy' },
        heldOriginal: { form: '00000000-0000-4000-8000-000000000002', revision: 'held' },
    } as const;
    const verified = structuredClone(approved);
    const target = structuredClone(approved.target);
    const row = { conversionId: 'example', submittedAt: 1000, pageUrl: '', values: [{ name: 'firstname', value: 'Example' }] };
    const body = { results: [row], paging: { next: { after: 'next+=', link: 'https://example.invalid/ignored' } } };
    const last = { results: [{ ...row, conversionId: 'second', submittedAt: 2000 }] };
    const json = vi.fn(async () => body);
    const response = { status: 200, url: first, redirected: false, headers: new Headers({ 'content-type': 'application/json' }), json };
    const result = { target: structuredClone(target), response };
    const authenticatedGet = vi.fn<IsolatedFormReadPort['authenticatedGet']>(async url => url === first ? result :
        { target, response: { ...response, url, json: async () => last } });
    const port = { authenticatedGet, verifiedScope: () => verified };
    const build = () => createIsolatedFormRead(approved, port, timeoutMs);
    const transport = build();
    const admission = vi.fn(async () => { throw new Error('independent admission required'); });
    const source = createHubSpotSubmissionSource(target, transport, admission, approved.limit);
    return { source, admission, approved, verified, transport, build, target, authenticatedGet, json, result, body, last };
}

it('reads only the exact synthetic window through the actual source and leaves admission separate', async () => {
    const f = setup();
    expect(f.authenticatedGet).not.toHaveBeenCalled();
    expect(await f.source.readPage(null)).toStrictEqual({ target: f.target, after: null, body: f.body });
    expect(await f.source.readPage('next+=')).toStrictEqual({ target: f.target, after: 'next+=', body: f.last });
    expect(f.authenticatedGet.mock.calls).toEqual([first, next].map(url =>
        [url, { ...options, signal: expect.any(AbortSignal) }]));
    expect(f.admission).not.toHaveBeenCalled();
    await expect(f.source.readPage(null)).rejects.toThrow();
    expect(f.authenticatedGet).toHaveBeenCalledTimes(2);
});

it.each(['deployment', 'protection', 'audience', 'purpose', 'held form', 'held revision', 'window', 'environment'])(
    'rejects even matching invalid %s configuration before transport', fault => {
        const f = setup();
        for (const scope of [f.approved, f.verified]) {
            if (fault === 'deployment') Object.assign(scope, { deployment: 'preview' });
            if (fault === 'protection') Object.assign(scope, { protection: 'public' });
            if (fault === 'audience') Object.assign(scope, { audience: 'forms:write' });
            if (fault === 'purpose') Object.assign(scope, { purpose: 'general' });
            if (fault === 'held form') Object.assign(scope.target, { form: scope.heldOriginal.form });
            if (fault === 'held revision') Object.assign(scope.target, { revision: scope.heldOriginal.revision });
            if (fault === 'window') Object.assign(scope, { throughMs: 999 });
            if (fault === 'environment') Object.assign(scope.target, { environment: 'production' });
        }
        expect(f.build).toThrow('Invalid isolated form scope');
        expect(f.authenticatedGet).not.toHaveBeenCalled();
    });

it.each(['host', 'cursor', 'extra query', 'method', 'redirect', 'cache', 'account', 'revision', 'window'])(
    'blocks %s before GET', async fault => {
        const f = setup();
        let url = first;
        const init = { ...options };
        if (fault === 'host') url = first.replace('api.hubapi.com', 'example.invalid');
        if (fault === 'cursor') url = next;
        if (fault === 'extra query') url += '&limit=1';
        if (fault === 'method') Object.assign(init, { method: 'POST' });
        if (fault === 'redirect') Object.assign(init, { redirect: 'follow' });
        if (fault === 'cache') Object.assign(init, { cache: 'default' });
        if (fault === 'account') Object.assign(f.verified.target, { account: 'other' });
        if (fault === 'revision') Object.assign(f.target, { revision: 'other' });
        if (fault === 'window') Object.assign(f.verified, { fromMs: 900 });
        await expect(f.transport.get(f.target, url, init)).rejects.toThrow('Isolated form read unavailable');
        expect(f.authenticatedGet).not.toHaveBeenCalled();
    });

it.each(['redirect', 'url', 'account', 'partial', 'expired', 'drift', 'error'])(
    'withholds %s pages without retry or provider diagnostics', async fault => {
        const f = setup();
        if (fault === 'redirect') f.result.response.redirected = true;
        if (fault === 'url') f.result.response.url = next;
        if (fault === 'account') Object.assign(f.result.target, { account: 'other' });
        if (fault === 'partial') f.result.response.status = 206;
        if (fault === 'expired') f.body.results[0]!.submittedAt = 999;
        if (fault === 'drift') f.json.mockImplementationOnce(async () => {
            Object.assign(f.verified, { protection: 'public' });
            return f.body;
        });
        if (fault === 'error') f.authenticatedGet.mockRejectedValueOnce(new Error('synthetic diagnostic'));
        await expect(f.source.readPage(null)).rejects.toThrow(/^Original submission page unavailable$/);
        await expect(f.source.readPage(null)).rejects.toThrow();
        expect(f.authenticatedGet).toHaveBeenCalledOnce();
    });

it.each(['headers', 'body'])('aborts when %s never arrive even if the port ignores cancellation', async step => {
    const f = setup(20);
    if (step === 'headers') f.authenticatedGet.mockImplementationOnce(() => new Promise(() => {}));
    else f.json.mockImplementationOnce(() => new Promise(() => {}));
    await expect(f.source.readPage(null)).rejects.toThrow(/^Original submission page unavailable$/);
    expect(f.authenticatedGet.mock.calls[0]![1].signal.aborted).toBe(true);
    expect(f.authenticatedGet).toHaveBeenCalledOnce();
});
