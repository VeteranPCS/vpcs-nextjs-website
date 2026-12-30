import { expect, it, vi } from 'vitest';
import { createHubSpotPortraitContent, type PortraitContentTransport } from '../hubspotPortraitContent';
import { readHubSpotPortrait } from '../hubspotPortraitReader';
import { createHubSpotFileMetadata } from '../hubspotFileMetadata';

vi.mock('server-only', () => ({}));

function fixture() {
  const directory = { environment: 'dev-test' as const, portalId: 'example', targetVersion: 'test-version' };
  const binding = { directory, id: '90071992547409931', revision: '2025-01-01T12:00:00.123Z' };
  const bytes = Buffer.from('UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==', 'base64');
  const portrait = { reference: binding.id, url: '/images/agents/fictional.webp',
    sha256: '86be52bdb7547413cafb3ed175a806a798c65de98b40849e0b974c47d187de65' };
  const origin = 'https://original.invalid';
  const url = origin + '/example.webp?Signature=synthetic';
  const pin = { ...binding, origin, sha256: portrait.sha256, authorizedUntilMs: Date.now() + 30000,
    size: bytes.length, width: 1, height: 1 };
  const receipt = { ...binding, provider: 'hubspot' as const, original: true, verified: true, status: 200,
    redirected: false, expiresAtMs: Date.now() + 60000 };
  const signed = { ...receipt, url, size: bytes.length, width: 1, height: 1 };
  const data = { ...receipt, authenticated: false as const, bytes, contentType: 'image/webp' };
  const sign = vi.fn<PortraitContentTransport['sign']>(async request => ({ ...signed, request }));
  const download = vi.fn<PortraitContentTransport['download']>(async request => ({ ...data, request }));
  const metadata = createHubSpotFileMetadata(binding, async request => ({ ...receipt, request, body: {
    id: binding.id, updatedAt: binding.revision, archived: false, access: 'PRIVATE', size: bytes.length,
  } }));
  const content = () => createHubSpotPortraitContent(pin, { sign, download });
  const read = () => readHubSpotPortrait(directory, portrait, binding.revision, { directory, metadata, content: content() });
  const direct = () => content()({ ...binding, redirect: 'error' });
  return { pin, binding, url, signed, data, bytes, sign, download, read, direct };
}

it('passes the exact original through both real reader halves with isolated GETs', async () => {
  const f = fixture();
  const result = await f.read();
  expect(result.bytes).toBe(f.bytes);
  expect(result.reference).toBe(f.binding.id);
  expect(f.sign).toHaveBeenCalledExactlyOnceWith({
    method: 'GET', path: '/files/v3/files/' + f.binding.id + '/signed-url', redirect: 'error',
  });
  expect(f.download).toHaveBeenCalledExactlyOnceWith({
    method: 'GET', url: f.url, redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer',
    cache: 'no-store', maxBytes: f.bytes.length, deadlineMs: f.pin.authorizedUntilMs,
  });
  expect(() => JSON.stringify(result)).toThrow('Private portrait evidence');
});

it.each([
  'http://original.invalid/f?Signature=x', 'https://original.invalid.other.invalid/f?Signature=x',
  'https://user@original.invalid/f?Signature=x', 'https://original.invalid/f?Signature=x#fragment',
  'https://original.invalid/f?Signature=x&width=1', 'https://original.invalid/f?Signature=x&%68eight=1',
  'https://original.invalid/f?Signature=x&Expires=1', 'https://original.invalid/f?Signature=x&Expires=bad',
  'https://original.invalid/f?Signature=x&Signature=y', 'https://original.invalid/f',
])('blocks invalid locations and transforms before download %#', async url => {
  const f = fixture();
  f.signed.url = url;
  await expect(f.direct()).rejects.toThrow('HubSpot portrait content unavailable');
  expect(f.download).not.toHaveBeenCalled();
});

it.each([
  { id: '1' }, { directory: {} }, { revision: 'other' }, { redirected: true }, { status: 302 },
  { size: 0 }, { width: 2 }, { height: 2 }, { expiresAtMs: 0 }, { verified: false }, { original: false },
])('rejects conflicting signed observations before download %#', async patch => {
  const f = fixture();
  Object.assign(f.signed, patch);
  await expect(f.read()).rejects.toThrow('HubSpot portrait unavailable');
  expect(f.download).not.toHaveBeenCalled();
});

it.each([
  { id: '2' }, { revision: 'other' }, { directory: {} }, { authenticated: true }, { redirected: true },
  { original: false }, { status: 206 }, { expiresAtMs: 0 }, { contentType: 'image/png' },
  { bytes: Buffer.alloc(34) }, { bytes: Buffer.alloc(35) },
])('never releases mismatched content %#', async patch => {
  const f = fixture();
  Object.assign(f.data, patch);
  await expect(f.read()).rejects.toThrow('HubSpot portrait unavailable');
  expect(f.download).toHaveBeenCalledTimes(1);
});

it('checks decoded dimensions even if the pin and signed observation agree', async () => {
  const f = fixture();
  f.pin.width = f.signed.width = 2;
  await expect(f.read()).rejects.toThrow();
  expect(f.download).toHaveBeenCalledTimes(1);
});

it.each([{ authorizedUntilMs: 0 }, { size: 10485761 }, { width: 8193 }, { id: '1' }])(
  'rejects an expired, oversized or mismatched pin before signing %#', async patch => {
    const f = fixture();
    Object.assign(f.pin, patch);
    await expect(f.direct()).rejects.toThrow();
    expect(f.sign).not.toHaveBeenCalled();
  });

it('keeps expiry bounded and strips transport details from the private receipt', async () => {
  const f = fixture();
  f.signed.expiresAtMs = f.pin.authorizedUntilMs - 10000;
  const result = await f.direct();
  expect(result.expiresAtMs).toBe(f.signed.expiresAtMs);
  expect(JSON.stringify({ ...result })).not.toContain('Signature');
  expect(() => JSON.stringify(result)).toThrow('Private portrait content');
});

it.each(['sign', 'download'] as const)('redacts failures without retrying %s', async step => {
  const f = fixture();
  f[step].mockRejectedValue(new Error(f.url));
  await expect(f.direct()).rejects.toEqual(new Error('HubSpot portrait content unavailable'));
  expect(f.sign).toHaveBeenCalledTimes(1);
  expect(f.download).toHaveBeenCalledTimes(step === 'download' ? 1 : 0);
});
