import 'server-only';
import { createHash } from 'node:crypto';
import { types } from 'node:util';
import { z } from 'zod';
import { exactObservation } from './intakeReadback';
import { inspectPortrait } from './portrait';
import type { prepareOptimizedPortrait } from './optimizedPortrait';
import type { ColoradoReviewProps } from '@/components/ContactAgents/ColoradoReview';

const text = z.string().min(1).refine(value => value.trim() === value);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const time = z.number().int().positive();
const directory = z.strictObject({ environment: z.literal('dev-test'), portalId: text, targetVersion: text });
const file = { directory, id: z.string().regex(/^[1-9]\d*$/), revision: z.iso.datetime() };
const image = { size: time.max(10 * 1024 * 1024), width: z.literal(750), height: z.literal(750) };
const metadata = z.strictObject({
  ...file, ...image, verified: z.literal(true), access: z.literal('PRIVATE'), archived: z.literal(false), atMs: time,
});

// One independently pinned, sanitized review of the already completed read.
// Do not retain the signed URL or treat the old grant as authorization for a new read.
const receipt = z.strictObject({
  purpose: z.literal('protected-colorado-review'), optimization: z.literal('hubspot'),
  personVerified: z.literal(true), framingApproved: z.literal(true), qualityApproved: z.literal(true),
  provenanceVerified: z.literal(true), authorizedUntilMs: time, sourceSha256: digest, optimizedSha256: digest,
  binding: z.strictObject({ ...file, role: z.literal('agent'), contact: text, canonicalKey: text, alias: text }),
  projection: z.strictObject({
    agent: z.strictObject({ alias: text, displayName: text }),
    areas: z.array(z.strictObject({ key: text, name: text, state: z.literal('CO') })).length(3),
  }),
  before: metadata, after: metadata,
  acquired: z.strictObject({
    ...file, ...image, sha256: digest, contentType: z.literal('image/webp'), provider: z.literal('hubspot'),
    signed: z.literal(true), verified: z.literal(true), original: z.literal(true), redirected: z.literal(false),
    status: z.literal(200), signedAtMs: time, atMs: time, expiresAtMs: time,
  }),
});

// Alternative only for an independently attested completed read. No inferred times,
// mixed evidence or fallback from an incomplete timestamped receipt.
const verdict = receipt.extend({
  before: metadata.omit({ atMs: true }),
  after: metadata.omit({ atMs: true }),
  acquired: receipt.shape.acquired.omit({ signedAtMs: true, atMs: true, expiresAtMs: true }),
  checks: z.strictObject({
    kind: z.literal('completed-signed-read'),
    receiptSha256: digest,
    metadataBracketed: z.literal(true),
    acquiredBeforeExpiry: z.literal(true),
  }),
});

export type RetainedPortraitReceipt = z.input<typeof receipt>;
export type RetainedPortraitVerdict = z.input<typeof verdict>;
// The private assembler verifies the original receipt against its independent
// digest. Only its sanitized verdict and three pinned digests cross this boundary.
export type AcquisitionPin = Readonly<RetainedPortraitVerdict['checks'] & {
  binding: RetainedPortraitVerdict['binding'];
  sourceSha256: string;
  signedBinarySha256: string;
}>;
export type RetainedPortraitInput = Parameters<typeof prepareOptimizedPortrait>[0] & {
  bytes: Buffer;
  acquisitionPin?: AcquisitionPin;
};

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('Invalid retained portrait evidence');
}

function hash(value: Buffer | string) {
  return createHash('sha256').update(value).digest('hex');
}

function plainInput(input: RetainedPortraitInput) {
  return !types.isProxy(input) && ['reviewJson', 'reviewSha256', 'source', 'bytes', 'current'].every(key => {
    const descriptor = Object.getOwnPropertyDescriptor(input, key);
    return descriptor?.enumerable && 'value' in descriptor;
  });
}

export async function retainedColoradoAsset(
  input: RetainedPortraitInput, projection: Pick<ColoradoReviewProps, 'agent' | 'areas'>,
) {
  check(plainInput(input));
  const { reviewJson, reviewSha256, source, bytes } = input;
  check(typeof reviewJson === 'string' && hash(reviewJson) === reviewSha256);
  let raw: unknown;
  try { raw = JSON.parse(reviewJson); } catch { throw new Error('Invalid retained review'); }
  const parsed = z.union([receipt, verdict]).safeParse(raw);
  check(parsed.success);
  const { binding, before, after, acquired, sourceSha256, optimizedSha256, authorizedUntilMs, projection: approved } = parsed.data;
  const expected = { ...binding, active: true, eligible: true, verified: true };
  for (const row of [before, acquired, after]) {
    check(exactObservation(row.directory, binding.directory) && row.id === binding.id
      && row.revision === binding.revision && row.size === acquired.size);
  }
  check(sourceSha256 !== optimizedSha256 && acquired.sha256 === optimizedSha256);
  const pin = 'checks' in parsed.data ? Object.freeze({
    ...parsed.data.checks, binding, sourceSha256, signedBinarySha256: optimizedSha256,
  }) : undefined;
  if ('checks' in parsed.data) {
    check(Date.parse(binding.revision) <= Date.now() && parsed.data.checks.receiptSha256 !== sourceSha256
      && parsed.data.checks.receiptSha256 !== optimizedSha256);
  } else {
    const { before, acquired, after } = parsed.data;
    check(Date.parse(binding.revision) <= before.atMs && before.atMs <= acquired.signedAtMs
      && acquired.signedAtMs <= acquired.atMs && acquired.atMs < acquired.expiresAtMs
      && acquired.atMs <= after.atMs && after.atMs <= Date.now());
  }
  function matchesPin() {
    const field = Object.getOwnPropertyDescriptor(input, 'acquisitionPin');
    if (!pin) return !field;
    return field?.enumerable && 'value' in field && exactObservation(field.value, pin);
  }
  check(Buffer.isBuffer(source) && source.length <= 10 * 1024 * 1024
    && Buffer.isBuffer(bytes) && bytes.length === acquired.size);
  const staged = Buffer.from(bytes);
  let held = false;
  function intact() {
    if (!plainInput(input) || !matchesPin() || input.reviewJson !== reviewJson || input.reviewSha256 !== reviewSha256
      || input.source !== source || input.bytes !== bytes || !exactObservation(input.current, expected)
      || !exactObservation(projection, approved) || hash(source) !== sourceSha256
      || hash(bytes) !== optimizedSha256 || !staged.equals(bytes) || Date.now() >= authorizedUntilMs) held = true;
    check(!held);
  }
  intact();
  await inspectPortrait(source, sourceSha256);
  intact();
  const actual = await inspectPortrait(staged, optimizedSha256);
  check(actual.format === 'webp' && actual.width === 750 && actual.height === 750);
  intact();
  const path = '/directory/reviewed-portrait.webp' as const;
  return Object.freeze({
    path,
    bytesForStaging() {
      intact();
      return Buffer.from(staged);
    },
    confirmStaged(location: string, observed: Buffer) {
      intact();
      check(location === path && Buffer.isBuffer(observed) && staged.equals(observed));
      return Object.freeze({ alias: binding.alias, path, verified: true as const });
    },
  });
}
