import { describe, expect, it } from 'vitest';
import { projectAgentProfiles } from '../agentProfile';

const targetVersion = 'sample';
const first = { alias: 'aspen', displayName: 'Sample Name', imageUrl: '/images/agents/aspen.png' };
const second = { ...first, alias: 'birch', imageUrl: '/images/agents/birch.png' };
const snapshot = { directory: { CO: { North: [second, first], South: [first] } }, matchingAreas: [] };
const details = { firstName: '', brokerage: null, militaryStatus: null, militaryService: '', bio: 'Public text' };

function fixture() {
  const approved = [{ ...first, ...details }, { ...second, ...details, bio: 'Other text' }];
  const observation = { verified: true, current: true, role: 'agent' as const, privateNote: 'omit' };
  const observed = [
    { ...second, ...details, bio: 'Other text', ...observation },
    { ...first, ...details, ...observation },
  ];
  return {
    targetVersion,
    expected: { targetVersion, profiles: approved, privateKeys: ['internal-123'] },
    observed: { targetVersion, profiles: observed },
  };
}

describe('projectAgentProfiles', () => {
  it('binds by alias across Areas and retains only explicit public details', () => {
    const evidence = fixture();
    const profiles = projectAgentProfiles(snapshot, evidence);
    expect(profiles.size).toBe(2);
    expect(profiles.get('aspen')).toStrictEqual({ ...first, ...details });
    expect(profiles.get('birch')).toStrictEqual({ ...second, ...details, bio: 'Other text' });
    expect(JSON.stringify([...profiles.values()])).not.toContain('omit');
  });

  it.each([
    { verified: false }, { current: false }, { role: 'author' }, { alias: 'aspen' }, { alias: 'absent' },
    { imageUrl: first.imageUrl }, { displayName: 'Different' }, { bio: details.bio }, { militaryStatus: '' },
  ])('rejects mismatched observation %j', change => {
    const evidence = fixture();
    Object.assign(evidence.observed.profiles[0]!, change);
    expect(() => projectAgentProfiles(snapshot, evidence)).toThrow();
  });

  it.each([{ bio: 'See INTERNAL-123.' }, { brokerage: undefined }, { imageUrl: first.imageUrl },
    { displayName: 'Changed' }, { alias: 'aspen' }])('rejects coordinated drift %j', change => {
    const evidence = fixture();
    Object.assign(evidence.observed.profiles[0]!, change);
    Object.assign(evidence.expected.profiles[1]!, change);
    expect(() => projectAgentProfiles(snapshot, evidence)).toThrow();
  });

  it.each(['aspen', 'Sample', 'asset-123'])('checks the whole public binding against added key %s', key => {
    const evidence = fixture();
    evidence.expected.privateKeys.push(key);
    const imageUrl = '/images/agents/aspen_asset-123.png';
    for (const row of [...evidence.expected.profiles, ...evidence.observed.profiles]) {
      if (row.alias === 'aspen') row.imageUrl = imageUrl;
    }
    const directory = { CO: { North: [{ ...first, imageUrl }, second] } };
    expect(() => projectAgentProfiles({ directory, matchingAreas: [] }, evidence)).toThrow();
  });

  it('requires complete profiles, matching versions and explicit fields', () => {
    for (const side of ['observed', 'expected'] as const) {
      const evidence = fixture();
      evidence[side].targetVersion = 'old';
      expect(() => projectAgentProfiles(snapshot, evidence)).toThrow();
      evidence[side].targetVersion = targetVersion;
      evidence[side].profiles.pop();
      expect(() => projectAgentProfiles(snapshot, evidence)).toThrow();
    }
    const missing = fixture();
    Reflect.deleteProperty(missing.observed.profiles[0]!, 'bio');
    expect(() => projectAgentProfiles(snapshot, missing)).toThrow();
  });
});
