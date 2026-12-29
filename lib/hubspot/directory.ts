import { exposesKey } from './exposesKey';

type Area = {
  state: string;
  area: string;
};

type Portrait = {
  reference: string;
  sha256: string;
  url: string;
};

export type AgentInventory = {
  targetVersion: string;
  agents: readonly {
    contact: string;
    canonicalKey: string;
    alias: string;
    displayName: string;
    portrait: Portrait;
    allowSharedPortrait?: boolean;
    // Previous position is local to the state and Area. Only explicit null means new.
    // The unique directory-wide tieOrder still orders new equals and interleaves Areas.
    coverage: readonly (Area & { score: number; previousPosition: number | null; tieOrder: number })[];
  }[];
};

export type AgentDirectoryInput = {
  targetVersion: string;
  agents: readonly {
    contact: string;
    canonicalKey: string;
    alias: string;
    displayName: string;
    status: 'active' | 'inactive';
    eligible: boolean;
    allowedRoles: readonly ('agent' | 'author' | 'lender')[];
    portrait?: Portrait & {
      owner: string;
      role: 'agent' | 'author' | 'lender';
      verified: boolean;
    };
    coverage: readonly (Area & (
      | { kind: 'service'; score: number }
      | { kind: 'administrative' }
    ))[];
  }[];
};

export type AgentDirectoryEntry = Area & {
  alias: string;
  displayName: string;
  imageUrl: string;
};

function check(condition: unknown, reason: string): asserts condition {
  if (!condition) throw new Error(`Invalid agent directory: ${reason}`);
}

function text(value: string) {
  return typeof value === 'string' && value.length > 0 && value.trim() === value;
}

function areaKey({ state, area }: Area) {
  check(text(state) && /^[A-Z]{2}$/.test(state) && text(area), 'invalid area');
  return state + ':' + area;
}

/** Project a complete agent slice or throw before returning any public rows. */
export function buildAgentDirectory(
  input: AgentDirectoryInput,
  expected: AgentInventory,
): AgentDirectoryEntry[] {
  check(text(expected.targetVersion) && input.targetVersion === expected.targetVersion, 'version');
  const contacts = new Map(input.agents.map(agent => [agent.contact, agent]));
  check(contacts.size === input.agents.length, 'duplicate contact');
  const keys = new Set<string>();
  const aliases = new Set<string>();
  const references = new Set<string>();
  const urls = new Set<string>();
  const digestApprovals = new Map<string, boolean>();
  const positions = new Set<number>();
  const previousSlots = new Set<string>();
  const privateKeys = new Set(expected.agents.flatMap(agent =>
    [agent.contact, agent.canonicalKey, agent.portrait.reference].map(key => key.toLowerCase()),
  ));
  type Ranked = { entry: AgentDirectoryEntry; score: number; tieOrder: number; position: number };
  const rows: Ranked[] = [];

  for (const approved of expected.agents) {
    const { contact, canonicalKey, alias, portrait } = approved;
    const agent = contacts.get(contact);
    check(agent && text(contact) && text(canonicalKey) && agent.canonicalKey === canonicalKey
      && !keys.has(canonicalKey), 'identity');
    contacts.delete(contact);
    keys.add(canonicalKey);
    check(text(alias) && alias.length <= 128 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(alias)
      && agent.alias === alias && !aliases.has(alias) && !privateKeys.has(alias), 'public alias');
    aliases.add(alias);
    check(agent.status === 'active' && agent.eligible === true && text(agent.displayName)
      && agent.displayName === approved.displayName, 'eligibility');
    check(Array.isArray(agent.allowedRoles) && agent.allowedRoles.includes('agent')
      && agent.allowedRoles.every(role => ['agent', 'author', 'lender'].includes(role)), 'roles');

    const image = agent.portrait;
    check(image?.verified === true && image.owner === contact && image.role === 'agent'
      && text(image.reference) && image.reference === portrait.reference
      && text(image.sha256) && /^[a-f0-9]{64}$/.test(image.sha256) && image.sha256 === portrait.sha256
      && image.url === portrait.url && text(image.url)
      && /^\/images\/agents\/[A-Za-z0-9_-]+\.(?:jpe?g|png|webp)$/.test(image.url)
      && !references.has(image.reference) && !urls.has(image.url.toLowerCase()), 'portrait');
    const stem = image.url.slice('/images/agents/'.length, image.url.lastIndexOf('.'));
    check(!exposesKey(stem, privateKeys), 'private portrait filename');
    check(!exposesKey(alias, privateKeys), 'public alias');
    check(!exposesKey(agent.displayName, privateKeys), 'private display name');
    references.add(image.reference);
    urls.add(image.url.toLowerCase());

    const sharing = approved.allowSharedPortrait === true;
    const priorApproval = digestApprovals.get(image.sha256);
    check(priorApproval === undefined || (priorApproval && sharing), 'shared portrait digest');
    digestApprovals.set(image.sha256, sharing);

    const remaining = new Map(approved.coverage.map(area => [areaKey(area), area]));
    check(remaining.size > 0 && remaining.size === approved.coverage.length, 'expected coverage');
    for (const assignment of agent.coverage) {
      if (assignment.kind === 'administrative') continue;
      const key = areaKey(assignment);
      const baseline = remaining.get(key);
      check(assignment.kind === 'service' && baseline && Number.isFinite(assignment.score)
        && assignment.score === baseline.score, 'service assignment');
      check(!exposesKey(assignment.area, privateKeys) && !exposesKey(assignment.state, privateKeys), 'private area');
      remaining.delete(key);
      const { score, tieOrder } = baseline;
      check(Number.isSafeInteger(tieOrder) && tieOrder >= 0 && !positions.has(tieOrder), 'tie order');
      positions.add(tieOrder);
      const placement = Object.getOwnPropertyDescriptor(baseline, 'previousPosition');
      check(placement && Object.prototype.hasOwnProperty.call(placement, 'value'), 'missing previous position');
      const previous: number | null = placement.value;
      if (previous !== null) {
        check(Number.isSafeInteger(previous) && previous >= 0, 'invalid previous position');
        const slot = key + ':' + previous;
        check(!previousSlots.has(slot), 'duplicate previous position');
        previousSlots.add(slot);
      }
      rows.push({
        position: previous ?? Infinity,
        score,
        tieOrder,
        entry: {
          state: assignment.state,
          area: assignment.area,
          alias,
          displayName: agent.displayName,
          imageUrl: image.url,
        },
      });
    }
    check(remaining.size === 0, 'missing coverage');
  }
  check(contacts.size === 0 && rows.length > 0, 'incomplete inventory');
  rows.sort((a, b) => b.score - a.score || a.tieOrder - b.tieOrder);
  // Reorder only the slots belonging to each tied group, leaving adjacent Areas untouched.
  const groups = new Map<string, number[]>();
  rows.forEach(({ entry, score }, index) => {
    const key = areaKey(entry) + ':' + score;
    const indices = groups.get(key) ?? [];
    indices.push(index);
    groups.set(key, indices);
  });
  for (const indices of groups.values()) {
    if (indices.length < 2) continue;
    const tied = indices.map(index => rows[index]!);
    tied.sort((a, b) => a.position === b.position ? 0 : a.position - b.position);
    indices.forEach((index, i) => { rows[index] = tied[i]!; });
  }
  return rows.map(row => row.entry);
}
