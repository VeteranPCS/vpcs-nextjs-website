import { describe, expect, it, vi } from 'vitest';
import { SITE_URL } from '@/lib/siteUrl';
import { buildAgentItemList } from '@/lib/structured-data';
import { buildStateAgentList } from '../stateAgentList';

const aspen = { alias: 'aspen', displayName: 'Sample Agent', imageUrl: '/images/agents/aspen.webp' };
const birch = { alias: 'birch', displayName: 'Sample Agent', imageUrl: '/images/agents/birch.png' };
const cedar = { alias: 'cedar', displayName: 'Other Agent', imageUrl: '/images/agents/cedar.jpg' };
const snapshot = {
  directory: {
    CO: { North: [birch, aspen], South: [{ ...aspen, extra: 'omit' }] },
    WY: { North: [cedar, aspen] },
  },
  matchingAreas: [
    { state: 'CO', area: 'North', action: 'request-human-match' as const },
    { state: 'DC', area: 'Central', action: 'request-human-match' as const },
  ],
};

describe('buildStateAgentList', () => {
  it.each(['', '/'])('uses one state canonical for list and People with origin suffix %j', async suffix => {
    const origin = 'https://directory.example.invalid';
    vi.stubEnv('NEXT_PUBLIC_API_BASE_URL', origin + suffix);
    vi.resetModules();
    try {
      const { buildStateAgentList: project } = await import('../stateAgentList');
      const { SITE_URL: base } = await import('@/lib/siteUrl');
      const canonical = base + '/colorado';
      expect(canonical).toBe(origin + '/colorado');
      const { itemList } = project(snapshot, 'CO');
      expect(itemList['@id']).toBe(canonical + '#agents');
      expect(itemList.itemListElement.map(row => row.item['@id']))
        .toEqual([canonical + '#agent-aspen', canonical + '#agent-birch']);
      expect(project(snapshot, 'DC').itemList['@id']).toBe(origin + '/washington-dc#agents');
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  it('counts aliases once, retains equal names and leaves ranked Area choices intact', () => {
    const before = structuredClone(snapshot);
    const result = buildStateAgentList(snapshot, 'CO');
    expect(result).toStrictEqual({
      agentCount: 2,
      itemList: {
        '@context': 'https://schema.org', '@type': 'ItemList',
        '@id': SITE_URL + '/colorado#agents', name: 'Veteran Real Estate Agents', numberOfItems: 2,
        itemListElement: [aspen, birch].map((row, index) => ({
          '@type': 'ListItem', position: index + 1,
          item: {
            '@type': 'Person', '@id': SITE_URL + '/colorado#agent-' + row.alias,
            name: row.displayName, jobTitle: 'Real Estate Agent', image: SITE_URL + row.imageUrl,
            memberOf: { '@type': 'Organization', name: 'VeteranPCS', url: SITE_URL },
          },
        })),
      },
    });
    expect(snapshot).toStrictEqual(before);
    const shuffled = { ...snapshot, directory: { CO: { South: [aspen], North: [aspen, birch] } } };
    expect(buildStateAgentList(shuffled, 'CO')).toStrictEqual(result);
    expect(buildStateAgentList(snapshot, 'WY').itemList.itemListElement.map(row => row.item['@id']))
      .toEqual([SITE_URL + '/wyoming#agent-aspen', SITE_URL + '/wyoming#agent-cedar']);
  });

  it.each([{ displayName: 'Different Agent' }, { imageUrl: cedar.imageUrl }])(
    'rejects conflicting repeated aliases %j', change => {
      const directory = { CO: { North: [aspen], South: [{ ...aspen, ...change }] } };
      expect(() => buildStateAgentList({ ...snapshot, directory }, 'CO')).toThrow(/Conflicting/);
    },
  );

  it('adds only verified brokerage and bio to each statewide Person', () => {
    const targetVersion = 'sample';
    const profiles = [aspen, birch, cedar].map(agent => ({
      ...agent, firstName: 'Sample', militaryStatus: null, militaryService: '',
      brokerage: agent === aspen ? 'Local' : null, bio: agent === aspen ? 'Approved text' : '',
    }));
    const evidence = {
      targetVersion, expected: { targetVersion, privateKeys: ['private-key'], profiles },
      observed: { targetVersion, profiles: profiles.map(row => ({
        ...row, current: true, verified: true, role: 'agent' as const,
      })) },
    };
    const base = buildStateAgentList(snapshot, 'CO');
    const full = buildStateAgentList(snapshot, 'CO', evidence);
    expect(base).not.toHaveProperty('profileScope');
    expect(full.profileScope).toBe('full');
    expect(full.agentCount).toBe(2);
    const [first, second] = base.itemList.itemListElement;
    expect(full.itemList.itemListElement.map(row => row.item)).toStrictEqual([
      { ...first?.item, worksFor: { '@type': 'Organization', name: 'Local' }, description: 'Approved text' },
      { ...second?.item, description: '' },
    ]);
    evidence.observed.profiles.pop();
    expect(() => buildStateAgentList(snapshot, 'CO', evidence)).toThrow();
  });

  it('requires positive matching evidence for a state with no service listings', () => {
    expect(buildStateAgentList(snapshot, 'DC')).toStrictEqual({
      agentCount: 0,
      itemList: { ...buildAgentItemList('washington-dc', []), '@id': SITE_URL + '/washington-dc#agents' },
    });
    expect(() => buildStateAgentList(snapshot, 'UT')).toThrow(/Missing/);
    expect(() => buildStateAgentList({ ...snapshot, directory: { CO: {} } }, 'CO')).toThrow(/Empty/);
    expect(() => buildStateAgentList({ ...snapshot, directory: { CO: { North: [] } } }, 'CO')).toThrow(/Empty/);
  });

  it.each(['co', 'colorado', 'CO ', 'ZZ', 'CO#agent-other'])('requires a canonical code %s', state => {
    expect(() => buildStateAgentList(snapshot, state)).toThrow(/Invalid/);
  });
});
