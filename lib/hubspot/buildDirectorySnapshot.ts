import 'server-only';
import { buildAgentCardLink, resolveAgentCardLink } from './agentCardLink';
import { findAreaChoices } from './areaFinder';
import type { AgentSelection } from './resolveSelection';
import { ingestDirectory, type DirectoryApproval, type DirectoryReader } from './directoryIngest';
import { buildStateAgentList } from './stateAgentList';

export type HubSpotReader = (
  request: Parameters<DirectoryReader>[0],
) => Promise<Awaited<ReturnType<DirectoryReader>> & { provider: 'hubspot' }>;

function freezeSnapshot<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freezeSnapshot(child);
    Object.freeze(value);
  }
  return value;
}

/** Build in isolation. Replace the previous artifact only after this promise resolves. */
export async function buildDirectorySnapshot(approval: DirectoryApproval, read: HubSpotReader) {
  const { portraits: source, ...input } = approval;
  const plan = structuredClone(input);
  const portraits = new Map<string, Buffer>();
  for (const [reference, bytes] of source) {
    if (!Buffer.isBuffer(bytes)) throw new Error('Invalid portrait bytes');
    portraits.set(reference, Buffer.from(bytes));
  }

  const agents = await ingestDirectory({ ...plan, portraits }, async request => {
    const page = await read(request);
    if (page.provider !== 'hubspot') throw new Error('Unexpected directory provider');
    return page;
  });

  // Only profiles already checked by ingestion can supply the observed display fields.
  const { targetVersion } = plan.target;
  const evidence = {
    targetVersion, expected: plan.profiles,
    observed: {
      targetVersion,
      profiles: agents.profiles.map(profile => ({ ...profile, role: 'agent' as const, current: true, verified: true })),
    },
  };
  const states = new Set([...Object.keys(agents.directory), ...agents.matchingAreas.map(row => row.state)]);
  const stateLists = Object.fromEntries([...states].sort().map(state =>
    [state, buildStateAgentList(agents, state, evidence)]));

  // Private references and verified originals stay outside the serializable display data.
  const media = new Map(plan.inventory.agents.map(({ portrait }) => [portrait.url, portrait]));
  function readPortrait(url: string) {
    const portrait = media.get(url);
    if (!portrait) throw new Error('Unknown directory portrait');
    const { reference, sha256 } = portrait;
    return { reference, sha256, bytes: Buffer.from(portraits.get(reference)!) };
  }

  function cardsForArea(state: string, areaSlug: string) {
    const choices = findAreaChoices(agents, state, areaSlug);
    return {
      agents: choices.agents.map(card => ({ ...card, href: buildAgentCardLink(agents, card) })),
      matching: choices.matching,
    };
  }

  // Resolve only against this build's validated listings and pinned portrait inventory.
  // The public result grants no private assignment or submission authority.
  function confirmAgentCard(href: string, confirmed: AgentSelection, currentVersion: string) {
    if (currentVersion !== targetVersion) throw new Error('Stale directory snapshot');
    const selection = resolveAgentCardLink(agents, href, confirmed);
    const { alias, state, area } = selection;
    const owner = plan.inventory.agents.find(row => row.alias === alias);
    const location = plan.coverageInventory.areas.find(row => row.state === state && row.name === area);
    const card = agents.directory[state]?.[area]?.find(row => row.alias === alias);
    if (!owner || !location || !card || media.get(card.imageUrl) !== owner.portrait
      || !plan.coverageInventory.assignments.some(row => row.contact === owner.contact && row.areaId === location.id)) {
      throw new Error('Unbound Agent card');
    }
    return { ...selection, displayName: card.displayName, imageUrl: card.imageUrl };
  }

  return freezeSnapshot({ targetVersion, agents, stateLists, readPortrait, cardsForArea, confirmAgentCard });
}
