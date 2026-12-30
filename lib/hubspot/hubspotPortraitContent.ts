import 'server-only';
import { isDeepStrictEqual } from 'node:util';
import type { HubSpotPortraitReader } from './hubspotPortraitReader';
import { inspectPortrait } from './portrait';

type Content = HubSpotPortraitReader['content'];
type Binding = Omit<Parameters<Content>[0], 'redirect'>;
type Original = { size: number; width: number; height: number };
export type PortraitContentPin = Binding & Original & {
  origin: string;
  sha256: string;
  authorizedUntilMs: number;
};

type SignRequest = { method: 'GET'; path: string; redirect: 'error' };
type Download = {
  method: 'GET'; url: string; redirect: 'error'; credentials: 'omit'; referrerPolicy: 'no-referrer';
  cache: 'no-store'; maxBytes: number; deadlineMs: number;
};
type Receipt<T> = Binding & {
  request: T; provider: 'hubspot'; verified: boolean; original: boolean;
  status: number; redirected: boolean; expiresAtMs: number;
};

// Independently trusted server observations, not claims supplied by the file body.
// sign verifies the file and signed expiry. download must enforce the streaming
// limit and deadline, with no auth headers, cookies, redirects, logging or retries.
export type PortraitContentTransport = {
  sign(request: SignRequest): Promise<Receipt<SignRequest> & Original & { url: string }>;
  download(request: Download): Promise<Receipt<Download> & {
    authenticated: false; bytes: Buffer; contentType: string;
  }>;
};

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('Invalid private portrait evidence');
}

function verify<T>(receipt: Receipt<T>, request: T, binding: Binding) {
  const { directory, id, revision, provider, verified, original, status, redirected, expiresAtMs } = receipt;
  check(isDeepStrictEqual({ directory, id, revision }, binding) && isDeepStrictEqual(receipt.request, request)
    && provider === 'hubspot' && verified === true && original === true && status === 200 && redirected === false
    && Number.isSafeInteger(expiresAtMs) && expiresAtMs > Date.now());
  return expiresAtMs;
}

// Accept only signature parameters. Never append or rewrite a query.
function checkLocation(url: string, origin: string) {
  check(typeof url === 'string' && !/[\s\\#]/.test(url));
  const parsed = new URL(url);
  check(parsed.protocol === 'https:' && parsed.origin === origin && !parsed.username && !parsed.password
    && parsed.href === url && parsed.pathname !== '/');
  const names = new Set<string>();
  for (const [name, value] of parsed.searchParams) {
    check(['Signature', 'Key-Pair-Id', 'Expires', 'Policy'].includes(name) && !names.has(name) && value);
    names.add(name);
  }
  check(names.has('Signature'));
  const expires = parsed.searchParams.get('Expires');
  if (expires === null) return Infinity;
  const epochMs = Number(expires) * 1000;
  check(/^[1-9][0-9]*$/.test(expires) && Number.isSafeInteger(epochMs));
  return epochMs;
}

export function createHubSpotPortraitContent(pin: PortraitContentPin, transport: PortraitContentTransport): Content {
  const { directory, id, revision, origin, sha256, size, width, height, authorizedUntilMs } = structuredClone(pin);
  const binding = { directory, id, revision };
  return async request => {
    try {
      check(directory.environment === 'dev-test' && [directory.portalId, directory.targetVersion, revision]
        .every(value => typeof value === 'string' && value.length && value === value.trim())
        && typeof id === 'string' && /^[1-9][0-9]*$/.test(id)
        && typeof sha256 === 'string' && /^[a-f0-9]{64}$/.test(sha256)
        && isDeepStrictEqual(request, { ...binding, redirect: 'error' }));
      check(typeof origin === 'string' && new URL(origin).origin === origin && origin.startsWith('https://')
        && [size, width, height].every(value => Number.isSafeInteger(value) && value > 0)
        && size <= 10 * 1024 * 1024 && width <= 8192 && height <= 8192 && width * height <= 16_000_000
        && Number.isSafeInteger(authorizedUntilMs) && authorizedUntilMs > Date.now());
      const sign: SignRequest = { method: 'GET', path: '/files/v3/files/' + id + '/signed-url', redirect: 'error' };
      const signed = await transport.sign({ ...sign });
      const signedUntil = verify(signed, sign, binding);
      const { url } = signed;
      check(signed.size === size && signed.width === width && signed.height === height);
      const deadlineMs = Math.min(authorizedUntilMs, signedUntil, checkLocation(url, origin));
      check(deadlineMs > Date.now());
      const download: Download = { method: 'GET', url, redirect: 'error', credentials: 'omit',
        referrerPolicy: 'no-referrer', cache: 'no-store', maxBytes: size, deadlineMs };
      const response = await transport.download({ ...download });
      const expiresAtMs = Math.min(deadlineMs, verify(response, download, binding));
      const { bytes, contentType } = response;
      check(response.authenticated === false && Buffer.isBuffer(bytes) && bytes.length === size && expiresAtMs > Date.now());
      const snapshot = Buffer.from(bytes);
      const image = await inspectPortrait(snapshot, sha256);
      check(image.width === width && image.height === height && contentType === 'image/' + image.format
        && snapshot.equals(bytes) && expiresAtMs > Date.now());
      // Preserve original buffer identity for buildVerifiedDirectory's overlap check.
      const result = { directory: { ...directory }, id, revision, provider: 'hubspot' as const, status: 200,
        verified: true, redirected: false, expiresAtMs, bytes, contentType };
      return Object.freeze(Object.defineProperty(result, 'toJSON', {
        value() { throw new Error('Private portrait content'); },
      }));
    } catch {
      throw new Error('HubSpot portrait content unavailable');
    }
  };
}
