import 'server-only';
import { isDeepStrictEqual } from 'node:util';
import type { DirectoryMediaEvidence, DirectoryMediaPin } from './buildVerifiedDirectory';
import type { AgentInventory } from './directory';
import { inspectPortrait } from './portrait';

type Target = DirectoryMediaPin['target'];
type FileRead = DirectoryMediaEvidence['transfers'][number]['target'];
type Binding = { directory: Target; id: string; revision: string };
type Receipt = Binding & {
  provider: 'hubspot';
  status: number;
  redirected: boolean;
  verified: boolean;
  expiresAtMs: number;
};

// Normalized server observations. The adapter owns access, revision attestation,
// expiry and transport limits. Neither operation accepts a caller-provided URL.
export type HubSpotPortraitReader = {
  directory: Target;
  metadata(request: { method: 'GET'; path: string; redirect: 'error' }): Promise<Receipt & {
    archived: boolean; access: 'PRIVATE'; size: number;
  }>;
  content(request: Binding & { redirect: 'error' }): Promise<Receipt & {
    bytes: Buffer; contentType: string;
  }>;
};

function requireEvidence(ok: unknown): asserts ok {
  if (!ok) throw new Error('Invalid portrait evidence');
}

/** Server-owned approvals only. Returns private transfer evidence, never publication permission. */
export async function readHubSpotPortrait(
  target: Target,
  portrait: AgentInventory['agents'][number]['portrait'],
  revision: string,
  reader: HubSpotPortraitReader,
): Promise<FileRead> {
  try {
    const directory = structuredClone(target);
    const { reference: id, sha256, url } = portrait;
    requireEvidence(directory.environment === 'dev-test' && isDeepStrictEqual(directory, reader.directory)
      && [directory.portalId, directory.targetVersion, revision].every(value =>
        typeof value === 'string' && value.length > 0 && value.trim() === value)
      && typeof id === 'string' && /^[1-9][0-9]*$/.test(id)
      && typeof sha256 === 'string' && /^[a-f0-9]{64}$/.test(sha256));

    let deadline = Infinity;
    function verify(receipt: Receipt) {
      const { provider, directory: observed, id: file, revision: version, status, redirected,
        verified, expiresAtMs } = receipt;
      requireEvidence(provider === 'hubspot' && status === 200 && redirected === false && verified === true
        && file === id && version === revision && isDeepStrictEqual(observed, directory)
        && Number.isSafeInteger(expiresAtMs) && expiresAtMs > Date.now());
      deadline = Math.min(deadline, expiresAtMs);
    }
    async function metadata() {
      const result = await reader.metadata({ method: 'GET', path: '/files/v3/files/' + id, redirect: 'error' });
      verify(result);
      const { archived, access, size } = result;
      requireEvidence(archived === false && access === 'PRIVATE' && Number.isSafeInteger(size)
        && size > 0 && size <= 10 * 1024 * 1024);
      return size;
    }

    const size = await metadata();
    const content = await reader.content({ directory: structuredClone(directory), id, revision, redirect: 'error' });
    verify(content);
    const { bytes, contentType } = content;
    requireEvidence(Buffer.isBuffer(bytes) && bytes.length === size);
    const snapshot = Buffer.from(bytes);
    const { format, suggestedExtension } = await inspectPortrait(snapshot, sha256);
    requireEvidence(contentType === 'image/' + format &&
      (url.endsWith(suggestedExtension) || (format === 'jpeg' && url.endsWith('.jpeg'))));
    // Recheck after decode. Preserve the original buffer for the builder's overlap checks.
    requireEvidence(await metadata() === size && Date.now() < deadline && snapshot.equals(bytes)
      && isDeepStrictEqual(directory, reader.directory));
    const result: FileRead = { provider: 'hubspot', directory, reference: id, verified: true, bytes };
    return Object.freeze(Object.defineProperty(result, 'toJSON', {
      value() { throw new Error('Private portrait evidence'); },
    }));
  } catch {
    // Transport errors can contain private retrieval URLs.
    throw new Error('HubSpot portrait unavailable');
  }
}
