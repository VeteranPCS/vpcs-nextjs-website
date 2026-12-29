import { createHash } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import type { HubSpotReader } from '../buildDirectorySnapshot';
import { readHubSpotPortrait, type HubSpotPortraitReader } from '../hubspotPortraitReader';
import { buildVerifiedDirectory } from '../buildVerifiedDirectory';
import type { DirectoryApproval } from '../directoryIngest';

vi.mock('server-only', () => ({}));

function fixture() {
  const targetVersion = 'test-v1';
  const target: DirectoryApproval['target'] = { environment: 'dev-test', portalId: 'private-portal', targetVersion } as const;
  const contact = 'private-contact';
  const canonicalKey = 'private-key';
  const reference = '900001';
  const sourceReference = 'private-original';
  const bytes = Buffer.from('UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==', 'base64');
  const sha256 = '86be52bdb7547413cafb3ed175a806a798c65de98b40849e0b974c47d187de65';
  const approved = { contact, canonicalKey, sourceReference, portrait: { reference, sha256 } };
  const profile = 'agent-slice';
  const manifestJson = JSON.stringify({ complete: true, profiles: [{ profile, targetVersion, agents: [approved] }] });
  const pin = { target: { ...target }, profile, manifestSha256: createHash('sha256').update(manifestJson).digest('hex') };
  const transfer = {
    profile, targetVersion, contact, canonicalKey, sourceReference, role: 'agent' as const,
    transferred: Buffer.from(bytes),
  };

  const associations = {
    'agent-to-assignment': { category: 'USER_DEFINED', typeId: 1, label: 'serves' },
    'assignment-to-agent': { category: 'USER_DEFINED', typeId: 2, label: 'assigned' },
    'assignment-to-area': { category: 'USER_DEFINED', typeId: 3, label: 'covers' },
    'area-to-assignment': { category: 'USER_DEFINED', typeId: 4, label: 'coverage' },
  };
  const alias = 'aspen';
  const displayName = 'Sample Aspen';
  const url = '/images/agents/aspen.webp';
  const agent = { contact, canonicalKey, alias, displayName, portrait: { reference, sha256, url },
    coverage: [{ state: 'CO', area: 'North', score: 8, previousPosition: null, tieOrder: 0 }] };
  const approval: Omit<DirectoryApproval, 'portraits'> = {
    target: { ...target }, inventory: { targetVersion, agents: [agent] },
    publication: { targetVersion, areas: [] },
    coverageInventory: { targetVersion,
      areas: [{ id: 'private-area', name: 'North', state: 'CO', kind: 'service' }],
      assignments: [{ id: 'private-link', contact, areaId: 'private-area', state: 'CO',
        eligible: true, status: 'active', role: 'agent', score: 8 }] },
    profiles: { targetVersion, privateKeys: [contact], profiles: [{ alias, displayName, imageUrl: url,
      firstName: 'Sample', brokerage: null, militaryService: '', militaryStatus: '', bio: '' }] },
    associations,
    fields: {
      contacts: { active: 'live', eligible: 'listed', agent: 'agent', administrative: 'staff', canonicalKey: 'key',
        alias: 'slug', displayName: 'name', reference: 'photo', firstName: 'first', brokerage: 'company',
        militaryService: 'service', militaryStatus: 'status', bio: 'about' },
      areas: { active: 'live', name: 'title', state: 'region', kind: 'type' },
      assignments: { active: 'live', eligible: 'listed', role: 'role', score: 'points', state: 'region' },
    },
  };
  const properties = { live: 'true', listed: 'true', agent: 'true', staff: 'false', key: canonicalKey, slug: alias,
    name: displayName, photo: reference, first: 'Sample', company: null, status: '', service: '', about: '' };
  const rows = {
    contacts: [{ id: contact, archived: false, properties }],
    areas: [{ id: 'private-area', archived: false, properties: { title: 'North', region: 'CO', live: 'true', type: 'service' } }],
    assignments: [{ id: 'private-link', archived: false,
      properties: { points: '8', region: 'CO', live: 'true', listed: 'true', role: 'agent' } }],
  };
  const reader: HubSpotReader = async request => {
    const page = { source: request, provider: 'hubspot' as const, verified: true, current: true, completePage: true };
    if (request.kind !== 'associations') return { ...page, results: rows[request.kind] };
    const toObjectId = { 'agent-to-assignment': 'private-link', 'assignment-to-agent': contact,
      'assignment-to-area': 'private-area', 'area-to-assignment': 'private-link' }[request.direction];
    return { ...page, results: [{ toObjectId, associationTypes: [associations[request.direction]] }] };
  };
  const revision = 'revision-one';
  const receipt = { directory: { ...target }, id: reference, revision, provider: 'hubspot' as const,
    status: 200, redirected: false, verified: true, expiresAtMs: Date.now() + 60000 };
  const meta = { ...receipt, archived: false, access: 'PRIVATE' as const, size: bytes.length };
  const data = { ...receipt, bytes: Buffer.from(bytes), contentType: 'image/webp' };
  const metadata = vi.fn<HubSpotPortraitReader['metadata']>().mockResolvedValue(meta);
  const content = vi.fn<HubSpotPortraitReader['content']>().mockResolvedValue(data);
  const files = { directory: { ...target }, metadata, content };
  const read = () => readHubSpotPortrait(pin.target, agent.portrait, revision, files);
  async function build() {
    const file = await read();
    return buildVerifiedDirectory(approval, reader, pin, {
      manifestJson, sources: new Map([[sourceReference, bytes]]), transfers: [{ ...transfer, target: file }],
    });
  }
  return { read, build, meta, data, metadata, content, files, agent, target, revision, properties, bytes };
}

it('binds a private file read to the actual confirmed card without publishing retrieval evidence', async () => {
  const f = fixture();
  const { snapshot, resolverForCard } = await f.build();
  expect(f.metadata).toHaveBeenCalledTimes(2);
  expect(f.metadata).toHaveBeenCalledWith({ method: 'GET', path: '/files/v3/files/900001', redirect: 'error' });
  expect(f.content).toHaveBeenCalledExactlyOnceWith({
    directory: f.target, id: '900001', revision: f.revision, redirect: 'error',
  });
  const card = snapshot.cardsForArea('CO', 'north').agents[0]!;
  expect(snapshot.readPortrait(card.imageUrl).bytes).toEqual(f.bytes);
  expect(resolverForCard(card.href)({ alias: 'aspen', state: 'CO', area: 'North' }, 'test-v1'))
    .toEqual({ contact: 'private-contact', areaId: 'private-area' });
  expect(JSON.stringify({ snapshot, card })).not.toMatch(/private-|900001|revision-one|files\/v3/);
  const file = await f.read();
  expect(() => JSON.stringify(file)).toThrow('Private portrait evidence');
});

it.each(['', '1/other', 'https://invalid.example/file', '1?x', '1;2'])('rejects invalid references before retrieval %s', async id => {
  const f = fixture();
  f.agent.portrait.reference = id;
  await expect(f.read()).rejects.toThrow('HubSpot portrait unavailable');
  expect(f.metadata).not.toHaveBeenCalled();
});

it.each([
  { id: '900002' }, { revision: 'different' }, { archived: true }, { access: 'PUBLIC' },
  { status: 302 }, { redirected: true }, { verified: false }, { expiresAtMs: 0 },
  { expiresAtMs: undefined }, { size: 0 }, { size: 10485761 }, { provider: 'unknown' },
])('stops before byte retrieval for invalid metadata %j', async change => {
  const f = fixture();
  Object.assign(f.meta, change);
  await expect(f.read()).rejects.toThrow('HubSpot portrait unavailable');
  expect(f.content).not.toHaveBeenCalled();
});

it.each([
  { id: '900002' }, { revision: 'changed' }, { directory: {} }, { redirected: true },
  { status: 307 }, { expiresAtMs: 0 }, { contentType: 'image/png' }, { bytes: undefined },
])('rejects mismatched content evidence %j', async change => {
  const f = fixture();
  Object.assign(f.data, change);
  await expect(f.read()).rejects.toThrow('HubSpot portrait unavailable');
});

it('rejects independent portal or version drift', async () => {
  const f = fixture();
  f.files.directory.portalId = 'different';
  await expect(f.read()).rejects.toThrow();
  expect(f.metadata).not.toHaveBeenCalled();
  const other = fixture();
  other.meta.directory.targetVersion = 'stale';
  await expect(other.read()).rejects.toThrow();
  expect(other.content).not.toHaveBeenCalled();
});

it('rejects changed bytes, mislabeled display paths and a changed post-read revision', async () => {
  const f = fixture();
  f.data.bytes.fill(0);
  await expect(f.read()).rejects.toThrow();
  const g = fixture();
  g.agent.portrait.url = '/images/agents/aspen.jpg';
  await expect(g.read()).rejects.toThrow();
  const h = fixture();
  h.metadata.mockResolvedValueOnce(h.meta).mockResolvedValueOnce({ ...h.meta, revision: 'new' });
  await expect(h.read()).rejects.toThrow();
});

it('preserves builder checks for reused buffers and a different Contact file', async () => {
  const f = fixture();
  f.data.bytes = f.bytes;
  await expect(f.build()).rejects.toThrow(/Independent HubSpot portrait read/);
  const g = fixture();
  g.properties.photo = '900002';
  await expect(g.build()).rejects.toThrow(/directory read/);
});

it('redacts transport details', async () => {
  const f = fixture();
  f.content.mockRejectedValue(new Error('private retrieval location'));
  await expect(f.read()).rejects.toEqual(new Error('HubSpot portrait unavailable'));
});
