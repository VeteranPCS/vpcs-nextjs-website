import { expect, it, vi } from 'vitest';
import { createHubSpotSubmissionSource, type SubmissionPageGet } from '../hubspotSubmissionPage';
import { createHubSpotSubmissionReader } from '../hubspotSubmissionReader';

vi.mock('server-only', () => ({}));

const form = '00000000-0000-4000-8000-000000000001';
const firstUrl = 'https://api.hubapi.com/form-integrations/v1/submissions/forms/' + form + '?limit=1';
const secondUrl = firstUrl + '&after=next%2B%3D';
const options = { method: 'GET', redirect: 'error', cache: 'no-store' };

function setup() {
    const target = { environment: 'dev-test', account: 'isolated', form, revision: 'v1' } as const;
    const requestId = 'exercise';
    const conversionId = 'matched';
    const key = { requestId, conversionId };
    const originalSelection = JSON.stringify({
        verified: true, identity: target, requestId, state: 'CO', directoryVersion: 'd1',
        regionalOwner: { environment: 'dev-test', account: 'isolated', requestId, purpose: 'colorado-stand-in',
            region: 'BETH', state: 'CO', ownerId: '41001' },
        assignmentRevision: 'a1', binding: { contact: 'selected', areaId: 'coverage' },
        transaction: { areaId: 'city', city: 'Boulder' },
    });
    const admission = { source: 'independent-server', status: 'accepted', target: { ...target },
        coverage: 'complete', byRequest: [key], byConversion: [key], originalSelection, optIn: false };
    const readAdmission = vi.fn(async () => admission);
    const row = { conversionId, submittedAt: 1500, pageUrl: 'https://example.invalid/not-an-endpoint',
        values: [{ name: 'firstname', value: 'Sam' }, { name: 'firstname', value: 'Sam' }] };
    const first = { results: [{ ...row, conversionId: 'other' }],
        paging: { next: { after: 'next+=', link: 'https://example.invalid/never-follow' } } };
    const last = { results: [row] };
    function response(url: string, body: unknown) {
        return { target: { ...target }, response: { url, status: 200, redirected: false,
            headers: new Headers({ 'content-type': 'application/json; charset=UTF-8' }),
            json: vi.fn(async () => JSON.parse(JSON.stringify(body))) } };
    }
    const a = response(firstUrl, first);
    const b = response(secondUrl, last);
    const get = vi.fn<SubmissionPageGet['get']>(async (_, url) => url === firstUrl ? a : b);
    const transport = { boundTarget: { ...target }, isolated: true as const, get };
    const source = createHubSpotSubmissionSource(target, transport, readAdmission, 1);
    const scope = { target, requestId, fromMs: 1000, throughMs: 2000, maxPages: 2 };
    const reader = createHubSpotSubmissionReader(scope, source);
    const lookup = { target, requestId, submissionKey: conversionId };
    const read = () => reader.readOriginal(lookup, 'agent-review');
    return { target, transport, source, get, first, last, a, b, readAdmission, admission, read, key, lookup };
}

it('reads both bound GET pages and preserves repeated fields for the existing planner', async () => {
    const f = setup();
    expect(await f.read()).toStrictEqual({
        source: 'native-submission', coverage: 'complete',
        matches: [{ ...f.lookup, status: 'accepted', submittedAt: 1500,
            originalSelection: f.admission.originalSelection, optIn: false,
            entries: [['firstname', 'Sam'], ['firstname', 'Sam']] }],
    });
    expect(f.readAdmission).toHaveBeenCalledWith(f.key);
    expect(f.get.mock.calls).toEqual([[f.target, firstUrl, options], [f.target, secondUrl, options]]);
});

it('requires independent reverse admission before the first GET', async () => {
    const f = setup();
    f.admission.byConversion = [];
    await expect(f.read()).rejects.toThrow('Original submission unavailable');
    expect(f.get).not.toHaveBeenCalled();
});

it('rejects invalid scope, limit and cursors without issuing a GET', async () => {
    const f = setup();
    for (const limit of [0, 51, 1.5]) {
        expect(() => createHubSpotSubmissionSource(f.target, f.transport, f.readAdmission, limit)).toThrow();
    }
    for (const change of [{ form: '../other' }, { account: 'another' }, { revision: 'v2' }]) {
        expect(() => createHubSpotSubmissionSource({ ...f.target, ...change }, f.transport, f.readAdmission)).toThrow();
    }
    for (const after of ['', 'next&limit=5', 'https://example.invalid', 'x'.repeat(513)]) {
        await expect(f.source.readPage(after)).rejects.toThrow('Original submission page unavailable');
    }
    expect(f.get).not.toHaveBeenCalled();
});

it.each(['host', 'cursor', 'redirect', 'partial', 'mime', 'account', 'form', 'revision', 'production'])(
    'rejects a mismatched %s before consuming any JSON', async fault => {
        const f = setup();
        const { response, target } = f.a;
        switch (fault) {
            case 'host': response.url = firstUrl.replace('api.hubapi.com', 'example.invalid'); break;
            case 'cursor': response.url = secondUrl; break;
            case 'redirect': response.redirected = true; break;
            case 'partial': response.status = 206; break;
            case 'mime': response.headers.set('content-type', 'text/html'); break;
            case 'account': Object.assign(target, { account: 'another' }); break;
            case 'form': Object.assign(target, { form: '00000000-0000-4000-8000-000000000002' }); break;
            case 'revision': Object.assign(target, { revision: 'v2' }); break;
            case 'production': Object.assign(target, { environment: 'production' }); break;
        }
        await expect(f.read()).rejects.toThrow('Original submission unavailable');
        expect(response.json).not.toHaveBeenCalled();
        expect(f.get).toHaveBeenCalledOnce();
    });

it.each(['transport', 'bad json', 'binding drift', 'paging link', 'over limit', 'duplicate late'])(
    'stops on %s without following links, retrying or exposing raw data', async fault => {
        const f = setup();
        switch (fault) {
            case 'transport': f.get.mockRejectedValueOnce(new Error('private response')); break;
            case 'bad json': f.a.response.json.mockRejectedValueOnce(new Error('private body')); break;
            case 'binding drift': f.a.response.json.mockImplementationOnce(async () => {
                Object.assign(f.transport.boundTarget, { revision: 'other' });
                return f.first;
            }); break;
            case 'paging link': f.first.paging.next.after = f.first.paging.next.link; break;
            case 'over limit': f.first.results.push({ ...f.first.results[0]!, conversionId: 'third' }); break;
            case 'duplicate late': f.first.results[0]!.conversionId = f.last.results[0]!.conversionId; break;
        }
        await expect(f.read()).rejects.toThrow(/^Original submission unavailable$/);
        expect(f.get).toHaveBeenCalledTimes(fault === 'duplicate late' ? 2 : 1);
    });
