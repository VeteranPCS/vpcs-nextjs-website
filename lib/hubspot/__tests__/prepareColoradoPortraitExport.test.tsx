import { createHash } from 'node:crypto';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { ColoradoReview } from '@/components/ContactAgents/ColoradoReview';
import { prepareColoradoPortraitExport, type ColoradoContactPhoto } from '../prepareColoradoPortraitExport';
import type { prepareOptimizedPortrait, OptimizedPortraitReview } from '../optimizedPortrait';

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
  const input = { reviewJson: JSON.stringify(review), reviewSha256, source, current };
  const projected = {
    agent: { alias: 'sample', displayName: 'Sample Agent' },
    areas: ['North', 'South', 'West'].map(name => ({ key: name.toLowerCase(), name, state: 'CO' })),
  };
  const observed: ColoradoContactPhoto = {
    directory: { ...directory }, contact: 'private-person', canonicalKey: 'private-key', role: 'agent',
    reference: '900001', alias: 'sample', displayName: 'Sample Agent',
    verified: true, current: true, active: true, eligible: true, administrative: false, archived: false,
  };
  const build = () => prepareColoradoPortraitExport('hubspot-dev-test', projected, observed, input, transport);
  return { build, projected, observed, input, transport, bytes, source };
}

it('releases the reviewed local photo only for the independently bound Contact and staged bytes', async () => {
  const f = fixture();
  const artifact = await f.build();
  const staged = artifact.bytesForStaging();
  expect(staged).toEqual(f.bytes);
  expect(() => artifact.confirmStaged(artifact.path, f.source)).toThrow();
  expect(() => artifact.confirmStaged('/directory/approved-portrait.webp', staged)).toThrow();
  const props = artifact.confirmStaged(artifact.path, Buffer.from(staged));
  expect(props).toStrictEqual({ ...f.projected, reviewedPortrait: {
    alias: 'sample', path: '/directory/reviewed-portrait.webp', verified: true,
  } });
  const html = renderToStaticMarkup(<ColoradoReview {...props} />);
  expect(html).toContain('Reviewed HubSpot photo');
  expect(html).toContain('src="/directory/reviewed-portrait.webp"');
  expect(html).toContain('Submission unavailable');
  expect(html + JSON.stringify(props)).not.toMatch(/private-|900001|test\.invalid|Signature|base64|approved-portrait/);
});

it.each([{ reference: 'other' }, { contact: 'other' }, { canonicalKey: 'other' }, { displayName: 'Another' },
  { role: 'author' }, { alias: 'other' }, { current: false }, { active: false }, { verified: false },
  { administrative: true }, { archived: true }, { eligible: false }, { directory: {} }])(
  'holds unbound Contact evidence before acquisition %#', async change => {
    const f = fixture();
    const metadata = vi.spyOn(f.transport, 'metadata');
    Object.assign(f.observed, change);
    await expect(f.build()).rejects.toThrow(/Colorado/);
    expect(metadata).not.toHaveBeenCalled();
  });

it('rechecks the observed property during acquisition and after staging', async () => {
  const f = fixture();
  const pending = f.build();
  f.observed.reference = 'replacement';
  await expect(pending).rejects.toThrow(/Colorado/);
  const g = fixture();
  const artifact = await g.build();
  const bytes = artifact.bytesForStaging();
  g.observed.reference = 'replacement';
  expect(() => artifact.confirmStaged(artifact.path, bytes)).toThrow(/Colorado/);
  g.observed.reference = g.input.current.id;
  expect(() => artifact.bytesForStaging()).toThrow();
});

it('holds invalid scope, extra fields, wrong coverage and a changed public display', async () => {
  const f = fixture();
  await expect(Reflect.apply(prepareColoradoPortraitExport, null,
    ['other', f.projected, f.observed, f.input, f.transport])).rejects.toThrow();
  Object.assign(f.projected.agent, { reference: 'private-file' });
  await expect(f.build()).rejects.toThrow();
  const g = fixture();
  g.projected.areas[0]!.state = 'WY';
  await expect(g.build()).rejects.toThrow();
  const h = fixture();
  const staged = await h.build();
  h.projected.areas.pop();
  expect(() => staged.confirmStaged(staged.path, h.bytes)).toThrow();
});
