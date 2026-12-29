import { createHash } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import type { HubSpotReader } from '../buildDirectorySnapshot';
import { buildStateDirectoryArtifact, type StatePublication } from '../buildStateDirectoryArtifact';
import { readHubSpotPortrait } from '../hubspotPortraitReader';
import type { DirectoryApproval } from '../directoryIngest';

vi.mock('server-only', () => ({}));

function fixture(count = 3, partial = false) {
  const targetVersion = 'test-v1';
  const areas = ['North', 'South', 'West Hills', 'East'].slice(0, count).map((name, i) => ({
    id: 'private-area-' + i, name, state: i === 3 ? 'WY' : 'CO', kind: 'service' as const,
  }));
  const target = { environment: 'dev-test', portalId: 'private-portal', targetVersion } as const;
  const contact = 'private-contact';
  const canonicalKey = 'private-key';
  const reference = '990001';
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
    coverage: areas.map(({ state, name }, tieOrder) => ({
      state, area: name, score: 8, previousPosition: 0, tieOrder,
    })) };
  const approval: Omit<DirectoryApproval, 'portraits'> = {
    target: { ...target }, inventory: { targetVersion, agents: [agent] },
    publication: { targetVersion, areas: [] },
    coverageInventory: { targetVersion,
      areas, assignments: areas.map(({ id, state }, i) => ({
        id: 'private-link-' + i, contact, areaId: id, state, eligible: true, status: 'active', role: 'agent', score: 8,
      })) },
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

  const observed = [['North', 'CO'], ['South', 'CO'], ['West Hills', 'CO'], ['East', 'WY']].slice(0, count);
  const rows = {
    contacts: [{ id: contact, archived: false, properties }],
    areas: observed.map(([title, region], i) => ({ id: 'private-area-' + i, archived: false,
      properties: { title: title!, region: region!, live: 'true', type: 'service' } })),
    assignments: observed.map(([, region], i) => ({ id: 'private-link-' + i, archived: false,
      properties: { points: '8', region: region!, live: 'true', listed: 'true', role: 'agent' } })),
  };
  const reader: HubSpotReader = async request => {
    const page = { source: request, provider: 'hubspot' as const, verified: true, current: true,
      completePage: !(partial && request.kind === 'assignments') };
    if (request.kind !== 'associations') return { ...page, results: rows[request.kind] };
    const ids = {
      'agent-to-assignment': rows.assignments.map(row => row.id),
      'assignment-to-agent': [contact],
      'assignment-to-area': [request.from.replace('link', 'area')],
      'area-to-assignment': [request.from.replace('area', 'link')],
    }[request.direction];
    return { ...page, results: ids.map(toObjectId => ({
      toObjectId, associationTypes: [associations[request.direction]],
    })) };
  };
  const publication: StatePublication = { state: 'CO', pin: structuredClone(pin),
    portraits: [{ alias, contact, reference, sha256, url, publish: true }] };
  const receipt = { provider: 'hubspot' as const, directory: target, id: reference, revision: 'first',
    status: 200, redirected: false, verified: true, expiresAtMs: Date.now() + 60000 };
  const content = Buffer.from(bytes);
  async function build() {
    const file = await readHubSpotPortrait(target, agent.portrait, receipt.revision, {
      directory: target,
      metadata: async () => ({ ...receipt, access: 'PRIVATE', archived: false, size: bytes.length }),
      content: async () => ({ ...receipt, contentType: 'image/webp', bytes: content }),
    });
    return buildStateDirectoryArtifact([approval, reader, pin, {
      manifestJson, sources: new Map([[sourceReference, bytes]]), transfers: [{ ...transfer, target: file }],
    }], publication);
  }
  return { build, publication, content, bytes, properties, approval };
}

it('projects immutable public choices and keeps each confirmed Area bound to the verified portrait owner', async () => {
  const f = fixture();
  const artifact = await f.build();
  const { publicData } = artifact;
  expect(publicData.agentCount).toBe(1);
  expect(publicData.areas.map(row => row.area.key)).toEqual(['north', 'south', 'west-hills']);
  expect(Object.isFrozen(publicData.areas)).toBe(true);
  expect(JSON.stringify(publicData)).not.toMatch(/private-|990001|test-v1|agent-slice|sha256|bytes|reference/);
  for (const [index, group] of publicData.areas.entries()) {
    const { area, cards } = group;
    const card = cards[0]!;
    expect(cards).toHaveLength(1);
    expect([area, cards, card, card.choice].every(Object.isFrozen)).toBe(true);
    expect(card.choice).toStrictEqual({ alias: 'aspen', displayName: 'Sample Aspen', area });
    expect(card.imageUrl).toBe('/images/agents/aspen.webp');
    expect(card.href).toBe('/contact-agent?form=agent&agent=aspen&state=colorado&area=' + area.key);
    const resolve = artifact.resolverForCard(card.href);
    const choice = { alias: card.choice.alias, state: area.state, area: area.name };
    expect(resolve(choice, 'test-v1')).toEqual({ contact: 'private-contact', areaId: 'private-area-' + index });
    expect(() => resolve(choice, 'old')).toThrow();
    expect(() => resolve({ ...choice, area: 'Elsewhere' }, 'test-v1')).toThrow();
    artifact.readAsset(card.imageUrl).fill(0);
    expect(artifact.readAsset(card.imageUrl)).toEqual(f.bytes);
  }
  expect(() => artifact.readAsset('990001')).toThrow();
});

it('rejects another state and withdrawn links even for the same approved portrait', async () => {
  const current = await fixture(4).build();
  expect(current.publicData.areas).toHaveLength(3);
  expect(() => current.resolverForCard('/contact-agent?form=agent&agent=aspen&state=wyoming&area=east')).toThrow();
  const reduced = await fixture(2).build();
  expect(() => reduced.resolverForCard(current.publicData.areas[2]!.cards[0]!.href)).toThrow();
});

it.each([
  { publish: false }, { publish: undefined }, { alias: 'other' }, { contact: 'other' },
  { reference: 'different' }, { sha256: 'different' }, { url: '/images/agents/other.webp' },
])('requires exact independent portrait permission %j', async change => {
  const f = fixture();
  Object.assign(f.publication.portraits[0]!, change);
  await expect(f.build()).rejects.toThrow(/publication/);
});

it('rejects absent, stale or accessor-backed permission', async () => {
  const f = fixture();
  f.publication.portraits = [];
  await expect(f.build()).rejects.toThrow();
  const stale = fixture();
  stale.publication.pin.target.targetVersion = 'old';
  await expect(stale.build()).rejects.toThrow();
  const unstable = fixture();
  const get = vi.fn(() => true);
  Object.defineProperty(unstable.publication.portraits[0], 'publish', { get });
  await expect(unstable.build()).rejects.toThrow();
  expect(get).not.toHaveBeenCalled();
});

it('holds incomplete reads, drifted content, wrong ownership and generated private slug collisions', async () => {
  await expect(fixture(3, true).build()).rejects.toThrow();
  const corrupt = fixture();
  corrupt.content.fill(0);
  await expect(corrupt.build()).rejects.toThrow();
  const wrong = fixture();
  wrong.properties.photo = 'other';
  await expect(wrong.build()).rejects.toThrow();
  const collision = fixture();
  collision.approval.profiles.privateKeys = ['west-hills'];
  await expect(collision.build()).rejects.toThrow(/publication/);
});
