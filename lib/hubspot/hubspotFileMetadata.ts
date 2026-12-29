import 'server-only';
import { isDeepStrictEqual, types } from 'node:util';
import type { HubSpotPortraitReader } from './hubspotPortraitReader';

type Metadata = HubSpotPortraitReader['metadata'];
type Request = Parameters<Metadata>[0];
type Pin = { directory: HubSpotPortraitReader['directory']; id: string; revision: string };

// The authenticated transport independently attests the source and freshness.
// Only body is the decoded Files v3 response. It cannot attest its own origin.
export type FileMetadataTransport = (request: Request) => Promise<{
  provider: 'hubspot';
  directory: Pin['directory'];
  request: Request;
  verified: boolean;
  status: number;
  redirected: boolean;
  expiresAtMs: number;
  body: unknown;
}>;

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('Invalid file metadata');
}

function field(body: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(body, key);
  check(descriptor && 'value' in descriptor);
  return descriptor.value;
}

/** Pin a single server-approved file and its exact UTC updatedAt string. */
export function createHubSpotFileMetadata(pin: Pin, transport: FileMetadataTransport): Metadata {
  const { directory, id, revision } = structuredClone(pin);
  check(directory.environment === 'dev-test' && [directory.portalId, directory.targetVersion]
    .every(value => typeof value === 'string' && value.length && value === value.trim()));
  check(typeof id === 'string' && /^[1-9][0-9]*$/.test(id));
  check(typeof revision === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(revision)
    && Number.isFinite(Date.parse(revision))
    && new Date(revision).toISOString() === (revision.includes('.') ? revision : revision.replace('Z', '.000Z')));
  const expected: Request = { method: 'GET', path: '/files/v3/files/' + id, redirect: 'error' };

  return async request => {
    try {
      check(isDeepStrictEqual(request, expected));
      const { provider, directory: observed, request: source, verified, status, redirected, expiresAtMs, body } =
        await transport({ ...expected });
      check(provider === 'hubspot' && verified === true && status === 200 && redirected === false
        && isDeepStrictEqual(observed, directory) && isDeepStrictEqual(source, expected)
        && Number.isSafeInteger(expiresAtMs) && expiresAtMs > Date.now());
      check(body !== null && typeof body === 'object' && !types.isProxy(body)
        && [Object.prototype, null].includes(Object.getPrototypeOf(body)));
      const size = field(body, 'size');
      check(field(body, 'id') === id && field(body, 'updatedAt') === revision
        && field(body, 'archived') === false && field(body, 'access') === 'PRIVATE'
        && typeof size === 'number' && Number.isSafeInteger(size) && size > 0 && size <= 10 * 1024 * 1024);
      return { provider, directory: { ...directory }, id, revision, verified, status, redirected,
        expiresAtMs, size, archived: false, access: 'PRIVATE' };
    } catch {
      throw new Error('HubSpot file metadata unavailable');
    }
  };
}
