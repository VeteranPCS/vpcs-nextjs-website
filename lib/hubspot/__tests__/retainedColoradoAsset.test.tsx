import { createHash } from 'node:crypto';
import { renderToStaticMarkup } from 'react-dom/server';
import sharp from 'sharp';
import { expect, it, vi } from 'vitest';
import { ColoradoReview } from '@/components/ContactAgents/ColoradoReview';
import { prepareRetainedColoradoPortraitExport } from '../prepareColoradoPortraitExport';
import type { AcquisitionPin, RetainedPortraitReceipt, RetainedPortraitVerdict } from '../retainedColoradoAsset';

vi.mock('server-only', () => ({}));
vi.mock('../optimizedPortrait', () => ({ prepareOptimizedPortrait: () => { throw new Error('Unexpected acquisition'); } }));

const hash = (value: Buffer | string) => createHash('sha256').update(value).digest('hex');
const raster = (width: number) => sharp({ create: { width, height: 750, channels: 3, background: '#234567' } });
const sourceSample = raster(750).png().toBuffer();
const sample = raster(750).webp().toBuffer();

async function fixture(width = 750) {
  const source = Buffer.from(await sourceSample);
  const bytes = Buffer.from(await (width === 750 ? sample : raster(width).webp().toBuffer()));
  const directory = { environment: 'dev-test' as const, portalId: 'private-test', targetVersion: 'private-version' };
  const file = { directory, id: '900001', revision: '2025-01-01T00:00:00.000Z' };
  const binding = { ...file, contact: 'private-person', canonicalKey: 'private-key', alias: 'sample', role: 'agent' as const };
  const projection = { agent: { alias: 'sample', displayName: 'Sample Agent' },
    areas: ['East', 'North', 'West'].map(name => ({ key: name.toLowerCase(), name, state: 'CO' as const })) };
  const observed = { directory: { ...directory }, contact: binding.contact, canonicalKey: binding.canonicalKey,
    alias: 'sample', role: 'agent', reference: file.id, displayName: 'Sample Agent',
    verified: true, eligible: true, active: true, current: true, administrative: false, archived: false } as const;
  const start = Date.now() - 60000;
  const image = { ...file, width: 750, height: 750, size: bytes.length, verified: true } as const;
  const metadata = { ...image, access: 'PRIVATE', archived: false } as const;
  const proof: RetainedPortraitReceipt = {
    binding, projection: structuredClone(projection), purpose: 'protected-colorado-review', optimization: 'hubspot',
    personVerified: true, framingApproved: true, qualityApproved: true, provenanceVerified: true,
    sourceSha256: hash(source), optimizedSha256: hash(bytes), authorizedUntilMs: Date.now() + 30000,
    before: { ...metadata, atMs: start }, after: { ...metadata, atMs: start + 4 },
    acquired: { ...image, atMs: start + 2, signedAtMs: start + 1, expiresAtMs: start + 3, provider: 'hubspot',
      signed: true, redirected: false, original: true, status: 200, contentType: 'image/webp', sha256: hash(bytes) },
  };
  const reviewJson = JSON.stringify(proof);
  const input = { reviewJson, reviewSha256: hash(reviewJson), source, bytes,
    current: { ...structuredClone(binding), active: true, eligible: true, verified: true } as const };
  function build(repin = false) {
    if (repin) {
      input.reviewJson = JSON.stringify(proof);
      input.reviewSha256 = hash(input.reviewJson);
    }
    return prepareRetainedColoradoPortraitExport('hubspot-dev-test', projection, observed, input);
  }
  return { observed, input, projection, proof, build };
}

it('renders retained bytes after the spent grant expires without signing or retrieving again', async () => {
  const f = await fixture();
  const asset = await f.build();
  const staged = asset.bytesForStaging();
  expect(staged).toEqual(f.input.bytes);
  expect(() => asset.confirmStaged(asset.path, f.input.source)).toThrow();
  expect(() => asset.confirmStaged('/other', staged)).toThrow();
  const props = asset.confirmStaged(asset.path, staged);
  const html = renderToStaticMarkup(<ColoradoReview {...props} />);
  expect(html).toContain('src="/directory/reviewed-portrait.webp"');
  expect(html).toContain('Reviewed HubSpot photo');
  expect(html + JSON.stringify(props)).not.toMatch(/private-|900001|sha256|base64|Signature/);
});

it.each(['before', 'after', 'acquired'] as const)('rejects %s file drift even when repinned', async key => {
  const f = await fixture();
  f.proof[key].revision = '2025-01-01T00:01:00.000Z';
  await expect(f.build(true)).rejects.toThrow();
});

it.each(['signature', 'expired read', 'expired approval', 'quality', 'framing', 'projection', 'sandbox', 'missing after'])(
  'holds invalid %s evidence', async kind => {
    const f = await fixture();
    const proof = f.proof;
    switch (kind) {
      case 'signature': Object.assign(proof.acquired, { signed: false }); break;
      case 'expired read': proof.acquired.expiresAtMs = proof.acquired.atMs; break;
      case 'expired approval': proof.authorizedUntilMs = Date.now(); break;
      case 'quality': Object.assign(proof, { qualityApproved: false }); break;
      case 'framing': Object.assign(proof, { framingApproved: false }); break;
      case 'projection': proof.projection.areas[0]!.name = 'Other'; break;
      case 'sandbox': Object.assign(proof.binding.directory, { environment: 'other' }); break;
      case 'missing after': Reflect.deleteProperty(proof, 'after'); break;
    }
    await expect(f.build(true)).rejects.toThrow();
  });

it('checks decoded dimensions and both independent byte digests', async () => {
  await expect((await fixture(749)).build()).rejects.toThrow();
  for (const key of ['source', 'bytes'] as const) {
    const f = await fixture();
    f.input[key].fill(0);
    await expect(f.build()).rejects.toThrow();
  }
});

it.each(['source', 'bytes', 'reference', 'active', 'projection', 'pin', 'review'])(
  'holds a changed %s through staged confirmation', async change => {
    const f = await fixture();
    const asset = await f.build();
    const staged = asset.bytesForStaging();
    switch (change) {
      case 'source': f.input.source.fill(0); break;
      case 'bytes': f.input.bytes.fill(0); break;
      case 'reference': Object.assign(f.observed, { reference: 'different' }); break;
      case 'active': Object.assign(f.input.current, { active: false }); break;
      case 'projection': f.projection.areas.pop(); break;
      case 'pin': f.input.reviewSha256 = 'changed'; break;
      case 'review': f.input.reviewJson += ' '; break;
    }
    expect(() => asset.confirmStaged(asset.path, staged)).toThrow();
    expect(() => asset.bytesForStaging()).toThrow();
  });

it('rejects mutation during decode and authorization expiry after staging', async () => {
  const f = await fixture();
  const pending = f.build();
  f.input.bytes.fill(0);
  await expect(pending).rejects.toThrow();
  const g = await fixture();
  const asset = await g.build();
  const staged = asset.bytesForStaging();
  const now = vi.spyOn(Date, 'now').mockReturnValue(g.proof.authorizedUntilMs);
  try {
    expect(() => asset.confirmStaged(asset.path, staged)).toThrow();
  } finally {
    now.mockRestore();
  }
});


async function completedRead() {
  const f = await fixture();
  const { before, after, acquired, ...common } = f.proof;
  const proof: RetainedPortraitVerdict = {
    ...common, before: { ...before }, after: { ...after }, acquired: { ...acquired },
    checks: { kind: 'completed-signed-read', receiptSha256: hash('synthetic acquisition receipt'),
      metadataBracketed: true, acquiredBeforeExpiry: true },
  };
  for (const row of [proof.before, proof.after, proof.acquired]) Reflect.deleteProperty(row, 'atMs');
  for (const key of ['signedAtMs', 'expiresAtMs']) Reflect.deleteProperty(proof.acquired, key);
  const acquisitionPin: AcquisitionPin = structuredClone({
    ...proof.checks, binding: proof.binding, sourceSha256: proof.sourceSha256,
    signedBinarySha256: proof.optimizedSha256,
  });
  const input = { ...f.input, acquisitionPin };
  function build() {
    input.reviewJson = JSON.stringify(proof);
    input.reviewSha256 = hash(input.reviewJson);
    return prepareRetainedColoradoPortraitExport('hubspot-dev-test', f.projection, f.observed, input);
  }
  return { ...f, input, proof, build };
}

it('accepts independently pinned completed checks without intermediate timestamps or a new read', async () => {
  const f = await completedRead();
  const asset = await f.build();
  expect(() => asset.confirmStaged(asset.path, f.input.source)).toThrow();
  const props = asset.confirmStaged(asset.path, asset.bytesForStaging());
  expect(props.reviewedPortrait?.path).toBe('/directory/reviewed-portrait.webp');
  expect(JSON.stringify(props)).not.toMatch(/private-|900001|sha256|receipt|Signature/i);
});

it.each(['metadataBracketed', 'acquiredBeforeExpiry', 'kind', 'receiptSha256'])(
  'holds a missing verdict field %s even with a new review hash', async key => {
    const f = await completedRead();
    Reflect.deleteProperty(f.proof.checks, key);
    await expect(f.build()).rejects.toThrow();
  });

it.each(['pin', 'receipt', 'binary', 'source', 'binding', 'mixed', 'after', 'expiry', 'bracket', 'signed', 'deadline'])(
  'holds absent or conflicting completed evidence %s', async kind => {
    const { proof, input, build } = await completedRead();
    const pin = input.acquisitionPin;
    switch (kind) {
      case 'pin': Reflect.deleteProperty(input, 'acquisitionPin'); break;
      case 'receipt': proof.checks.receiptSha256 = hash('another receipt'); break;
      case 'binary': Object.assign(pin, { signedBinarySha256: hash('other') }); break;
      case 'source': Object.assign(pin, { sourceSha256: hash('other') }); break;
      case 'binding': pin.binding.id = 'other'; break;
      case 'mixed': Object.assign(proof.before, { atMs: Date.now() }); break;
      case 'after': proof.after.id = 'other'; break;
      case 'expiry': Object.assign(proof.checks, { acquiredBeforeExpiry: false }); break;
      case 'bracket': Object.assign(proof.checks, { metadataBracketed: false }); break;
      case 'signed': Object.assign(proof.acquired, { signed: false }); break;
      case 'deadline': proof.authorizedUntilMs = Date.now(); break;
    }
    await expect(build()).rejects.toThrow();
  });

it.each(['pin', 'reference', 'source', 'bytes'])('rechecks retained %s before release', async kind => {
  const f = await completedRead();
  const asset = await f.build();
  const bytes = asset.bytesForStaging();
  if (kind === 'pin') Object.assign(f.input.acquisitionPin, { receiptSha256: hash('changed') });
  else if (kind === 'reference') Object.assign(f.observed, { reference: 'changed' });
  else f.input[kind as 'source' | 'bytes'].fill(0);
  expect(() => asset.confirmStaged(asset.path, bytes)).toThrow();
});

it.each(['before', 'after', 'acquired'] as const)('never downgrades partial timed evidence for %s', async row => {
  const f = await fixture();
  Reflect.deleteProperty(f.proof[row], 'atMs');
  await expect(f.build(true)).rejects.toThrow();
});
