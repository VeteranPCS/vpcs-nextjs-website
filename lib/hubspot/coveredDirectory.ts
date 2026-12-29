import { types } from 'node:util';
import { US_STATE_CODES } from '@/constants/usStates';
import { normalizeAgentCoverage, type CoverageEvidence, type CoverageInventory } from './coverage';
import { exposesKey } from './exposesKey';
import type { AgentDirectoryInput, AgentInventory } from './directory';
import { buildStaticDirectory, type StaticDirectory } from './staticDirectory';

type Agent = Omit<AgentDirectoryInput['agents'][number], 'coverage'> & { coverage?: never };

export type CoveredDirectoryInput = {
  targetVersion: string;
  roster: { targetVersion: string; agents: readonly Agent[] };
  inventory: AgentInventory;
  evidence: CoverageEvidence;
  coverageInventory: CoverageInventory;
  portraits: ReadonlyMap<string, Buffer>;
};

/** Bind observed service by Contact only. The directory inventory remains an independent check. */
export function buildCoveredDirectory(input: CoveredDirectoryInput): Promise<StaticDirectory> {
  return projectDirectory(input, []);
}

async function projectDirectory({
  targetVersion, roster, inventory, evidence, coverageInventory, portraits,
}: CoveredDirectoryInput, matchingAreas: readonly MatchingArea[]): Promise<StaticDirectory> {
  if (coverageInventory.targetVersion !== targetVersion) throw new Error('Unexpected coverage target');
  const services = normalizeAgentCoverage(evidence, coverageInventory);
  if (services.size !== roster.agents.length) throw new Error('Coverage roster mismatch');

  const agents = roster.agents.map(agent => {
    if ('coverage' in agent) throw new Error('Unexpected caller-supplied coverage');
    const coverage = services.get(agent.contact);
    if (!coverage) throw new Error('Missing contact coverage');
    return { ...agent, coverage };
  });
  // The underlying agent projection cannot see Area or Assignment identifiers.
  const privateKeys = new Set([
    ...coverageInventory.areas.map(area => area.id),
    ...coverageInventory.assignments.map(row => row.id),
    ...inventory.agents.flatMap(agent => [agent.contact, agent.canonicalKey, agent.portrait.reference]),
  ].map(key => key.toLowerCase()));
  const directory = await buildStaticDirectory(
    targetVersion, { targetVersion: roster.targetVersion, agents }, inventory, portraits,
  );
  const labels = new Set<string>();
  for (const { state, area } of matchingAreas) labels.add(state).add(area);
  for (const [state, areas] of Object.entries(directory)) {
    labels.add(state);
    for (const [area, entries] of Object.entries(areas)) {
      labels.add(area);
      for (const { alias, displayName, imageUrl } of entries) {
        const stem = imageUrl.slice(imageUrl.lastIndexOf('/') + 1, imageUrl.lastIndexOf('.'));
        labels.add(alias).add(displayName).add(stem);
      }
    }
  }
  for (const label of labels) {
    if (exposesKey(label, privateKeys)) throw new Error('Directory exposes a private identifier');
  }
  return directory;
}

// Every administrative Area requires a decision. Service Areas may explicitly opt in.
// These are offline attestations, not CRM property names or personal assignments.
export type MatchingAreaEvidence = {
  targetVersion: string;
  areas: readonly {
    id: string;
    state: string;
    name: string;
    kind: 'administrative' | 'service';
    purpose: 'human-matching' | 'internal';
    published: boolean;
    current: boolean;
    verified: boolean;
  }[];
};

export type MatchingArea = { state: string; area: string; action: 'request-human-match' };

// Cloning alone invokes getters. Check the envelope, array slots and decisions first.
function snapshotPublication(source: MatchingAreaEvidence): MatchingAreaEvidence {
  const seen = new WeakSet<object>();
  function check(value: unknown): void {
    if (value === null || typeof value !== 'object' || seen.has(value)) return;
    if (types.isProxy(value)) throw new Error('Invalid matching area snapshot');
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== null && prototype !== (Array.isArray(value) ? Array.prototype : Object.prototype)) {
      throw new Error('Invalid matching area snapshot');
    }
    seen.add(value);
    for (const key of Reflect.ownKeys(value)) {
      const field = Object.getOwnPropertyDescriptor(value, key);
      if (!field || !Object.prototype.hasOwnProperty.call(field, 'value')) {
        throw new Error('Invalid matching area snapshot');
      }
      check(field.value);
    }
  }
  check(source);
  return structuredClone(source);
}

export async function buildDirectoryWithMatching(
  input: CoveredDirectoryInput,
  source: MatchingAreaEvidence,
): Promise<{ directory: StaticDirectory; matchingAreas: MatchingArea[] }> {
  const publication = snapshotPublication(source);
  if (publication.targetVersion !== input.targetVersion || !Array.isArray(publication.areas)) {
    throw new Error('Invalid matching area snapshot');
  }
  const pending = new Map(input.coverageInventory.areas.map(area => [area.id, area]));
  const matchingAreas: MatchingArea[] = [];
  const serviceMatches: MatchingArea[] = [];
  for (const decision of publication.areas) {
    const area = pending.get(decision.id);
    if (!area || decision.current !== true || decision.verified !== true
      || decision.kind !== area.kind || decision.name !== area.name || decision.state !== area.state
      || !US_STATE_CODES.includes(area.state) || typeof decision.published !== 'boolean'
      || (decision.purpose !== 'human-matching' && decision.purpose !== 'internal')
      || (area.kind === 'service' && !decision.published)
      || (decision.published && decision.purpose !== 'human-matching')) {
      throw new Error('Invalid matching area evidence');
    }
    pending.delete(area.id);
    if (decision.published) {
      const match: MatchingArea = { state: area.state, area: area.name, action: 'request-human-match' };
      matchingAreas.push(match);
      if (area.kind === 'service') serviceMatches.push(match);
    }
  }
  if ([...pending.values()].some(area => area.kind === 'administrative')) {
    throw new Error('Missing matching area evidence');
  }

  // The existing builder checks all Area identities, assignments, roster and media.
  const directory = await projectDirectory(input, matchingAreas);
  for (const { state, area } of serviceMatches) {
    if (!directory[state]?.[area]?.length) throw new Error('Unserved matching area');
  }
  matchingAreas.sort((a, b) => a.state.localeCompare(b.state, 'en') || a.area.localeCompare(b.area, 'en'));
  return { directory, matchingAreas };
}
