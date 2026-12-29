import type { buildDirectoryWithMatching } from './coveredDirectory';
import { exposesKey } from './exposesKey';
import type { AgentDisplay } from './staticDirectory';

type Snapshot = Awaited<ReturnType<typeof buildDirectoryWithMatching>>;
const fields = ['firstName', 'brokerage', 'militaryStatus', 'militaryService', 'bio'] as const;
export type AgentProfile = AgentDisplay & Record<typeof fields[number], string | null>;

// Private sidecar for the approved snapshot. The caller pins its version and complete key inventory.
export type AgentProfileEvidence = {
  targetVersion: string;
  expected: { targetVersion: string; profiles: readonly AgentProfile[]; privateKeys: readonly string[] };
  observed: { targetVersion: string; profiles: readonly (AgentProfile & {
    verified: boolean; current: boolean; role: 'agent';
  })[] };
};

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('Invalid Agent profile evidence');
}

function field<T extends object, K extends keyof T>(row: T, key: K): T[K] {
  const descriptor = Object.getOwnPropertyDescriptor(row, key);
  check(descriptor && Object.prototype.hasOwnProperty.call(descriptor, 'value'));
  return descriptor.value;
}

/** One allowlisted profile per approved alias, shared across all ranked Area appearances. */
export function projectAgentProfiles(
  { directory }: Snapshot, evidence: AgentProfileEvidence,
): ReadonlyMap<string, AgentProfile> {
  const { targetVersion, expected, observed } = evidence;
  check(typeof targetVersion === 'string' && targetVersion.trim() && expected.targetVersion === targetVersion
    && observed.targetVersion === targetVersion && Array.isArray(expected.privateKeys)
    && Array.isArray(expected.profiles) && Array.isArray(observed.profiles));
  const keys = new Set<string>();
  for (const key of expected.privateKeys) {
    check(typeof key === 'string' && key && key.trim() === key);
    keys.add(key.toLowerCase());
  }
  const pending = new Map<string, AgentDisplay>();
  for (const areas of Object.values(directory)) {
    for (const entries of Object.values(areas)) {
      for (const { alias, displayName, imageUrl } of entries) {
        const prior = pending.get(alias);
        check(!prior || (prior.displayName === displayName && prior.imageUrl === imageUrl));
        pending.set(alias, { alias, displayName, imageUrl });
      }
    }
  }
  check((!pending.size || keys.size) && pending.size === expected.profiles.length
    && pending.size === observed.profiles.length);
  const observations = new Map(observed.profiles.map(row => [field(row, 'alias'), row]));
  const profiles = new Map<string, AgentProfile>();
  for (const approved of expected.profiles) {
    const alias = field(approved, 'alias');
    const row = observations.get(alias);
    const identity = pending.get(alias);
    check(identity && row && field(row, 'verified') === true && field(row, 'current') === true
      && field(row, 'role') === 'agent');
    const stem = identity.imageUrl.slice(identity.imageUrl.lastIndexOf('/') + 1, identity.imageUrl.lastIndexOf('.'));
    check(!exposesKey(alias, keys) && !exposesKey(identity.displayName, keys) && !exposesKey(stem, keys));
    for (const key of ['displayName', 'imageUrl'] as const) {
      check(field(approved, key) === identity[key] && field(row, key) === identity[key]);
    }
    const details = {} as Pick<AgentProfile, typeof fields[number]>;
    for (const key of fields) {
      const value = field(approved, key);
      check(value === field(row, key) && (value === null || (typeof value === 'string' && !exposesKey(value, keys))));
      details[key] = value;
    }
    pending.delete(alias);
    profiles.set(alias, { ...identity, ...details });
  }
  return profiles;
}
