import 'server-only';
import { z } from 'zod';
import { exactObservation as same } from '@/lib/hubspot/intakeReadback';
import { partnerPropertyDiff, type PartnerPropertyRow } from './partnerProperties';
import type { PartnerProviderInputs } from './partnerProvider';

type Row = PartnerPropertyRow;
type Target = Row['target'];
type Physical = Pick<PartnerProviderInputs, 'observe' | 'patchOnce' | 'readback'>;
type Phase = 'before' | 'after';
type Role = 'reader' | 'writer' | 'readback';
type Transport<R extends Role> = Readonly<{
  role: R; boundTarget: Target;
  // Independently attest this role and the isolated account. Send once only.
  current(): boolean;
  send(url: string, init: Readonly<RequestInit>, current: () => boolean): Promise<{
    target: Target; response: Response;
  }>;
}>;

export type PartnerDealEvidence = Readonly<{
  source: 'independent-readback'; coverage: 'complete'; target: Target;
  requestId: string; matchingDeals: readonly [string]; updatedAt: string;
  role: 'agent'; activeAgents: readonly [string]; assignmentRevision: string;
  ownerId: string; region: string; dateOrigin: Row['dateOrigin']; unrelatedChanges: false;
}>;
export type PartnerDealInputs = Readonly<{
  signedDecision: PartnerProviderInputs['signedDecision'];
  before: Row; region: string;
  // Revocable, isolated single-case window. The caller must exclude concurrent
  // writers, keep suppression in force and close the window on uncertainty.
  current(): boolean;
  // Authenticated unique-key, relationship, role, owner/region, history and
  // date provenance evidence, independent of the scalar GET and PATCH reply.
  evidence(phase: Phase, signal: AbortSignal): Promise<PartnerDealEvidence | null>;
  reader: Transport<'reader'>;
  writer?: Transport<'writer'>;
  readback?: Transport<'readback'>;
}>;

const fields = ['vpcs_referral_request_id', 'hubspot_owner_id', 'pipeline', 'dealstage',
  'vpcs_agent_acceptance_status', 'vpcs_next_contact_date', 'vpcs_updated_by_agent_at',
  'vpcs_ignored_reminder_count'] as const;
const date = z.iso.date();
const instant = z.iso.datetime().regex(/T\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/)
  .transform(value => new Date(value).toISOString());
const responseRow = z.strictObject({
  id: z.string(), archived: z.literal(false), updatedAt: instant, createdAt: instant.optional(),
  properties: z.record(z.string(), z.string().nullable()), url: z.string().optional(),
});
const origin = 'https://api.hubapi.com/crm/v3/objects/deals/';
const need: (value: unknown) => asserts value = value => { if (!value) throw Error('Partner Deal held'); };

function normalize(name: string, value: string | null) {
  if (value === null) return null;
  if (name === 'vpcs_updated_by_agent_at') return instant.parse(value);
  if (name !== 'vpcs_next_contact_date' || date.safeParse(value).success) return value;
  const midnight = instant.parse(value);
  need(midnight.endsWith('T00:00:00.000Z'));
  return midnight.slice(0, 10);
}

// A physical GET must cover the whole projection. A PATCH must echo every
// changed scalar. Never fill an absent read property from the proposed row.
function compare(row: z.output<typeof responseRow>, expected: Row, required: readonly string[]) {
  need(row.id === expected.id && row.updatedAt === expected.updatedAt);
  for (const name of required) need(Object.hasOwn(row.properties, name));
  for (const [name, value] of Object.entries(row.properties)) {
    if (name === 'hs_object_id') need(value === row.id);
    else if (name === 'hs_lastmodifieddate') need(instant.parse(value) === row.updatedAt);
    else if (name === 'createdate' || name === 'hs_createdate') need(instant.parse(value) === row.createdAt);
    else {
      const key = name as typeof fields[number];
      need(fields.includes(key) && normalize(key, value) === expected.properties[key]);
    }
  }
}

// Fail on ambiguous keys before JSON.parse can silently choose the last value.
function decode(text: string) {
  need(Buffer.byteLength(text) <= 65536);
  const stack: Set<string>[] = [];
  for (const [token, key] of text.matchAll(/[{}]|("(?:[^"\\]|\\.)*")\s*:?/g)) {
    if (token === '{') stack.push(new Set());
    else if (token === '}') stack.pop();
    else if (key && token.endsWith(':')) {
      const name = JSON.parse(key);
      const keys = stack.at(-1);
      need(keys && !keys.has(name));
      keys.add(name);
    }
  }
  return responseRow.parse(JSON.parse(text));
}

export function createPartnerDealIO(input: PartnerDealInputs): Physical {
  const { signedDecision, current, evidence, reader, writer, readback, region } = input;
  const decision = structuredClone(signedDecision.call(input));
  const before = structuredClone(input.before);
  need(decision && same(input.before, before) && typeof region === 'string' && region.trim());
  const { ownerId, customerPipeline, newLeadStage, synthetic, approval, binding, priorUpdatedAt } = decision;
  const { target, requestId, dealId, agentId, assignmentRevision } = binding;
  const physical = origin + dealId;
  const get = physical + '?properties=' + encodeURIComponent(fields.join(',')) + '&archived=false';
  const p = before.properties;
  need(target.environment === 'dev-test' && z.uuidv4().lowercase().safeParse(requestId).success &&
    Number.isSafeInteger(decision.initialVersion) && decision.initialVersion >= 1 &&
    /^[1-9]\d{0,127}$/.test(dealId) && synthetic.length <= 3 &&
    new Set(synthetic.map(entry => entry.requestId)).size === synthetic.length &&
    new Set(synthetic.map(entry => entry.dealId)).size === synthetic.length &&
    same(synthetic.filter(entry => entry.active), [{ requestId, dealId, active: true }]) &&
    same(before.target, target) && before.source === 'independent-readback' && before.coverage === 'complete' &&
    before.archived === false && before.id === dealId && before.updatedAt === priorUpdatedAt &&
    instant.parse(priorUpdatedAt) === priorUpdatedAt &&
    same(before.assignment, { agentId, revision: assignmentRevision, soleActiveAgent: true }) &&
    ['unused-synthetic-blank', 'first-view', 'progress'].includes(before.dateOrigin) &&
    same(Object.keys(p).sort(), [...fields].sort()) &&
    p.vpcs_referral_request_id === requestId && p.hubspot_owner_id === ownerId &&
    p.pipeline === customerPipeline && p.dealstage === newLeadStage &&
    ['pending', 'accepted'].includes(p.vpcs_agent_acceptance_status) &&
    (p.vpcs_next_contact_date === null || date.safeParse(p.vpcs_next_contact_date).success) &&
    (p.vpcs_updated_by_agent_at === null || instant.parse(p.vpcs_updated_by_agent_at) === p.vpcs_updated_by_agent_at) &&
    (p.vpcs_ignored_reminder_count === null || /^(0|[1-9]\d*)$/.test(p.vpcs_ignored_reminder_count)));

  let stopped = false, spent = false;
  let committed: Row | null = null;
  const ports = { reader, writer, readback };
  const pinned = (port: Transport<Role> | undefined) => ({ send: port?.send, current: port?.current });
  const methods = { reader: pinned(reader), writer: pinned(writer), readback: pinned(readback) };
  function live(role: Role, signal: AbortSignal) {
    const port = ports[role];
    return !stopped && !signal.aborted && input.current === current && input.evidence === evidence &&
      input.signedDecision === signedDecision && same(signedDecision.call(input), decision) &&
      input.region === region && same(input.before, before) && current.call(input) === true &&
      !!port && input[role] === port && port.role === role && same(port.boundTarget, target) &&
      port.send === methods[role].send && port.current === methods[role].current && port.current() === true;
  }
  async function send(role: Role, signal: AbortSignal, valid: () => boolean, body?: string) {
    const url = role === 'writer' ? physical : get;
    const init = Object.freeze({ cache: 'no-store', redirect: 'error', credentials: 'omit', signal,
      ...(role === 'writer' ? { method: 'PATCH', body, headers: Object.freeze({ 'Content-Type': 'application/json' }) }
        : { method: 'GET' }) } as const);
    let open = true;
    const gate = () => open && valid() && live(role, signal);
    try {
      need(gate());
      const result = await ports[role]!.send(url, init, gate);
      const r = result.response;
      need(gate() && same(result.target, target) && r.status === 200 && r.redirected === false && r.url === url &&
        !r.headers.has('content-range') && !r.headers.has('retry-after') && !r.headers.has('location') &&
        /^application\/json(?:;\s*charset=utf-8)?$/i.test(r.headers.get('content-type') ?? ''));
      const row = decode(await r.text());
      need(gate() && same(result.target, target));
      return row;
    } finally { open = false; }
  }
  async function physicalRead(role: 'reader' | 'readback', expected: Row, signal: AbortSignal, valid = () => true) {
    const phase = expected === before ? 'before' : 'after';
    need(valid() && live(role, signal));
    const attested = await evidence.call(input, phase, signal);
    const scope = { source: 'independent-readback', coverage: 'complete', target, requestId,
      matchingDeals: [dealId], updatedAt: expected.updatedAt, role: 'agent', activeAgents: [agentId],
      assignmentRevision, ownerId, region, dateOrigin: expected.dateOrigin, unrelatedChanges: false };
    need(attested && same(attested, scope));
    const row = await send(role, signal, () => valid() && same(attested, scope));
    need(valid() && live(role, signal) && same(attested, scope));
    compare(row, expected, fields);
    const properties = Object.fromEntries(fields.map(name =>
      [name, normalize(name, row.properties[name]!)])) as Row['properties'];
    return { ...structuredClone(expected), id: row.id, updatedAt: row.updatedAt,
      dateOrigin: attested.dateOrigin, properties };
  }
  // Provider reserves the private ledger entry after this observation.
  // Check both mutation roles across that read, before any reservation.
  const mutation = approval?.command.action === 'progress' ||
    (approval?.command.action === 'view' && approval.command.version === decision.initialVersion);
  const observe: Physical['observe'] = async signal => {
    try {
      need(!spent || committed);
      const ready = () => !mutation || !!committed || (live('writer', signal) && live('readback', signal));
      const observed = await physicalRead('reader', committed ?? before, signal, ready);
      need(ready());
      return observed;
    } catch { stopped = true; return null; }
  };
  if (!mutation || !writer || !readback || !approval) return Object.freeze({ observe });
  need(new Set([reader.send, writer.send, readback.send]).size === 3 && same(approval.binding, binding));
  const patchOnce: NonNullable<Physical['patchOnce']> = async (patch, current, signal, change) => {
    if (spent || stopped) return null;
    spent = true;
    try {
      const pin = { synthetic, ownerId, customerPipeline, newLeadStage, priorUpdatedAt, approval };
      need(approval.command.version === decision.initialVersion + (approval.command.action === 'view' ? 0 : 1));
      const delta = structuredClone(change);
      const properties = partnerPropertyDiff(delta, pin, before);
      need(properties !== 'hold');
      const approved = { dealId, priorUpdatedAt, properties };
      const valid = () => current() === true && same(patch, approved) && same(change, delta) &&
        live('writer', signal) && live('reader', signal) && live('readback', signal);
      need(valid());
      await physicalRead('reader', before, signal, valid);
      const row = await send('writer', signal, valid, JSON.stringify({ properties }));
      const after = { ...before, updatedAt: row.updatedAt, properties: { ...before.properties, ...properties },
        dateOrigin: approval.command.action === 'view' ? 'first-view' : 'progress' } as const;
      need(row.updatedAt > before.updatedAt && valid());
      compare(row, after, Object.keys(properties));
      committed = after;
      return { ...approved, outcome: 'committed', updatedAt: row.updatedAt };
    } catch { stopped = true; return null; }
  };
  const confirm: Physical['observe'] = async signal => {
    try {
      need(!!committed);
      return await physicalRead('readback', committed, signal);
    } catch { stopped = true; return null; }
  };
  return Object.freeze({ observe, patchOnce, readback: confirm });
}
