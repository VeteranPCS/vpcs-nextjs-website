import type { AgentDirectoryInput } from './directory';

type Service = Extract<AgentDirectoryInput['agents'][number]['coverage'][number], { kind: 'service' }>;

type Assignment = {
  id: string;
  contact: string;
  areaId: string;
  role: 'agent' | 'lender';
  status: 'active' | 'inactive';
  eligible: boolean;
  state: string;
  score: number;
};

export type CoverageEvidence = {
  targetVersion: string;
  // Independent current observations. The ranking value is the per-assignment score.
  assignments: readonly (Assignment & { current: boolean })[];
  edges: readonly {
    from: string;
    to: string;
    label: 'agent-to-assignment' | 'assignment-to-agent' | 'assignment-to-area' | 'area-to-assignment';
    current: boolean;
  }[];
};

// Independent current inventory for the agent slice, never derived from the observed edges.
export type CoverageInventory = {
  targetVersion: string;
  assignments: readonly Assignment[];
  areas: readonly {
    id: string;
    state: string;
    name: string;
    kind: 'service' | 'administrative';
  }[];
};

function check(value: unknown, reason: string): asserts value {
  if (!value) throw new Error(`Invalid agent coverage: ${reason}`);
}

function text(value: string) {
  return typeof value === 'string' && value.length > 0 && value.trim() === value;
}

function exactFields(row: object, fields: readonly string[]) {
  check(Object.keys(row).length === fields.length && fields.every(key => Object.prototype.hasOwnProperty.call(row, key)),
    'unexpected fields');
}

const attributes = ['id', 'contact', 'areaId', 'role', 'status', 'eligible', 'state', 'score'] as const;

/** Validate both directions before returning private Contact-keyed coverage for the projection. */
export function normalizeAgentCoverage(
  evidence: CoverageEvidence,
  inventory: CoverageInventory,
): ReadonlyMap<string, readonly Service[]> {
  check(text(inventory.targetVersion) && evidence.targetVersion === inventory.targetVersion, 'version');
  exactFields(evidence, ['targetVersion', 'assignments', 'edges']);
  check(Array.isArray(evidence.assignments) && evidence.assignments.length === inventory.assignments.length,
    'assignment count');
  const observed = new Map<string, CoverageEvidence['assignments'][number]>();
  for (const row of evidence.assignments) {
    exactFields(row, [...attributes, 'current']);
    check(row.current === true && !observed.has(row.id), 'stale or duplicate observation');
    observed.set(row.id, row);
  }

  const areas = new Map(inventory.areas.map(area => [area.id, area]));
  const identities = new Set<string>();
  check(areas.size === inventory.areas.length, 'duplicate area');
  for (const { id, state, name, kind } of areas.values()) {
    check(text(id) && text(state) && /^[A-Z]{2}$/.test(state) && text(name)
      && (kind === 'service' || kind === 'administrative'), 'area');
    const identity = state + ':' + name.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ');
    check(!identities.has(identity), 'ambiguous area');
    identities.add(identity);
  }

  const required = new Set<string>();
  for (const expected of inventory.assignments) {
    exactFields(expected, attributes);
    const { id, contact, areaId, role, state, score } = expected;
    const row = observed.get(id);
    check(text(id) && text(contact) && role === 'agent' && expected.status === 'active'
      && expected.eligible === true && row && attributes.every(key => row[key] === expected[key]),
      'assignment mismatch');
    observed.delete(id);
    const area = areas.get(areaId);
    check(area?.kind === 'service' && area.state === state && Number.isFinite(score), 'service');

    required.add(JSON.stringify(['agent-to-assignment', contact, id]));
    required.add(JSON.stringify(['assignment-to-agent', id, contact]));
    required.add(JSON.stringify(['assignment-to-area', id, areaId]));
    required.add(JSON.stringify(['area-to-assignment', areaId, id]));
  }

  // Consuming exact triples rejects duplicate, extra, mislabeled and crossed endpoints.
  for (const edge of evidence.edges) {
    exactFields(edge, ['label', 'from', 'to', 'current']);
    const { label, from, to, current } = edge;
    check(current === true && text(label) && text(from) && text(to)
      && required.delete(JSON.stringify([label, from, to])), 'unexpected association');
  }
  check(inventory.assignments.length && required.size === 0, 'missing association');

  const byContact = new Map<string, Map<string, Service>>();
  for (const { contact, areaId, state, score } of inventory.assignments) {
    const area = areas.get(areaId);
    check(area, 'missing area');
    const services = byContact.get(contact) ?? new Map<string, Service>();
    const prior = services.get(areaId);
    check(!prior || prior.score === score, 'conflicting scores');
    services.set(areaId, { kind: 'service', state, area: area.name, score });
    byContact.set(contact, services);
  }
  return new Map(Array.from(byContact, ([contact, services]) => [contact, [...services.values()]]));
}
