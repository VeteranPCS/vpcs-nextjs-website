import { createHash } from 'node:crypto';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { ColoradoReview } from '@/components/ContactAgents/ColoradoReview';
import { prepareOptimizedPortrait, type OptimizedPortraitReview } from '../optimizedPortrait';

vi.mock('server-only', () => ({}));

const digest = (value: Buffer | string) => createHash('sha256').update(value).digest('hex');

function fixture() {
  const source = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  const bytes = Buffer.from('UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==', 'base64');
  const directory = { environment: 'dev-test' as const, portalId: 'private-test', targetVersion: 'private-version' };
  const binding = { directory, contact: 'private-person', canonicalKey: 'private-key', alias: 'sample',
    role: 'agent' as const, id: '900001', revision: '2025-01-01T12:00:00.000Z' };
  const current = { ...structuredClone(binding), eligible: true, active: true, verified: true } as const;
  const expiresAtMs = Date.now() + 30000;
  const size = bytes.length;
  const review: OptimizedPortraitReview = {
    binding, sourceSha256: digest(source), format: 'webp', optimization: 'hubspot', purpose: 'protected-colorado-review',
    personVerified: true, framingApproved: true, qualityApproved: true, provenanceVerified: true,
    optimized: { size, sha256: digest(bytes), width: 1, height: 1, origin: 'https://test.invalid',
      authorizedUntilMs: expiresAtMs },
  };
  const reviewSha256 = digest(JSON.stringify(review));
  const receipt = { directory, id: binding.id, revision: binding.revision, expiresAtMs, original: true,
    provider: 'hubspot', verified: true, status: 200, redirected: false } as const;
  const transport: Parameters<typeof prepareOptimizedPortrait>[1] = {
    metadata: async request => ({ ...receipt, request, body: {
      id: binding.id, updatedAt: binding.revision, archived: false, access: 'PRIVATE', size,
    } }),
    sign: async request => ({ ...receipt, request, size, width: 1, height: 1,
      url: 'https://test.invalid/file?Signature=synthetic' }),
    download: async request => ({ ...receipt, request, authenticated: false, bytes, contentType: 'image/webp' }),
  };
  const build = (pin = reviewSha256) =>
    prepareOptimizedPortrait({ reviewJson: JSON.stringify(review), reviewSha256: pin, current, source }, transport);
  return { build, source, bytes, review, current, transport, receipt };
}

it('renders only the reviewed staged file through ColoradoReview and keeps submission disabled', async () => {
  const { build, source, bytes } = fixture();
  const artifact = await build();
  expect(artifact.bytesForStaging()).toEqual(bytes);
  expect(() => artifact.confirmStaged(artifact.path, source)).toThrow();
  expect(() => artifact.confirmStaged('/other', bytes)).toThrow();
  const staged = artifact.bytesForStaging();
  staged.fill(0);
  expect(() => artifact.confirmStaged(artifact.path, staged)).toThrow();
  const reviewedPortrait = artifact.confirmStaged(artifact.path, Buffer.from(bytes));
  const render = (alias: string) => renderToStaticMarkup(<ColoradoReview agent={{ alias, displayName: 'Sample' }}
    areas={[{ state: 'CO', key: 'north', name: 'North' }]} reviewedPortrait={reviewedPortrait} />);
  const html = render('sample');
  expect(html).toContain('src="/directory/reviewed-portrait.webp"');
  expect(html).toContain('Reviewed HubSpot photo');
  expect(html).toContain('Submission unavailable');
  expect(html + JSON.stringify({ artifact, reviewedPortrait })).not.toMatch(/private-|900001|Signature|test\.invalid|sha256|base64/);
  expect(render('other')).not.toContain('<img');
});

it.each(['personVerified', 'framingApproved', 'qualityApproved', 'provenanceVerified', 'purpose', 'optimization'])(
  'requires explicit %s even in an authenticated review', async key => {
    const f = fixture();
    Object.assign(f.review, { [key]: false });
    await expect(f.build(digest(JSON.stringify(f.review)))).rejects.toThrow();
  });

it.each([{ id: 'other' }, { contact: 'other' }, { alias: 'other' }, { role: 'author' }, { revision: 'other' },
  { eligible: false }, { active: false }, { verified: false }, { canonicalKey: 'other' }, { directory: {} }])(
  'requires independent current identity and file binding %#', async change => {
    const f = fixture();
    Object.assign(f.current, change);
    await expect(f.build()).rejects.toThrow();
  });

it('rejects unapproved changes to the source, the optimized bytes and the review itself', async () => {
  const a = fixture();
  a.source.fill(0);
  await expect(a.build()).rejects.toThrow();
  const b = fixture();
  b.bytes.fill(0);
  await expect(b.build()).rejects.toThrow();
  b.review.optimized.sha256 = digest(b.bytes);
  await expect(b.build()).rejects.toThrow(/Unverified/);
  const c = fixture();
  c.review.optimized.sha256 = c.review.sourceSha256;
  await expect(c.build(digest(JSON.stringify(c.review)))).rejects.toThrow(/Unverified/);
});

it('rejects withdrawal immediately after preparation starts', async () => {
  const f = fixture();
  const pending = f.build();
  Object.assign(f.current, { active: false });
  await expect(pending.then(asset => asset.confirmStaged(asset.path, f.bytes))).rejects.toThrow(/Unverified/);
});

it('rechecks the file binding after acquisition', async () => {
  const f = fixture();
  const download = f.transport.download;
  f.transport.download = async request => {
    const result = await download(request);
    Object.assign(f.current, { id: 'changed' });
    return result;
  };
  await expect(f.build()).rejects.toThrow('HubSpot portrait unavailable');
});

it.each([
  { contact: 'changed' }, { alias: 'other' }, { canonicalKey: 'changed' }, { role: 'lender' },
  { active: false }, { eligible: null }, { verified: undefined }, { active: 'unknown' },
  { id: 'changed' }, { revision: 'changed' },
])('holds changed or unknown current evidence even after staging %#', async change => {
  const f = fixture();
  const asset = await f.build();
  const bytes = asset.bytesForStaging();
  const saved = structuredClone(f.current);
  Object.assign(f.current, change);
  expect(() => asset.confirmStaged(asset.path, bytes)).toThrow(/Unverified/);
  Object.assign(f.current, saved);
  expect(() => asset.bytesForStaging()).toThrow(/Unverified/);
});

it('keeps a separate directory snapshot and rejects accessor-backed evidence without reading it', async () => {
  const f = fixture();
  const asset = await f.build();
  f.current.directory.targetVersion = 'changed';
  expect(() => asset.bytesForStaging()).toThrow(/Unverified/);
  const g = fixture();
  const get = vi.fn(() => true);
  Object.defineProperty(g.current, 'active', { get });
  await expect(g.build()).rejects.toThrow(/Unverified/);
  expect(get).not.toHaveBeenCalled();
});

it.each(['authorization', 'transport', 'signed URL'])('holds at the exact %s expiry before confirmation', async kind => {
  const f = fixture();
  if (kind === 'transport') Object.assign(f.receipt, { expiresAtMs: f.review.optimized.authorizedUntilMs - 10000 });
  let expiry = f.receipt.expiresAtMs;
  if (kind === 'signed URL') {
    expiry = Math.floor((expiry - 10000) / 1000) * 1000;
    const sign = f.transport.sign;
    f.transport.sign = async request => {
      const result = await sign(request);
      return { ...result, url: result.url + '&Expires=' + expiry / 1000 };
    };
  }
  const asset = await f.build();
  const bytes = asset.bytesForStaging();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(expiry);
  try {
    expect(() => asset.confirmStaged(asset.path, bytes)).toThrow(/Unverified/);
    expect(() => asset.bytesForStaging()).toThrow(/Unverified/);
  } finally {
    clock.mockRestore();
  }
});
