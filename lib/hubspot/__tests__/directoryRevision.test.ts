import { createHash } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import type { HubSpotReader } from '../buildDirectorySnapshot';
import { buildDirectoryRevision } from '../directoryRevision';
import type { DirectoryApproval } from '../directoryIngest';

vi.mock('server-only', () => ({}));

function fixture(targetVersion: string, count: number, fault?: 'partial' | 'file' | 'contact') {
  const areas = ['North', 'South', 'West'].slice(0, count).map((name, i) => ({
    id: 'private-area-' + i, name, state: i === 2 ? 'WY' : 'CO', kind: 'service' as const,
  }));
  const target = { environment: 'dev-test', portalId: 'private-portal', targetVersion } as const;
  const contact = 'private-contact';
  const canonicalKey = 'private-key';
  const reference = 'private-file';
  const sourceReference = 'private-original';
  const bytes = Buffer.from('UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==', 'base64');
  const sha256 = '86be52bdb7547413cafb3ed175a806a798c65de98b40849e0b974c47d187de65';
  const approved = { contact, canonicalKey, sourceReference, portrait: { reference, sha256 } };
  const profile = 'agent-slice';
  const manifestJson = JSON.stringify({ complete: true, profiles: [{ profile, targetVersion, agents: [approved] }] });
  const pin = { target: { ...target }, profile, manifestSha256: createHash('sha256').update(manifestJson).digest('hex') };
  const transfer = {
    profile, targetVersion, contact, canonicalKey, sourceReference, role: 'agent' as const,
    transferred: Buffer.from(bytes), target: {
      provider: 'hubspot' as const, directory: { ...target }, reference, verified: true, bytes: Buffer.from(bytes),
    },
  };
  const evidence = { manifestJson, sources: new Map([[sourceReference, bytes]]), transfers: [transfer] };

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

  if (fault === 'file') transfer.target.reference = 'other-file';
  if (fault === 'contact') properties.photo = 'other-file';
  const observed = [['North', 'CO'], ['South', 'CO'], ['West', 'WY']].slice(0, count);
  const rows = {
    contacts: [{ id: contact, archived: false, properties }],
    areas: observed.map(([title, region], i) => ({ id: 'private-area-' + i, archived: false,
      properties: { title: title!, region: region!, live: 'true', type: 'service' } })),
    assignments: observed.map(([, region], i) => ({ id: 'private-link-' + i, archived: false,
      properties: { points: '8', region: region!, live: 'true', listed: 'true', role: 'agent' } })),
  };
  const reader: HubSpotReader = async request => {
    const page = { source: request, provider: 'hubspot' as const, verified: true, current: true,
      completePage: !(fault === 'partial' && request.kind === 'assignments') };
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
  return { complete: true, lenders: { byState: {}, staffFlags: [] },
    build: [approval, reader, pin, evidence] } satisfies Parameters<typeof buildDirectoryRevision>[0];
}

it('withdraws one of three Areas and refreshes both former and retained states', async () => {
  const prior = await buildDirectoryRevision(fixture('first', 3));
  const { artifact, changes } = await prior.advance(fixture('second', 2));
  expect(changes).toEqual({ profileScope: 'full', agentStatePaths: ['/colorado', '/wyoming'],
    lenderStatePaths: [], rolePaths: ['/agents'] });
  expect(Object.keys(artifact.snapshot.agents.directory)).toEqual(['CO']);
  expect(Object.keys(artifact.snapshot.agents.directory.CO!).sort()).toEqual(['North', 'South']);
  for (const [index, area] of ['North', 'South', 'West'].entries()) {
    const state = area === 'West' ? 'WY' : 'CO';
    const choice = { alias: 'aspen', state, area };
    const slug = area.toLowerCase();
    const card = prior.snapshot.cardsForArea(state, slug).agents[0]!;
    const binding = { contact: 'private-contact', areaId: 'private-area-' + index };
    const original = prior.resolverForCard(card.href);
    expect(original(choice, 'first')).toEqual(binding);
    expect(() => original(choice, 'second')).toThrow();
    const resolve = artifact.resolverForCard(card.href);
    if (state === 'WY') {
      expect(() => artifact.snapshot.cardsForArea(state, slug)).toThrow();
      expect(() => resolve(choice, 'second')).toThrow();
    } else {
      expect(artifact.snapshot.cardsForArea(state, slug).agents).toEqual([card]);
      expect(resolve(choice, 'second')).toEqual(binding);
      expect(artifact.snapshot.readPortrait(card.imageUrl).reference).toBe('private-file');
    }
  }
  expect(JSON.stringify(artifact)).not.toContain('private-');
  const repeat = await artifact.advance(fixture('third', 2));
  expect(repeat.changes.agentStatePaths).toEqual([]);
});

it.each(['partial', 'file', 'contact'] as const)('retains the prior artifact on %s failure', async fault => {
  let active = await buildDirectoryRevision(fixture('first', 3));
  const retained = active;
  const replace = async () => { active = (await active.advance(fixture('second', 2, fault))).artifact; };
  await expect(replace()).rejects.toThrow(fault === 'file' ? /transfer binding/ : /directory read/);
  expect(active).toBe(retained);
  const card = active.snapshot.cardsForArea('WY', 'west').agents[0]!;
  expect(active.resolverForCard(card.href)({ alias: 'aspen', state: 'WY', area: 'West' }, 'first'))
    .toEqual({ contact: 'private-contact', areaId: 'private-area-2' });
});
