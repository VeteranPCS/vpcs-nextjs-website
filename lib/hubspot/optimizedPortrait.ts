import 'server-only';
import { createHash } from 'node:crypto';
import { types } from 'node:util';
import { exactObservation } from './intakeReadback';
import { exposesKey } from './exposesKey';
import { createHubSpotFileMetadata, type FileMetadataTransport } from './hubspotFileMetadata';
import { createHubSpotPortraitContent, type PortraitContentPin, type PortraitContentTransport } from './hubspotPortraitContent';
import { readHubSpotPortrait } from './hubspotPortraitReader';
import { inspectPortrait, type PortraitInspection } from './portrait';

type Binding = {
  directory: PortraitContentPin['directory'];
  contact: string;
  canonicalKey: string;
  alias: string;
  role: 'agent';
  id: string;
  revision: string;
};

export type OptimizedPortraitReview = {
  binding: Binding;
  sourceSha256: string;
  optimized: Pick<PortraitContentPin, 'sha256' | 'size' | 'width' | 'height' | 'origin' | 'authorizedUntilMs'>;
  format: PortraitInspection['format'];
  purpose: 'protected-colorado-review';
  optimization: 'hubspot';
  personVerified: true;
  framingApproved: true;
  qualityApproved: true;
  provenanceVerified: true;
};

const paths = {
  jpeg: '/directory/reviewed-portrait.jpg',
  png: '/directory/reviewed-portrait.png',
  webp: '/directory/reviewed-portrait.webp',
} as const;

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('Unverified optimized portrait');
}

/** One protected profile per build. The approval digest and current Contact binding
 * come from independent server custody, never from the file or its download. */
export async function prepareOptimizedPortrait(
  input: {
    reviewJson: string; reviewSha256: string; source: Buffer;
    current: Binding & { eligible: true; verified: true; active: true };
  },
  transport: PortraitContentTransport & { metadata: FileMetadataTransport },
) {
  const { reviewJson, reviewSha256, source } = input;
  check(typeof reviewJson === 'string' && createHash('sha256').update(reviewJson).digest('hex') === reviewSha256);
  let review: OptimizedPortraitReview;
  try { review = JSON.parse(reviewJson); } catch { throw new Error('Invalid portrait review'); }
  const { binding, sourceSha256, optimized, format } = review;
  check(review.purpose === 'protected-colorado-review' && review.optimization === 'hubspot'
    && review.personVerified === true && review.framingApproved === true && review.qualityApproved === true
    && review.provenanceVerified === true && binding.role === 'agent' && binding.directory.environment === 'dev-test'
    && !types.isProxy(input));
  const { directory, contact, canonicalKey, alias, id, revision } = binding;
  check([contact, canonicalKey].every(key => typeof key === 'string' && key && key.trim() === key)
    && typeof alias === 'string' && alias.length <= 128 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(alias)
    && !exposesKey(alias, new Set([contact, canonicalKey, id, directory.portalId, directory.targetVersion]
      .map(key => key.toLowerCase())))
    && typeof format === 'string' && Object.hasOwn(paths, format) && sourceSha256 !== optimized.sha256);
  // The pinned review is independent of the caller's mutable current observation.
  const expected = Object.freeze({
    directory: Object.freeze({ ...directory }), contact, canonicalKey, alias, role: 'agent',
    id, revision, eligible: true, verified: true, active: true,
  });
  let deadline = optimized.authorizedUntilMs;
  let held = false;
  function requireCurrent() {
    const field = Object.getOwnPropertyDescriptor(input, 'current');
    if (!Number.isSafeInteger(deadline) || deadline <= Date.now() ||
        !field?.enumerable || !exactObservation(field.value, expected)) held = true;
    check(!held);
  }
  // Keep the earliest receipt expiry beyond the reader's acquisition window.
  async function observe<T extends { expiresAtMs: number }>(read: () => Promise<T>) {
    requireCurrent();
    const result = await read();
    deadline = Math.min(deadline, result.expiresAtMs);
    requireCurrent();
    return result;
  }
  requireCurrent();
  await inspectPortrait(source, sourceSha256);
  requireCurrent();
  const pin = { ...optimized, directory, id, revision };
  const path = paths[format];
  const content = createHubSpotPortraitContent(pin, {
    sign: request => observe(() => transport.sign(request)),
    download: request => observe(() => transport.download(request)),
  });
  const file = await readHubSpotPortrait(directory, { reference: id, sha256: pin.sha256, url: path }, revision, {
    directory,
    metadata: createHubSpotFileMetadata(pin, request => observe(() => transport.metadata(request))),
    content: request => observe(() => content(request)),
  });
  const original = Buffer.from(file.bytes);
  const intact = () => {
    requireCurrent();
    check(createHash('sha256').update(original).digest('hex') === pin.sha256);
  };
  intact();
  // Only the protected build stages bytes. Return display props after independently
  // reading back that exact path. Never serialize the source, receipt or file ID.
  return Object.freeze({
    path,
    bytesForStaging() {
      intact();
      return Buffer.from(original);
    },
    confirmStaged(stagedPath: string, bytes: Buffer) {
      intact();
      check(stagedPath === path && Buffer.isBuffer(bytes) && original.equals(bytes));
      return Object.freeze({ alias, path, verified: true as const });
    },
  });
}
