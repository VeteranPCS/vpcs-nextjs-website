import { describe, expect, it, vi } from 'vitest';
import { buildDirectorySelection } from '../buildDirectorySelection';
import type { HubSpotReader } from '../buildDirectorySnapshot';
import type { DirectoryApproval } from '../directoryIngest';
import type { SelectionResolver } from '../resolveSelection';

vi.mock('server-only', () => ({}));

const targetVersion = 'sample-version';
const selected = { alias: 'aspen', state: 'CO', area: 'North' };

function fixture() {
  const associations = {
    'agent-to-assignment': { category: 'USER_DEFINED', typeId: 1, label: 'serves' },
    'assignment-to-agent': { category: 'USER_DEFINED', typeId: 2, label: 'assigned' },
    'assignment-to-area': { category: 'USER_DEFINED', typeId: 3, label: 'covers' },
    'area-to-assignment': { category: 'USER_DEFINED', typeId: 4, label: 'coverage' },
  };
  const profile = { alias: 'aspen', displayName: 'Sample Aspen', imageUrl: '/images/agents/aspen.webp',
    firstName: 'Sample', brokerage: null, militaryStatus: '', militaryService: '', bio: '' };
  const contact = 'private-contact';
  const areas = ['North', 'South', 'North'].map((name, i) => ({
    name, state: i === 2 ? 'WY' : 'CO', kind: 'service' as const, id: 'region-' + i,
  }));
  const assignments = areas.map(({ id, state }, i) => ({
    id: 'link-' + i, areaId: id, state, contact, eligible: true, status: 'active' as const, role: 'agent' as const, score: 8,
  }));
  const approval: DirectoryApproval = {
    target: { environment: 'dev-test', portalId: 'sample-portal', targetVersion },
    inventory: { targetVersion, agents: [{
      contact, canonicalKey: 'private-key', alias: 'aspen', displayName: 'Sample Aspen',
      portrait: { reference: 'private-photo', url: profile.imageUrl,
        sha256: '86be52bdb7547413cafb3ed175a806a798c65de98b40849e0b974c47d187de65' },
      coverage: areas.map(({ state, name }, tieOrder) => ({
        state, area: name, score: 8, previousPosition: null, tieOrder,
      })),
    }] },
    portraits: new Map([['private-photo', Buffer.from('UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==', 'base64')]]),
    coverageInventory: { targetVersion, areas, assignments },
    publication: { targetVersion, areas: [] },
    profiles: { targetVersion, profiles: [profile], privateKeys: [contact] },
    associations,
    fields: {
      contacts: { active: 'live', eligible: 'listed', agent: 'agent', administrative: 'staff', canonicalKey: 'key',
        alias: 'slug', displayName: 'name', reference: 'photo', firstName: 'first', brokerage: 'company',
        militaryService: 'service', militaryStatus: 'status', bio: 'about' },
      areas: { active: 'live', name: 'title', state: 'region', kind: 'type' },
      assignments: { active: 'live', eligible: 'listed', role: 'role', score: 'points', state: 'region' },
    },
  };
  const states = ['CO', 'CO', 'WY'];
  const rows = {
    contacts: [{ id: 'private-contact', archived: false, properties: {
      live: 'true', listed: 'true', agent: 'true', staff: 'false', key: 'private-key', slug: 'aspen',
      name: 'Sample Aspen', photo: 'private-photo', first: 'Sample', company: null, status: '', service: '', about: '',
    } }],
    areas: states.map((region, i) => ({ id: 'region-' + i, archived: false,
      properties: { title: i === 1 ? 'South' : 'North', region, live: 'true', type: 'service' } })),
    assignments: states.map((region, i) => ({ id: 'link-' + i, archived: false,
      properties: { points: '8', region, live: 'true', listed: 'true', role: 'agent' } })),
  };
  const read: HubSpotReader = async request => {
    const page = { source: request, provider: 'hubspot' as const, verified: true, current: true, completePage: true };
    if (request.kind !== 'associations') return { ...page, results: rows[request.kind] };
    const { direction, from } = request;
    const ids = {
      'agent-to-assignment': ['link-0', 'link-1', 'link-2'],
      'assignment-to-agent': ['private-contact'],
      'assignment-to-area': [from.replace('link-', 'region-')],
      'area-to-assignment': [from.replace('region-', 'link-')],
    }[direction];
    return { ...page, results: ids.map(toObjectId => ({ toObjectId, associationTypes: [associations[direction]] })) };
  };
  return { approval, read: vi.fn(read), rows };
}

describe('private directory selection', () => {
  it('binds the displayed choice to the exact validated service Area without another read', async () => {
    const { approval, read } = fixture();
    const pending = buildDirectorySelection(approval, read);
    approval.inventory.agents[0]!.contact = 'substitution';
    approval.coverageInventory.areas[0]!.id = 'substitution';
    const built = await pending;
    expect(read.mock.calls.filter(([request]) => request.kind === 'contacts')).toHaveLength(1);
    read.mockClear();
    for (const [state, area, areaId] of [['CO', 'North', 'region-0'], ['CO', 'South', 'region-1'],
      ['WY', 'North', 'region-2']] as const) {
      const card = built.snapshot.cardsForArea(state, area.toLowerCase()).agents[0]!;
      const display = built.snapshot.confirmAgentCard(card.href, { alias: 'aspen', state, area }, targetVersion);
      const resolve: SelectionResolver = built.resolverForCard(card.href);
      const binding = resolve({ alias: display.alias, state: display.state, area: display.area }, targetVersion);
      expect(binding).toStrictEqual({ contact: 'private-contact', areaId });
      expect(() => JSON.stringify(binding)).toThrow(/Private/);
      expect(JSON.stringify({ built, display, card })).not.toMatch(/private-|region-|link-|substitution/);
    }
    expect(read).not.toHaveBeenCalled();
  });

  it('keeps the verified target private and distinct even for identical cards and local keys', async () => {
    const a = fixture();
    const b = fixture();
    b.approval.target.portalId = 'other-portal';
    const pending = buildDirectorySelection(a.approval, a.read);
    Object.assign(a.approval.target, { portalId: 'other-portal', environment: 'changed', targetVersion: 'stale' });
    const first = await pending;
    const second = await buildDirectorySelection(b.approval, b.read);
    const card = first.snapshot.cardsForArea('CO', 'north').agents[0]!;
    const resolve = first.resolverForCard(card.href);
    const other = second.resolverForCard(card.href);
    expect(resolve(selected, targetVersion)).toStrictEqual(other(selected, targetVersion));

    expect(resolve.matchesTarget('dev-test', 'sample-portal', targetVersion)).toBe(true);
    expect(other.matchesTarget('dev-test', 'other-portal', targetVersion)).toBe(true);
    expect(other.matchesTarget('dev-test', 'sample-portal', targetVersion)).toBe(false);
    expect(resolve.matchesTarget('dev-test', 'other-portal', targetVersion)).toBe(false);
    expect(resolve.matchesTarget('production', 'sample-portal', targetVersion)).toBe(false);
    expect(resolve.matchesTarget('dev-test', 'sample-portal', 'stale')).toBe(false);
    expect(resolve.matchesTarget('dev-test', 'Sample-Portal', targetVersion)).toBe(false);
    expect(resolve.matchesTarget('dev-test', 'sample-portal ', targetVersion)).toBe(false);
    expect(resolve.matchesTarget('dev-test', { toString: () => 'sample-portal' } as never, targetVersion)).toBe(false);
    expect(Object.getOwnPropertyDescriptor(resolve, 'matchesTarget')).toMatchObject({
      enumerable: false, writable: false, configurable: false,
    });
    expect(JSON.stringify({ first, second, card, ...resolve })).not.toMatch(/sample-portal|other-portal|matchesTarget/);
  });

  it('rejects stale versions, missing selections and even another valid Area on the wrong link', async () => {
    const { approval, read } = fixture();
    const { snapshot, resolverForCard } = await buildDirectorySelection(approval, read);
    const href = snapshot.cardsForArea('CO', 'north').agents[0]!.href;
    const resolve = resolverForCard(href);
    expect(() => resolve(selected, 'stale')).toThrow(/Stale/);
    expect(() => resolve(undefined as never, targetVersion)).toThrow();
    for (const change of [{ area: 'South' }, { state: 'WY' }, { alias: 'missing' }, { contact: 'other' }]) {
      expect(() => resolve({ ...selected, ...change }, targetVersion)).toThrow();
    }
    expect(() => resolverForCard('')(selected, targetVersion)).toThrow();
  });

  it('never returns a resolver when eligibility is withdrawn', async () => {
    const { approval, read, rows } = fixture();
    rows.contacts[0]!.properties.listed = 'false';
    await expect(buildDirectorySelection(approval, read)).rejects.toThrow();
  });
});
