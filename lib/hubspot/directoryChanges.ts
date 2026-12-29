import { isDeepStrictEqual } from 'node:util';
import { US_STATES } from '@/constants/usStates';
import type { buildDirectoryWithMatching } from './coveredDirectory';
import { projectAgentProfiles, type AgentProfileEvidence, type AgentProfile } from './agentProfile';
import type { LenderDirectory } from './lenderDirectory';

// Completeness is attested upstream. Never supply a partial fetch as a complete snapshot.
export type DirectorySnapshot = {
  complete: true;
  agents: Awaited<ReturnType<typeof buildDirectoryWithMatching>>;
  lenders: LenderDirectory;
  agentProfiles?: AgentProfileEvidence;
};

function record(value: unknown) {
  return value != null && typeof value === 'object'
    && [null, Object.prototype].includes(Object.getPrototypeOf(value));
}

function validate(snapshot: DirectorySnapshot) {
  if (snapshot?.complete !== true || !record(snapshot.agents?.directory)
    || !Array.isArray(snapshot.agents?.matchingAreas) || !record(snapshot.lenders?.byState)
    || !Array.isArray(snapshot.lenders?.staffFlags)) throw new Error('Incomplete directory snapshot');

  const { directory, matchingAreas } = snapshot.agents;
  const states = new Set(US_STATES.map(row => row.code));
  for (const [state, areas] of Object.entries(directory)) {
    if (!states.has(state) || !record(areas) || !Object.keys(areas).length
      || Object.values(areas).some(rows => !Array.isArray(rows) || !rows.length)) {
      throw new Error('Invalid Agent state');
    }
  }
  for (const { state, area, action } of matchingAreas) {
    if (!states.has(state) || !area || action !== 'request-human-match') throw new Error('Invalid matching Area');
  }
  for (const [state, rows] of Object.entries(snapshot.lenders.byState)) {
    if (!states.has(state) || !Array.isArray(rows) || !rows.length) throw new Error('Invalid Lender state');
  }
}

function stateView(
  { agents, lenders }: DirectorySnapshot, state: string, profiles?: ReadonlyMap<string, AgentProfile>,
) {
  const areas = Object.entries(agents.directory[state] ?? {});
  const matching = agents.matchingAreas.filter(row => row.state === state).map(row => row.area).sort();
  const loans = lenders.byState[state] ?? [];
  const agentRoster = new Map<string, Pick<AgentProfile, 'displayName' | 'brokerage' | 'militaryStatus'>>();
  const details = new Map<string, AgentProfile>();
  for (const [, entries] of areas) {
    for (const { alias, displayName } of entries) {
      const profile = profiles?.get(alias);
      if (profile) details.set(alias, profile);
      agentRoster.set(alias, {
        displayName, brokerage: profile?.brokerage ?? null, militaryStatus: profile?.militaryStatus ?? null,
      });
    }
  }
  // Role pages group by state and deduplicate people. Neither displays Area rank or portraits.
  return {
    agents: { areas: Object.fromEntries(areas), matching, details },
    lenders: loans,
    agentRoster,
    lenderRoster: new Map(loans.map(({ alias, displayName, brokerage, individualNmls }) =>
      [alias, { displayName, brokerage, individualNmls }])),
  };
}

/** Return candidate paths only. Missing state keys in a complete snapshot represent withdrawals. */
export function directoryChanges(previous: DirectorySnapshot, current: DirectorySnapshot) {
  validate(previous);
  validate(current);
  // An absent profileScope in the legacy result covers base fields only.
  const beforeProfiles = previous.agentProfiles === undefined ? undefined
    : projectAgentProfiles(previous.agents, previous.agentProfiles);
  const afterProfiles = current.agentProfiles === undefined ? undefined
    : projectAgentProfiles(current.agents, current.agentProfiles);
  if (!!beforeProfiles !== !!afterProfiles) throw new Error('Inconsistent Agent profile scope');
  const agentStatePaths: string[] = [];
  const lenderStatePaths: string[] = [];
  const rolePaths = new Set<string>();
  for (const { code, slug } of US_STATES) {
    const before = stateView(previous, code, beforeProfiles);
    const after = stateView(current, code, afterProfiles);
    if (!isDeepStrictEqual(before.agents, after.agents)) agentStatePaths.push('/' + slug);
    if (!isDeepStrictEqual(before.lenders, after.lenders)) lenderStatePaths.push('/' + slug);
    if (!isDeepStrictEqual(before.agentRoster, after.agentRoster)) rolePaths.add('/agents');
    if (!isDeepStrictEqual(before.lenderRoster, after.lenderRoster)) rolePaths.add('/lenders');
  }
  return {
    ...(beforeProfiles && { profileScope: 'full' as const }),
    agentStatePaths: agentStatePaths.sort(),
    lenderStatePaths: lenderStatePaths.sort(),
    rolePaths: [...rolePaths].sort(),
  };
}
