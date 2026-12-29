import { areaSlugFromName } from '@/lib/stateAgents';
import { stateSlugFromAbbr } from '@/lib/states';
import { findAreaChoices } from './areaFinder';
import type { buildDirectoryWithMatching } from './coveredDirectory';
import type { AgentSelection } from './resolveSelection';

type Snapshot = Awaited<ReturnType<typeof buildDirectoryWithMatching>>;
const route = '/contact-agent?';

function choice(snapshot: Snapshot, state: string, slug: string, alias: string) {
  const { agents } = findAreaChoices(snapshot, state, slug);
  const matches = agents.filter(agent => agent.alias === alias);
  const [agent] = matches;
  if (!agent || matches.length !== 1) throw new Error('Unavailable Agent card');
  return agent;
}

function hrefFor({ alias, state, area }: AgentSelection) {
  const slug = stateSlugFromAbbr(state);
  if (!slug) throw new Error('Invalid Agent state');
  return route + new URLSearchParams({ form: 'agent', agent: alias, state: slug, area: areaSlugFromName(area) });
}

export function buildAgentCardLink(snapshot: Snapshot, { state, area, alias }: AgentSelection): string {
  const agent = choice(snapshot, state, areaSlugFromName(area), alias);
  if (agent.state !== state || agent.area !== area) throw new Error('Mismatched Agent location');
  return hrefFor(agent);
}

/** Display hint only. Accept exactly the local URL emitted by the card builder. */
export function readAgentCardHint(snapshot: Snapshot, href: string) {
  if (typeof href !== 'string' || !href.startsWith(route)) throw new Error('Invalid Agent route');
  const params = new URLSearchParams(href.slice(route.length));
  const agent = choice(snapshot, params.get('state') ?? '', params.get('area') ?? '', params.get('agent') ?? '');
  if (hrefFor(agent) !== href) throw new Error('Invalid Agent link');
  return { requiresConfirmation: true, agent } as const;
}

/** Require a separate, fresh choice. Only the current server resolver may bind it. */
export function resolveAgentCardLink(snapshot: Snapshot, href: string, confirmed: AgentSelection): AgentSelection {
  const { agent: { alias, state, area } } = readAgentCardHint(snapshot, href);
  const selection = { alias, state, area };
  if (!confirmed || typeof confirmed !== 'object' || Reflect.ownKeys(confirmed).length !== 3
    || !Object.entries(selection).every(([key, value]) =>
      Object.getOwnPropertyDescriptor(confirmed, key)?.value === value)) {
    throw new Error('Agent confirmation required');
  }
  return selection;
}
