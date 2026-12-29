import { expect, it, vi } from 'vitest';
import { createHubSpotFileMetadata, type FileMetadataTransport } from '../hubspotFileMetadata';
import { readHubSpotPortrait, type HubSpotPortraitReader } from '../hubspotPortraitReader';

vi.mock('server-only', () => ({}));

function fixture() {
  const directory: HubSpotPortraitReader['directory'] = {
    environment: 'dev-test', portalId: 'test-portal', targetVersion: 'test-version',
  };
  const id = '90071992547409931';
  const revision = '2025-01-01T12:00:00.123Z';
  const pin = { directory, id, revision };
  const request = { method: 'GET', path: '/files/v3/files/' + id, redirect: 'error' } as const;
  const bytes = Buffer.from('UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==', 'base64');
  const portrait = { reference: id, url: '/images/agents/fictional.webp',
    sha256: '86be52bdb7547413cafb3ed175a806a798c65de98b40849e0b974c47d187de65' };
  const body = { id, updatedAt: revision, size: bytes.length, archived: false, access: 'PRIVATE',
    url: 'ignored', defaultHostingUrl: 'ignored', signedUrl: 'ignored', verified: true };
  const receipt = { provider: 'hubspot' as const, directory: { ...directory }, verified: true, status: 200,
    redirected: false, expiresAtMs: Date.now() + 60000 };
  const response = { ...receipt, request: { ...request }, body };
  const transport = vi.fn<FileMetadataTransport>().mockResolvedValue(response);
  const metadata = createHubSpotFileMetadata(pin, transport);
  const content = vi.fn<HubSpotPortraitReader['content']>().mockResolvedValue({
    ...receipt, id, revision, bytes, contentType: 'image/webp',
  });
  const read = () => readHubSpotPortrait(directory, portrait, revision, { directory, content, metadata });
  return { pin, request, receipt, body, response, transport, metadata, content, read };
}

it('maps only approved metadata and never reads hosting or signed fields', async () => {
  const f = fixture();
  const access = vi.fn(() => { throw new Error('private'); });
  for (const key of ['url', 'defaultHostingUrl', 'signedUrl']) Object.defineProperty(f.body, key, { get: access });
  const result = await f.metadata(f.request);
  expect(result).toStrictEqual({ ...f.receipt, id: f.pin.id, revision: f.pin.revision,
    size: f.body.size, archived: false, access: 'PRIVATE' });
  expect(f.transport).toHaveBeenCalledExactlyOnceWith(f.request);
  expect(access).not.toHaveBeenCalled();
  expect(f.content).not.toHaveBeenCalled();
});

it('rechecks the same pinned file through the portrait reader', async () => {
  const f = fixture();
  const result = await f.read();
  expect(result.reference).toBe(f.pin.id);
  expect(f.transport).toHaveBeenCalledTimes(2);
  expect(f.content).toHaveBeenCalledExactlyOnceWith({ ...f.pin, redirect: 'error' });
});

it.each([
  { id: 900 }, { id: '90071992547409932' }, { size: '34' }, { size: 0 }, { size: 1.5 },
  { size: 10485761 }, { archived: true }, { archived: undefined }, { access: 'PUBLIC' },
  { updatedAt: undefined }, { updatedAt: '2025-01-01T12:00:00.124Z' },
])('rejects invalid file fields %j before content', async patch => {
  const f = fixture();
  Object.assign(f.body, patch);
  await expect(f.read()).rejects.toThrow('HubSpot portrait unavailable');
  expect(f.content).not.toHaveBeenCalled();
});

it.each([
  { verified: false }, { provider: 'other' }, { directory: {} }, { status: 403 }, { redirected: true },
  { expiresAtMs: 0 }, { request: {} },
])('never derives transport evidence from the body %j', async patch => {
  const f = fixture();
  Object.assign(f.body, f.receipt, { request: f.request });
  Object.assign(f.response, patch);
  await expect(f.read()).rejects.toThrow();
  expect(f.content).not.toHaveBeenCalled();
});

it('rejects a changed file after content retrieval', async () => {
  const f = fixture();
  f.transport.mockResolvedValueOnce(f.response).mockResolvedValueOnce({
    ...f.response, body: { ...f.body, updatedAt: '2025-01-01T12:00:01.123Z' },
  });
  await expect(f.read()).rejects.toThrow();
  expect(f.content).toHaveBeenCalledTimes(1);
});

it('pins config before use and blocks other environments, malformed revisions and arbitrary paths', async () => {
  const f = fixture();
  f.pin.directory.portalId = 'different';
  await expect(f.metadata(f.request)).resolves.toMatchObject({ directory: f.receipt.directory });
  f.transport.mockClear();
  await expect(f.metadata({ ...f.request, path: f.request.path + '?extra' })).rejects.toThrow();
  expect(() => createHubSpotFileMetadata({ ...f.pin, id: '1/other' }, f.transport)).toThrow();
  expect(() => createHubSpotFileMetadata({ ...f.pin, revision: '2025-02-30T00:00:00Z' }, f.transport)).toThrow();
  Object.assign(f.pin.directory, { environment: 'other' });
  expect(() => createHubSpotFileMetadata(f.pin, f.transport)).toThrow();
  expect(f.transport).not.toHaveBeenCalled();
});

it('rejects accessor-backed metadata without reading it and sanitizes transport failures', async () => {
  const f = fixture();
  const get = vi.fn(() => f.pin.id);
  Object.defineProperty(f.body, 'id', { get });
  await expect(f.metadata(f.request)).rejects.toThrow();
  expect(get).not.toHaveBeenCalled();
  f.transport.mockRejectedValue(new Error('private retrieval location'));
  await expect(f.metadata(f.request)).rejects.toEqual(new Error('HubSpot file metadata unavailable'));
});
