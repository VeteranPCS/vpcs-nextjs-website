import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createPartnerLedger, partnerCaseDigest } from '../partnerLedger';
import { createPartnerStorage, type PartnerStorage } from '../partnerStorage';

vi.mock('server-only', () => ({}));
beforeEach(() => {
  vi.stubEnv('VERCEL_BLOB_RETRIES', '0');
  vi.stubEnv('VERCEL_BLOB_API_URL', undefined);
  vi.stubEnv('NEXT_PUBLIC_VERCEL_BLOB_API_URL', undefined);
});
afterEach(() => vi.unstubAllEnvs());

const binding = {
  issuer: 'fictional', subject: 'fictional-agent-user', session: 'first',
  target: { environment: 'dev-test', account: 'example', form: 'synthetic', revision: 'one' },
  agentId: 'agent', assignmentRevision: 'one', requestId: 'fictional-request', dealId: '101',
} as const;
const selectedDigest = partnerCaseDigest(binding);
const path = 'partner/' + selectedDigest + '.json';
const url = 'https://MockStore.private.blob.vercel-storage.com/' + path;
const token = 'offline-test-value';
const first = '"revision-1"';
const second = '"revision-2"';
const held = 'Partner storage unavailable';

function fixture() {
  const controller = new AbortController();
  const access = { access: 'private', abortSignal: controller.signal } as const;
  const read = { ...access, useCache: false,
    headers: { 'Accept-Encoding': 'identity', 'Cache-Control': 'no-store' } } as const;
  const write = { ...access, contentType: 'application/json', addRandomSuffix: false, multipart: false } as const;
  const create = { ...write, allowOverwrite: false } as const;
  const update = { ...write, allowOverwrite: true, ifMatch: first } as const;
  let body = '', etag = '';
  const trace: string[] = [];
  const get = vi.fn<PartnerStorage['get']>(async pathname => {
    trace.push('get');
    return !body ? null : { statusCode: 200, blob: { pathname, etag, url },
      stream: new Response(body).body, headers: new Headers({ etag }) };
  });
  const put = vi.fn<PartnerStorage['put']>(async (pathname, value, options) => {
    trace.push('put');
    if (options.allowOverwrite ? etag !== options.ifMatch : !!etag) throw Error('conflict');
    etag = etag ? second : first;
    body = value;
    return { pathname, etag, url };
  });
  const current = vi.fn(() => true);
  const source = { get, put, token, current, selectedDigest };
  return { source, get, put, current, controller, read, create, update, trace,
    blob: createPartnerStorage(source), value: () => JSON.parse(body) };
}

it('uses exactly one private path through the real ledger, including uncached identity reads after each conditional write', async () => {
  const f = fixture();
  expect(await f.blob.get(path, f.read)).toBeNull();
  const approved = { scope: 'single-synthetic-agent-action', approved: true, binding,
    command: { action: 'view', version: 1 } } as const;
  const ledger = createPartnerLedger({ blob: f.blob, approved, selectedDigest, caseDigests: [selectedDigest],
    async perform() { f.trace.push('perform'); return 'committed'; },
    async readback() { f.trace.push('readback'); return 'committed'; } });
  const change = { approval: approved, before: { version: 1, viewedAt: null, unviewedSuppressed: false,
    firstProgressDue: null, progress: null }, after: { version: 2, viewedAt: '2027-01-04T20:30:00.000Z',
    unviewedSuppressed: true, firstProgressDue: '2027-01-05T15:00:00.000Z', progress: null } };
  expect(await ledger.commitOnce(change, f.current, f.controller.signal)).toBe('committed');
  expect(await ledger.commitOnce(change, f.current, f.controller.signal)).toBe('hold');
  expect(f.trace).toEqual(['get', 'put', 'get', 'perform', 'readback', 'put', 'get']);
  for (const args of f.get.mock.calls) expect(args).toStrictEqual([path, { ...f.read, token }]);
  expect(f.put.mock.calls.map(([key, , options]) => [key, options])).toStrictEqual([
    [path, { ...f.create, token }], [path, { ...f.update, token }],
  ]);
  expect(f.value().step).toBe('verified-view');
  expect(JSON.stringify(f.blob)).toBe('{}');
});

it('rejects extraneous options, caller-selected paths and unguarded writes before the SDK', async () => {
  const f = fixture();
  for (const pathname of [url, path + '?download=1', 'partner/' + 'a'.repeat(64) + '.json', '/' + path]) {
    await expect(f.blob.get(pathname, f.read)).rejects.toThrow(held);
    await expect(f.blob.put(pathname, '{}', f.create)).rejects.toThrow(held);
  }
  for (const extra of [{ access: 'public' }, { token: 'other' }, { storeId: 'other' }, { useCache: true },
    { headers: { ...f.read.headers, authorization: 'other' } }]) {
    await expect(f.blob.get(path, Object.assign({}, f.read, extra))).rejects.toThrow(held);
  }
  for (const extra of [{ token: 'other' }, { oidcToken: 'other' }, { allowOverwrite: true },
    { allowOverwrite: true, ifMatch: 'W/' + first }, { ifMatch: first }, { multipart: true }, { addRandomSuffix: true }]) {
    await expect(f.blob.put(path, '{}', Object.assign({}, f.create, extra))).rejects.toThrow(held);
  }
  expect(f.get).not.toHaveBeenCalled();
  expect(f.put).not.toHaveBeenCalled();
  expect(() => createPartnerStorage({ ...f.source, token: '' })).toThrow(held);
  expect(() => createPartnerStorage({ ...f.source, selectedDigest: '../other' })).toThrow(held);
});

it.each(['retry default','retries','origin','public override','cancelled','withdrawn','changed binding'])(
  'does no work on %s', async fault => {
    const f = fixture();
    if (fault === 'retry default') vi.stubEnv('VERCEL_BLOB_RETRIES', undefined);
    if (fault === 'retries') vi.stubEnv('VERCEL_BLOB_RETRIES', '1');
    if (fault === 'origin') vi.stubEnv('VERCEL_BLOB_API_URL', 'https://other.example.test');
    if (fault === 'public override') vi.stubEnv('NEXT_PUBLIC_VERCEL_BLOB_API_URL', 'https://other.example.test');
    if (fault === 'cancelled') f.controller.abort();
    if (fault === 'withdrawn') f.current.mockReturnValue(false);
    if (fault === 'changed binding') f.source.selectedDigest = '0'.repeat(64);
    await expect(f.blob.get(path, f.read)).rejects.toThrow(held);
    await expect(f.blob.put(path, '{}', f.create)).rejects.toThrow(held);
    expect(f.trace).toEqual([]);
  });

it.each(['404 error', 'missing', '304', 'partial', 'weak', 'different', 'encoding', 'public', 'range', 'path', 'withdrawn'])(
  'does not report absence or reissue a read on %s', async fault => {
    const f = fixture();
    f.get.mockImplementationOnce(async () => {
      if (fault === '404 error') throw Error('404 private details');
      if (fault === 'missing') return undefined as never;
      if (fault === 'withdrawn') { f.current.mockReturnValue(false); return null; }
      const etag = fault === 'weak' ? 'W/' + first : first;
      const headers = new Headers({ etag: fault === 'different' ? second : etag });
      if (fault === 'encoding') headers.set('content-encoding', 'br');
      if (fault === 'range') headers.set('content-range', 'bytes 0-1/4');
      return { statusCode: fault === '304' ? 304 : fault === 'partial' ? 206 : 200, headers,
        blob: { pathname: fault === 'path' ? 'other' : path, etag,
          url: fault === 'public' ? url.replace('.private.', '.public.') : url },
        stream: new Response('{}').body };
    });
    await expect(f.blob.get(path, f.read)).rejects.toThrow(held);
    expect(f.get).toHaveBeenCalledOnce();
    expect(f.put).not.toHaveBeenCalled();
  });

it.each(['conflict', 'lost', 'prior', 'weak', 'wrong path', 'withdrawn'])(
  'does not repeat an uncertain conditional write on %s', async fault => {
    const f = fixture();
    f.put.mockImplementationOnce(async () => {
      if (fault === 'conflict' || fault === 'lost') throw Error('private details');
      if (fault === 'withdrawn') f.controller.abort();
      return { pathname: fault === 'wrong path' ? 'other' : path,
        etag: fault === 'weak' ? 'W/' + second : fault === 'prior' ? first : second, url };
    });
    await expect(f.blob.put(path, '{}', f.update)).rejects.toThrow(held);
    expect(f.put).toHaveBeenCalledOnce();
    expect(f.get).not.toHaveBeenCalled();
  });
