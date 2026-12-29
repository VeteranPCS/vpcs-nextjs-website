import 'server-only';
import { isDeepStrictEqual } from 'node:util';
import { US_STATE_CODES } from '@/constants/usStates';
import { projectAgentProfiles, type AgentProfileEvidence } from './agentProfile';
import { buildDirectoryWithMatching, type CoveredDirectoryInput, type MatchingAreaEvidence } from './coveredDirectory';
import type { CoverageEvidence } from './coverage';

type Label = CoverageEvidence['edges'][number]['label'];
type Target = { environment: 'dev-test'; portalId: string; targetVersion: string };
type Kind = 'contacts' | 'assignments' | 'areas';
type RecordRow = { id: string; archived: boolean; properties: Record<string, string | null> };
type Association = { toObjectId: number | string; associationTypes: {
  category: string; typeId: number; label: string | null;
}[] };
type Request = Target & { after?: string } & (
  | { kind: Kind; properties: string[] }
  | { kind: 'associations'; from: string; direction: Label }
);

// The reader attests the actual source and snapshot on every page, including the cursor.
// Results cover only the complete approved Agent slice, with no unrelated association types.
export type DirectoryReader = (request: Request) => Promise<{
  source: Request;
  verified: boolean;
  current: boolean;
  completePage: boolean;
  results: (RecordRow | Association)[];
  paging?: { next: { after: string | number } };
}>;

export type DirectoryApproval = Pick<CoveredDirectoryInput, 'inventory' | 'coverageInventory' | 'portraits'> & {
  target: Target;
  publication: MatchingAreaEvidence;
  profiles: AgentProfileEvidence['expected'];
  // Logical fields map to independently approved property names, never guessed CRM names.
  fields: {
    contacts: Record<'active' | 'eligible' | 'agent' | 'administrative' | 'canonicalKey' | 'alias'
      | 'displayName' | 'reference' | 'firstName' | 'brokerage' | 'militaryService' | 'militaryStatus' | 'bio', string>;
    assignments: Record<'active' | 'eligible' | 'role' | 'score' | 'state', string>;
    areas: Record<'active' | 'name' | 'state' | 'kind', string>;
  };
  associations: Record<Label, { category: string; typeId: number; label: string }>;
};

function check(value: unknown): asserts value {
  if (!value) throw new Error('Incomplete or conflicting directory read');
}

function text(value: unknown): asserts value is string {
  check(typeof value === 'string' && value.length && value.trim() === value);
}

// Compare significant digits and decimal scale. Only the trusted number's
// shortest decimal representation can contain an exponent.
function decimalKey(value: string) {
  const [mantissa, exponent = '0'] = value.split('e');
  const [whole, fraction = ''] = mantissa!.replace(/^-/, '').split('.');
  const digits = (whole + fraction).replace(/^0+/, '');
  if (!digits) return '0';
  let end = digits.length;
  while (digits[end - 1] === '0') end--;
  const power = Number(exponent) - fraction.length + digits.length - end;
  return (value.startsWith('-') ? '-' : '') + digits.slice(0, end) + 'e' + power;
}

async function pages(read: DirectoryReader, request: Request, limit: number) {
  const rows: (RecordRow | Association)[] = [];
  const seen = new Set<string>();
  for (;;) {
    const page = structuredClone(await read(structuredClone(request)));
    check(page.verified === true && page.current === true && page.completePage === true);
    check(isDeepStrictEqual(page.source, request) && Array.isArray(page.results));
    check(rows.length + page.results.length <= limit);
    for (const row of page.results) rows.push(row);
    if (page.paging === undefined) return rows;
    const cursor = page.paging.next.after;
    check(typeof cursor === 'string' || Number.isSafeInteger(cursor));
    const after = String(cursor);
    text(after);
    check(page.results.length && rows.length < limit && !seen.has(after));
    seen.add(after);
    request = { ...request, after };
  }
}

/** Build a candidate only. On rejection the caller retains its previous approved output. */
export async function ingestDirectory(approval: DirectoryApproval, read: DirectoryReader) {
  const { portraits, ...config } = approval;
  const { target, inventory, coverageInventory, publication, fields, associations, profiles } = structuredClone(config);
  const { targetVersion } = target;
  text(target.portalId);
  text(targetVersion);
  check(target.environment === 'dev-test' && inventory.targetVersion === targetVersion
    && coverageInventory.targetVersion === targetVersion && publication.targetVersion === targetVersion
    && profiles.targetVersion === targetVersion && inventory.agents.length && coverageInventory.assignments.length);

  async function records(kind: Kind, ids: string[]) {
    const properties = Object.values(fields[kind]);
    properties.forEach(text);
    check(new Set(properties).size === properties.length);
    const remaining = new Set(ids);
    const result = new Map<string, RecordRow['properties']>();
    for (const row of await pages(read, { ...target, kind, properties }, ids.length)) {
      check('id' in row && row.archived === false && remaining.delete(row.id));
      for (const key of properties) check(Object.prototype.hasOwnProperty.call(row.properties, key));
      result.set(row.id, row.properties);
    }
    check(!remaining.size && result.size === ids.length);
    return result;
  }

  const contacts = await records('contacts', inventory.agents.map(row => row.contact));
  const areas = await records('areas', coverageInventory.areas.map(row => row.id));
  const assignments = await records('assignments', coverageInventory.assignments.map(row => row.id));
  const a = fields.areas;
  for (const { id, state, name, kind } of coverageInventory.areas) {
    const row = areas.get(id)!;
    check(row[a.active] === 'true' && row[a.kind] === kind && row[a.name] === name
      && row[a.state] === state && US_STATE_CODES.includes(state));
  }

  const edges: CoverageEvidence['edges'][number][] = [];
  async function links(from: string, direction: Label, limit: number) {
    const expected = associations[direction];
    text(expected.category);
    text(expected.label);
    check(Number.isSafeInteger(expected.typeId) && expected.typeId > 0);
    const ids: string[] = [];
    for (const row of await pages(read, { ...target, kind: 'associations', from, direction }, limit)) {
      check('toObjectId' in row && Array.isArray(row.associationTypes)
        && isDeepStrictEqual(row.associationTypes, [expected]));
      check(typeof row.toObjectId === 'string' || Number.isSafeInteger(row.toObjectId));
      const to = String(row.toObjectId);
      text(to);
      edges.push({ from, to, label: direction, current: true });
      ids.push(to);
    }
    return ids;
  }

  const observed: CoverageEvidence['assignments'][number][] = [];
  const scores = new Map(coverageInventory.assignments.map(row => [row.id, row.score]));
  const s = fields.assignments;
  for (const [id, row] of assignments) {
    const [contact] = await links(id, 'assignment-to-agent', 1);
    const [areaId] = await links(id, 'assignment-to-area', 1);
    const state = row[s.state];
    const score = row[s.score];
    check(contact && areaId && state && row[s.active] === 'true' && row[s.eligible] === 'true'
      && row[s.role] === 'agent' && typeof score === 'string' && /^-?[0-9]+(?:[.][0-9]+)?$/.test(score));
    const approvedScore = scores.get(id);
    check(approvedScore !== undefined && Number.isFinite(approvedScore)
      && decimalKey(score) === decimalKey(String(approvedScore)));
    observed.push({ id, contact, areaId, state, score: approvedScore, role: 'agent',
      status: 'active', eligible: true, current: true });
  }
  for (const id of contacts.keys()) await links(id, 'agent-to-assignment', assignments.size);
  for (const id of areas.keys()) await links(id, 'area-to-assignment', assignments.size);

  const c = fields.contacts;
  const details: AgentProfileEvidence['observed']['profiles'][number][] = [];
  const agents = inventory.agents.map(({ contact, portrait }) => {
    const row = contacts.get(contact)!;
    const alias = row[c.alias];
    const displayName = row[c.displayName];
    const canonicalKey = row[c.canonicalKey];
    check(alias && displayName && canonicalKey && row[c.active] === 'true' && row[c.agent] === 'true'
      && row[c.eligible] === 'true' && row[c.administrative] === 'false' && row[c.reference] === portrait.reference);
    details.push({ alias, displayName, imageUrl: portrait.url, verified: true, current: true, role: 'agent',
      firstName: row[c.firstName]!, brokerage: row[c.brokerage]!, militaryService: row[c.militaryService]!,
      militaryStatus: row[c.militaryStatus]!, bio: row[c.bio]! });
    return { contact, canonicalKey, alias, displayName, status: 'active', eligible: true, allowedRoles: ['agent'],
      portrait: { ...portrait, owner: contact, role: 'agent', verified: true } } as const;
  });
  const snapshot = await buildDirectoryWithMatching({
    targetVersion, inventory, coverageInventory, portraits, roster: { targetVersion, agents },
    evidence: { targetVersion, assignments: observed, edges },
  }, publication);
  const approvedProfiles = projectAgentProfiles(snapshot, {
    targetVersion, expected: { ...profiles, privateKeys: [
      ...profiles.privateKeys, ...inventory.agents.flatMap(row => [row.contact, row.canonicalKey, row.portrait.reference]),
      ...areas.keys(), ...assignments.keys(),
    ] }, observed: { targetVersion, profiles: details },
  });
  return { ...snapshot, profiles: [...approvedProfiles.values()] };
}
