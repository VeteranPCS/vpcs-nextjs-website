import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { buildDirectorySnapshot, type HubSpotReader } from '../buildDirectorySnapshot';
import type { DirectoryApproval } from '../directoryIngest';
import { findAreaChoices } from '../areaFinder';

vi.mock('server-only', () => ({}));
vi.mock('@/services/stateService', () => { throw new Error('Unexpected legacy state dependency'); });
vi.mock('@/services/salesForceTokenService', () => { throw new Error('Unexpected legacy token dependency'); });

const targetVersion = 'sample-v1';
const associations = {
  'agent-to-assignment': { typeId: 1, category: 'USER_DEFINED', label: 'serves' },
  'assignment-to-agent': { typeId: 2, category: 'USER_DEFINED', label: 'assigned' },
  'assignment-to-area': { typeId: 3, category: 'USER_DEFINED', label: 'covers' },
  'area-to-assignment': { typeId: 4, category: 'USER_DEFINED', label: 'coverage' },
};

function fixture() {
  const portraits = new Map([
    ['asset-1', Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')],
    ['asset-2', Buffer.from('UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==', 'base64')],
  ]);
  const areas = ['North Hills', 'South'].map((name, i) => ({
    id: String(201 + i), state: 'CO', name, kind: 'service' as const,
  }));
  const agents = Array.from(portraits, ([reference, bytes], i) => ({
    contact: String(101 + i), canonicalKey: 'key-' + i, alias: i ? 'birch' : 'aspen',
    displayName: i ? 'Sample Birch' : 'Sample Aspen',
    portrait: { reference, sha256: createHash('sha256').update(bytes).digest('hex'),
      url: i ? '/images/agents/birch.webp' : '/images/agents/aspen.png' },
    coverage: areas.map(({ name }, j) => ({
      state: 'CO', area: name, score: i === j ? 7 : 9, previousPosition: null, tieOrder: i * 2 + j,
    })),
  }));
  const assignments = agents.flatMap(({ contact, coverage }, i) => coverage.map(({ score }, j) => ({
    id: String(301 + i * 2 + j), contact, areaId: String(201 + j), score,
    state: 'CO', role: 'agent' as const, status: 'active' as const, eligible: true,
  })));
  // Only Birch serves the identically named Area across the state line.
  areas.push({ id: '203', state: 'WY', name: 'North Hills', kind: 'service' });
  agents[1]!.coverage.push({ state: 'WY', area: 'North Hills', score: 6, previousPosition: null, tieOrder: 5 });
  assignments.push({ id: '305', areaId: '203', contact: '102', state: 'WY', score: 6,
    role: 'agent', status: 'active', eligible: true });
  const approval: DirectoryApproval = {
    target: { environment: 'dev-test', portalId: 'sample-portal', targetVersion },
    inventory: { targetVersion, agents }, coverageInventory: { targetVersion, areas, assignments },
    publication: { targetVersion, areas: [{ ...areas[0]!, purpose: 'human-matching',
      published: true, current: true, verified: true }] },
    portraits, associations,
    profiles: { targetVersion, privateKeys: ['101', '102'], profiles: agents.map(({ alias, displayName, portrait }) => ({
      alias, displayName, imageUrl: portrait.url, firstName: 'Sample', brokerage: null,
      militaryStatus: '', militaryService: '', bio: 'Approved bio',
    })) },
    fields: {
      contacts: { active: 'live', eligible: 'listed', agent: 'agent', administrative: 'staff', canonicalKey: 'key',
        alias: 'slug', displayName: 'name', reference: 'photo', firstName: 'first', brokerage: 'company',
        militaryService: 'service', militaryStatus: 'status', bio: 'about' },
      areas: { active: 'live', name: 'title', state: 'region', kind: 'type' },
      assignments: { active: 'live', eligible: 'listed', role: 'role', score: 'points', state: 'region' },
    },
  };
  const rows = {
    contacts: ['Aspen', 'Birch'].map((name, i) => ({
      id: String(101 + i), archived: false, properties: {
        live: 'true', listed: 'true', agent: 'true', staff: 'false', key: 'key-' + i, slug: name.toLowerCase(),
        name: 'Sample ' + name, photo: 'asset-' + (i + 1), first: 'Sample', company: null, status: '',
        service: '', about: 'Approved bio', internal: 'omit',
      },
    })).reverse(),
    areas: ['North Hills', 'South'].map((title, i) => ({
      id: String(201 + i), archived: false, properties: { title, region: 'CO', live: 'true', type: 'service' },
    })),
    assignments: ['7', '9', '9', '7'].map((points, i) => ({
      id: String(301 + i), archived: false,
      properties: { points, region: 'CO', live: 'true', listed: 'true', role: 'agent' },
    })),
  };
  rows.areas.push({ id: '203', archived: false,
    properties: { title: 'North Hills', region: 'WY', live: 'true', type: 'service' } });
  rows.assignments.push({ id: '305', archived: false,
    properties: { points: '6', region: 'WY', live: 'true', listed: 'true', role: 'agent' } });
  const read: HubSpotReader = async request => {
    const page = { source: request, provider: 'hubspot' as const, verified: true, current: true, completePage: true };
    if (request.kind !== 'associations') return { ...page, results: rows[request.kind] };
    const { from, direction } = request;
    const links = assignments.flatMap(({ contact, id, areaId }) => ({
      'agent-to-assignment': contact === from ? [id] : [],
      'assignment-to-agent': id === from ? [contact] : [],
      'assignment-to-area': id === from ? [areaId] : [],
      'area-to-assignment': areaId === from ? [id] : [],
    })[direction]);
    return { ...page, results: links.map(toObjectId => ({ toObjectId, associationTypes: [associations[direction]] })) };
  };
  return { approval, read, rows, portraits };
}

describe('buildDirectorySnapshot', () => {
  it('preserves Area-specific ranks, matching and deduplicated statewide profiles without further reads', async () => {
    const { approval, read } = fixture();
    const reader = vi.fn(read);
    const result = await buildDirectorySnapshot(approval, reader);
    reader.mockClear();
    const north = findAreaChoices(result.agents, 'colorado', 'north-hills');
    expect(north.agents.map(row => row.alias)).toEqual(['birch', 'aspen']);
    expect(north.matching?.action).toBe('request-human-match');
    expect(findAreaChoices(result.agents, 'CO', 'south').agents.map(row => row.alias)).toEqual(['aspen', 'birch']);
    expect(result.stateLists.CO).toMatchObject({ agentCount: 2, profileScope: 'full' });
    expect(result.stateLists.CO?.itemList.itemListElement[0]?.item.description).toBe('Approved bio');
    expect(JSON.stringify(result)).not.toMatch(/asset-|sample-portal|key-|omit|salesforce/i);
    expect(reader).not.toHaveBeenCalled();
  });

  it('pins the exact approved reference and bytes despite source or consumer mutations', async () => {
    const { approval, read, portraits } = fixture();
    const original = Buffer.from(portraits.get('asset-1')!);
    const pending = buildDirectorySnapshot(approval, read);
    portraits.get('asset-1')!.fill(0);
    const result = await pending;
    const url = '/images/agents/aspen.png';
    result.readPortrait(url).bytes.fill(0);
    expect(result.readPortrait(url)).toEqual({
      reference: 'asset-1', bytes: original, sha256: createHash('sha256').update(original).digest('hex'),
    });
    expect(() => result.readPortrait('/images/agents/unknown.png')).toThrow();
    expect(Object.isFrozen(result.agents.directory.CO?.South)).toBe(true);
  });

  it('retains the previous artifact when the source, roster, profile or portrait fails', async () => {
    const { approval, read, rows, portraits } = fixture();
    const prior = await buildDirectorySnapshot(approval, read);
    let active = prior;
    const replace = async (reader: HubSpotReader) => { active = await buildDirectorySnapshot(approval, reader); };
    await expect(replace(async request => ({ ...await read(request), provider: 'other' as never }))).rejects.toThrow();
    await expect(replace(async () => { throw new Error('Read failed'); })).rejects.toThrow();
    const removed = rows.contacts.pop()!;
    await expect(replace(read)).rejects.toThrow();
    rows.contacts.push(removed);
    removed.properties.about = 'Unapproved';
    await expect(replace(read)).rejects.toThrow();
    removed.properties.about = 'Approved bio';
    portraits.get('asset-2')!.fill(0);
    await expect(replace(read)).rejects.toThrow();
    expect(active).toBe(prior);
    expect(active.readPortrait('/images/agents/birch.webp').bytes.toString('ascii', 0, 4)).toBe('RIFF');
  });
});

describe('snapshot Agent cards', () => {
  it('binds a deliberate second choice and the same Agent in another Area to the verified photo', async () => {
    const { approval, read, portraits } = fixture();
    const snapshot = await buildDirectorySnapshot(approval, read);
    const north = snapshot.cardsForArea('colorado', 'north-hills');
    const south = snapshot.cardsForArea('CO', 'south');
    expect(north.agents.map(row => row.alias)).toEqual(['birch', 'aspen']);
    expect(south.agents.map(row => row.alias)).toEqual(['aspen', 'birch']);
    expect(north.matching).toStrictEqual({ state: 'CO', area: 'North Hills', action: 'request-human-match' });
    for (const [card, area, slug] of [
      [north.agents[1]!, 'North Hills', 'north-hills'], [south.agents[0]!, 'South', 'south'],
    ] as const) {
      const confirmation = { alias: 'aspen', state: 'CO', area };
      const href = '/contact-agent?form=agent&agent=aspen&state=colorado&area=' + slug;
      const display = { ...confirmation, displayName: 'Sample Aspen', imageUrl: '/images/agents/aspen.png' };
      expect(card).toStrictEqual({ ...display, href });
      expect(snapshot.confirmAgentCard(href, confirmation, targetVersion)).toStrictEqual(display);
      expect(snapshot.readPortrait(card.imageUrl).bytes).toEqual(portraits.get('asset-1'));
      card.imageUrl = north.agents[0]!.imageUrl;
      expect(snapshot.confirmAgentCard(href, confirmation, targetVersion)).toStrictEqual(display);
    }
    const selected = { alias: 'aspen', state: 'CO', area: 'North Hills' };
    expect(() => snapshot.confirmAgentCard(north.agents[0]!.href, selected, targetVersion)).toThrow();
    expect(() => snapshot.confirmAgentCard(south.agents[0]!.href, selected, targetVersion)).toThrow();
    expect(() => snapshot.confirmAgentCard(north.agents[1]!.href, selected, 'old')).toThrow(/Stale/);
  });

  it('isolates identically named Areas and refuses an unavailable Agent or altered state', async () => {
    const { approval, read, portraits, rows } = fixture();
    const snapshot = await buildDirectorySnapshot(approval, read);
    const wy = snapshot.cardsForArea('wyoming', 'north-hills');
    expect(wy.matching).toBeNull();
    expect(wy.agents.map(row => row.alias)).toEqual(['birch']);
    const link = wy.agents[0]!.href;
    const selected = { alias: 'birch', state: 'WY', area: 'North Hills' };
    const outcome = snapshot.confirmAgentCard(link, selected, targetVersion);
    expect(outcome).toStrictEqual({ ...selected, displayName: 'Sample Birch', imageUrl: '/images/agents/birch.webp' });
    expect(snapshot.readPortrait(outcome.imageUrl).bytes).toEqual(portraits.get('asset-2'));
    expect(() => snapshot.confirmAgentCard(link.replace('wyoming', 'colorado'), selected, targetVersion)).toThrow();
    expect(() => snapshot.confirmAgentCard(link.replace('birch', 'aspen'),
      { ...selected, alias: 'aspen' }, targetVersion)).toThrow();
    rows.contacts[0]!.properties.listed = 'false';
    await expect(buildDirectorySnapshot(approval, read)).rejects.toThrow();
  });
});
