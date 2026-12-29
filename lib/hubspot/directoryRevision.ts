import 'server-only';
import { isDeepStrictEqual } from 'node:util';
import { US_STATES } from '@/constants/usStates';
import { buildVerifiedDirectory } from './buildVerifiedDirectory';
import { directoryChanges, type DirectorySnapshot } from './directoryChanges';

type Input = Pick<DirectorySnapshot, 'complete' | 'lenders'> & {
  build: Parameters<typeof buildVerifiedDirectory>;
};

function placements({ agents }: DirectorySnapshot) {
  const byAlias = new Map<string, Map<string, Set<string>>>();
  for (const { code, slug } of US_STATES) {
    for (const [area, rows] of Object.entries(agents.directory[code] ?? {})) {
      for (const { alias } of rows) {
        const states = byAlias.get(alias) ?? new Map<string, Set<string>>();
        const path = '/' + slug;
        states.set(path, (states.get(path) ?? new Set<string>()).add(area));
        byAlias.set(alias, states);
      }
    }
  }
  return byAlias;
}

function compare(previous: DirectorySnapshot, current: DirectorySnapshot) {
  const changes = directoryChanges(previous, current);
  // Refresh retained states too when an Agent's service footprint changes.
  const paths = new Set(changes.agentStatePaths);
  const after = placements(current);
  for (const [alias, states] of placements(previous)) {
    const next = after.get(alias);
    if (!isDeepStrictEqual(states, next)) {
      for (const path of states.keys()) paths.add(path);
      if (next) for (const path of next.keys()) paths.add(path);
    }
  }
  return { ...changes, agentStatePaths: [...paths].sort() };
}

async function prepare({ complete, lenders, build }: Input) {
  const loans = structuredClone(lenders);
  const [approval, read, pin, evidence] = build;
  const plan = structuredClone(approval);
  const result = await buildVerifiedDirectory(plan, read, pin, evidence);
  const { agents, targetVersion } = result.snapshot;
  const data: DirectorySnapshot = {
    complete, lenders: loans, agents,
    agentProfiles: { targetVersion, expected: plan.profiles, observed: {
      targetVersion, profiles: agents.profiles.map(row => ({ ...row, role: 'agent', current: true, verified: true })),
    } },
  };
  return { result, data, target: plan.target };
}

type Prepared = Awaited<ReturnType<typeof prepare>>;
type Artifact = Prepared['result'] & {
  advance(input: Input): Promise<{ artifact: Artifact; changes: ReturnType<typeof compare> }>;
};

/** Immutable candidates only. Keep the previous artifact if advance rejects. */
function revision(previous: Prepared): Artifact {
  async function advance(input: Input) {
    const current = await prepare(input);
    if (current.target.portalId !== previous.target.portalId ||
        current.target.targetVersion === previous.target.targetVersion) throw new Error('Invalid directory revision');
    const changes = compare(previous.data, current.data);
    return { artifact: revision(current), changes };
  }
  return Object.freeze({ ...previous.result, advance });
}

export async function buildDirectoryRevision(input: Input) {
  const initial = await prepare(input);
  directoryChanges(initial.data, initial.data);
  return revision(initial);
}
