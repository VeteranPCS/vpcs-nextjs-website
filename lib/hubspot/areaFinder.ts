import { areaSlugFromName } from '@/lib/stateAgents';
import { normalizeStateCode } from '@/lib/states';
import type { buildDirectoryWithMatching, MatchingArea } from './coveredDirectory';
import type { AgentDirectoryEntry } from './directory';

type Snapshot = Awaited<ReturnType<typeof buildDirectoryWithMatching>>;

export type AreaChoices = { agents: AgentDirectoryEntry[]; matching: MatchingArea | null };

/** Use only the current approved projection. A location lookup never selects an Agent. */
export function findAreaChoices(
  { directory, matchingAreas }: Snapshot,
  stateInput: string,
  areaSlug: string,
): AreaChoices {
  const state = normalizeStateCode(stateInput);
  const slug = areaSlug.trim();
  if (!state || !/^[a-z0-9-]+$/.test(slug)) throw new Error('Invalid location');

  const services = directory[state];
  const names = Object.keys(services ?? {}).filter(name => areaSlugFromName(name) === slug);
  const matches = matchingAreas.filter(row => row.state === state && areaSlugFromName(row.area) === slug);
  const [area, other] = new Set([...names, ...matches.map(row => row.area)]);
  if (other || matches.length > 1) throw new Error('Ambiguous location');
  if (!area) throw new Error('Unknown location');

  const agents = (services?.[area] ?? []).map(({ alias, displayName, imageUrl }) => ({
    state, area, alias, displayName, imageUrl,
  }));
  const [match] = matches;
  if (!agents.length && !match) throw new Error('Unknown location');
  return { agents, matching: match ? { state, area, action: match.action } : null };
}
