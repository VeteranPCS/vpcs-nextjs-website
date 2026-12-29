import { describe, expect, it } from 'vitest';
import { directoryChanges, type DirectorySnapshot } from '../directoryChanges';

const aspen = { alias: 'aspen', displayName: 'Sample Aspen', imageUrl: '/images/agents/aspen.png' };
const birch = { alias: 'birch', displayName: 'Sample Birch', imageUrl: '/images/agents/birch.png' };
const lender = {
  alias: 'cedar', displayName: 'Sample Cedar', firstName: 'Sample', brokerage: 'Sample',
  bio: '', militaryStatus: '', militaryService: '', individualNmls: '123', companyNmls: null,
  imageUrl: '/images/lenders/cedar.webp',
};
const other = { ...lender, alias: 'elm', displayName: 'Sample Elm', imageUrl: '/images/lenders/elm.webp' };
const match = { state: 'DC', area: 'Central', action: 'request-human-match' } as const;

function fixture(): DirectorySnapshot {
  return structuredClone({
    complete: true,
    agents: { directory: { CO: { North: [aspen, birch], South: [aspen] }, WY: { East: [aspen] } },
      matchingAreas: [match] },
    lenders: { byState: { CO: [lender, other], WY: [other] }, staffFlags: [] },
  });
}

const none = { agentStatePaths: [], lenderStatePaths: [], rolePaths: [] };

describe('directoryChanges', () => {
  function detailed(change: Partial<typeof details> = {}) {
    const base = fixture();
    const profiles = [aspen, birch].map(agent => ({
      ...agent, ...details, ...(agent.alias === 'aspen' ? change : {}),
    }));
    return {
      ...base,
      agentProfiles: {
        targetVersion: 'sample', expected: { targetVersion: 'sample', profiles, privateKeys: ['internal-key'] },
        observed: { targetVersion: 'sample', profiles: profiles.map(row => ({
          ...row, verified: true, current: true, role: 'agent' as const,
        })).reverse() },
      },
    };
  }
  const details = { firstName: 'Sample', brokerage: 'Local', militaryStatus: '', militaryService: '', bio: '' };

  it.each([
    ['brokerage', true], ['militaryStatus', true], ['firstName', false], ['militaryService', false], ['bio', false],
  ] as const)('tracks %s across all served states and only applicable role pages', (field, role) => {
    expect(directoryChanges(detailed(), detailed({ [field]: 'Updated' }))).toStrictEqual({
      agentStatePaths: ['/colorado', '/wyoming'], lenderStatePaths: [], rolePaths: role ? ['/agents'] : [],
      profileScope: 'full',
    });
  });

  it('keeps partial comparisons separate from verified profile changes', () => {
    expect(() => directoryChanges(detailed(), fixture())).toThrow(/scope/);
    expect(directoryChanges(detailed(), detailed())).toEqual({ ...none, profileScope: 'full' });
  });

  it.each([{ alias: 'updated' }, { displayName: 'Updated Name' }])('tracks identity changes %j', change => {
    const after = detailed();
    for (const row of [...after.agentProfiles.expected.profiles, ...after.agentProfiles.observed.profiles]) {
      if (row.alias === 'aspen') Object.assign(row, change);
    }
    for (const areas of Object.values(after.agents.directory)) {
      for (const row of Object.values(areas).flat()) if (row.alias === 'aspen') Object.assign(row, change);
    }
    expect(directoryChanges(detailed(), after)).toStrictEqual({
      agentStatePaths: ['/colorado', '/wyoming'], lenderStatePaths: [], rolePaths: ['/agents'], profileScope: 'full',
    });
  });

  it('includes former and current pages on a move and loses the last lender in a state', () => {
    const before = fixture();
    const after = fixture();
    delete after.agents.directory.WY;
    after.agents.directory.NM = { West: [aspen] };
    delete after.lenders.byState.WY;
    const originals = structuredClone([before, after]);
    expect(directoryChanges(before, after)).toStrictEqual({
      agentStatePaths: ['/new-mexico', '/wyoming'], lenderStatePaths: ['/wyoming'],
      rolePaths: ['/agents', '/lenders'],
    });
    expect(directoryChanges(after, after)).toEqual(none);
    expect([before, after]).toStrictEqual(originals);
  });

  it('separates role withdrawals from a missing input', () => {
    const after = fixture();
    after.agents.directory = {};
    expect(directoryChanges(fixture(), after)).toEqual({
      ...none, agentStatePaths: ['/colorado', '/wyoming'], rolePaths: ['/agents'],
    });
    after.lenders.byState = {};
    expect(directoryChanges(fixture(), after)).toEqual({
      agentStatePaths: ['/colorado', '/wyoming'], lenderStatePaths: ['/colorado', '/wyoming'],
      rolePaths: ['/agents', '/lenders'],
    });
  });

  it('detects ordering changes without changing alphabetical role rosters', () => {
    const after = fixture();
    after.agents.directory.CO = { North: [birch, aspen], South: [aspen] };
    after.lenders.byState.CO = [other, lender];
    expect(directoryChanges(fixture(), after)).toEqual({
      ...none, agentStatePaths: ['/colorado'], lenderStatePaths: ['/colorado'],
    });
  });

  it('detects visible portrait changes independently of role lists', () => {
    const after = fixture();
    after.agents.directory.CO = { North: [aspen, { ...birch, imageUrl: '/images/agents/new.png' }], South: [aspen] };
    expect(directoryChanges(fixture(), after)).toEqual({ ...none, agentStatePaths: ['/colorado'] });
    const loans = fixture();
    loans.lenders.byState.CO = [{ ...lender, imageUrl: '/images/lenders/new.webp' }, other];
    expect(directoryChanges(fixture(), loans)).toEqual({ ...none, lenderStatePaths: ['/colorado'] });
  });

  it('detects matching-only removal and opt-in alongside service', () => {
    const after = fixture();
    after.agents.matchingAreas = [{ ...match, state: 'CO', area: 'South' }];
    expect(directoryChanges(fixture(), after)).toEqual({
      ...none, agentStatePaths: ['/colorado', '/washington-dc'],
    });
  });

  it('ignores staff flags, Area insertion order and matching order', () => {
    const before = fixture();
    before.agents.matchingAreas.push({ ...match, state: 'CO' });
    const after = structuredClone(before);
    after.agents.directory.CO = { South: [aspen], North: [aspen, birch] };
    after.agents.matchingAreas.reverse();
    after.lenders.staffFlags.push({ state: 'CO', alias: 'elm', reason: 'missing-score' });
    expect(directoryChanges(before, after)).toEqual(none);
  });

  it('tracks a visible lender line change and excludes unaffected roles', () => {
    const after = fixture();
    after.lenders.byState.CO = [{ ...lender, individualNmls: '456' }, other];
    expect(directoryChanges(fixture(), after)).toEqual({
      ...none, lenderStatePaths: ['/colorado'], rolePaths: ['/lenders'],
    });
  });

  it('rejects absent, partial and malformed snapshots on either side', () => {
    const valid = fixture();
    for (const bad of [
      undefined, {}, { ...valid, complete: false }, { ...valid, lenders: undefined },
      { ...valid, agents: { directory: {} } }, { ...valid, agents: { ...valid.agents, directory: [] } },
      { ...valid, lenders: { byState: { ZZ: [lender] }, staffFlags: [] } },
      { ...valid, agents: { ...valid.agents, directory: { CO: { North: [] } } } },
    ]) {
      expect(() => directoryChanges(valid, bad as DirectorySnapshot)).toThrow();
      expect(() => directoryChanges(bad as DirectorySnapshot, valid)).toThrow();
    }
  });
});
