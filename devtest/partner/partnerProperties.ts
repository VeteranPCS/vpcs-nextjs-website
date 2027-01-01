import 'server-only';
import { z } from 'zod';
import { exactObservation as same } from '@/lib/hubspot/intakeReadback';
import type { PartnerActionSource } from './partnerActions';
import { firstProgressAt } from './clock';

export type PartnerPropertyChange = Parameters<PartnerActionSource['commitOnce']>[0];
type Approval = PartnerPropertyChange['approval'];
type Binding = Approval['binding'];
type Pair = Pick<Binding, 'requestId' | 'dealId'>;

// Independent server pins, never derived from the browser, proposed delta or
// current Deal. Supply only established cases. Exactly one can be active, and
// no ID from this private list is included in the returned property proposal.
export type PartnerPropertyPin = Readonly<{
  synthetic: readonly (Pair & { active: boolean })[];
  approval: Approval;
  ownerId: string;
  customerPipeline: string;
  newLeadStage: string;
  priorUpdatedAt: string;
}>;

// The observer supplies a complete normalized projection. Null means an
// observed blank. Missing fields, manual dates and protected blanks must hold.
export type PartnerPropertyRow = Readonly<{
  source: 'independent-readback';
  coverage: 'complete';
  target: Binding['target'];
  id: string;
  updatedAt: string;
  archived: false;
  assignment: { agentId: string; revision: string; soleActiveAgent: true };
  dateOrigin: 'unused-synthetic-blank' | 'first-view' | 'progress' | 'manual' | 'protected' | 'unknown';
  properties: {
    vpcs_referral_request_id: string;
    hubspot_owner_id: string;
    pipeline: string;
    dealstage: string;
    vpcs_agent_acceptance_status: 'pending' | 'accepted';
    vpcs_next_contact_date: string | null;
    vpcs_updated_by_agent_at: string | null;
    vpcs_ignored_reminder_count: string | null;
  };
}>;

type Diff = Readonly<Partial<{
  vpcs_agent_acceptance_status: 'accepted';
  vpcs_next_contact_date: string;
  vpcs_updated_by_agent_at: string;
  vpcs_ignored_reminder_count: '0';
}>>;
export type PartnerPropertyCommitment = Readonly<{
  outcome: 'committed';
  change: PartnerPropertyChange;
  priorUpdatedAt: string;
  updatedAt: string;
  properties: Diff;
}>;

const instant = z.iso.datetime({ precision: 3 });
const key = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const id = z.string().regex(/^[1-9][0-9]{0,127}$/);
const pair = z.strictObject({ dealId: id, requestId: z.uuidv4().lowercase() });
const version = z.number().int().positive().safe();
const pin = z.strictObject({
  synthetic: z.array(pair.extend({ active: z.boolean() })).min(1).max(3),
  ownerId: id, customerPipeline: key, newLeadStage: key,
  priorUpdatedAt: instant,
  approval: z.strictObject({
    scope: z.literal('single-synthetic-agent-action'), approved: z.literal(true),
    binding: pair.extend({
      issuer: z.string().trim().min(1), subject: z.string().trim().min(1), session: z.string().trim().min(1),
      target: z.strictObject({ environment: z.literal('dev-test'), account: key, form: key, revision: key }),
      agentId: key, assignmentRevision: key,
    }),
    command: z.discriminatedUnion('action', [
      z.strictObject({ action: z.literal('view'), version }),
      z.strictObject({ action: z.literal('progress'), version,
        status: z.enum(['Attempted', 'Meeting scheduled']), nextContact: z.iso.date() }),
    ]),
  }),
});

// A sparse property proposal only. This cannot consume an action or authorize a
// writer. The server coordinator still owns the clock, command and session.
export function partnerPropertyDiff(change: PartnerPropertyChange, approved: PartnerPropertyPin,
  before: PartnerPropertyRow): Diff | 'hold' {
  try {
    const supplied = { change, approved, before };
    if (!same(supplied, supplied) || !same(approved, pin.parse(approved))) return 'hold';
    const { approval, synthetic, ownerId, customerPipeline, newLeadStage, priorUpdatedAt } = approved;
    const { binding: { target, requestId, dealId, agentId, assignmentRevision }, command } = approval;
    const active = synthetic.filter(row => row.active);
    if (new Set(synthetic.map(row => row.dealId)).size !== synthetic.length ||
        new Set(synthetic.map(row => row.requestId)).size !== synthetic.length ||
        active.length !== 1 || active[0]?.dealId !== dealId || active[0].requestId !== requestId ||
        !version.safeParse(command.version + 1).success) return 'hold';

    const viewing = command.action === 'view';
    const viewedAt = instant.parse(viewing ? change.after.viewedAt : change.before.viewedAt);
    const due = firstProgressAt(viewedAt);
    // 10 a.m. Eastern is always on the same UTC calendar date, including DST.
    const firstDate = due.slice(0, 10);
    const count = before.properties.vpcs_ignored_reminder_count;
    if (count !== null && !(typeof count === 'string' && /^(0|[1-9][0-9]*)$/.test(count))) return 'hold';
    if (!same(before, {
      source: 'independent-readback', coverage: 'complete', target, id: dealId,
      updatedAt: priorUpdatedAt, archived: false,
      assignment: { agentId, revision: assignmentRevision, soleActiveAgent: true },
      dateOrigin: viewing ? 'unused-synthetic-blank' : 'first-view',
      properties: {
        vpcs_referral_request_id: requestId, hubspot_owner_id: ownerId,
        pipeline: customerPipeline, dealstage: newLeadStage,
        vpcs_agent_acceptance_status: viewing ? 'pending' : 'accepted',
        vpcs_next_contact_date: viewing ? null : firstDate,
        vpcs_updated_by_agent_at: null, vpcs_ignored_reminder_count: count,
      },
    })) return 'hold';

    const initial = { version: command.version, viewedAt: null, unviewedSuppressed: false,
      firstProgressDue: null, progress: null };
    const viewed = { ...initial, viewedAt, unviewedSuppressed: true, firstProgressDue: due };
    const next = command.version + 1;
    if (viewing) {
      if (!same(change, { approval, before: initial, after: { ...viewed, version: next } })) return 'hold';
      return Object.freeze({ vpcs_agent_acceptance_status: 'accepted', vpcs_next_contact_date: firstDate });
    }

    const updatedAt = instant.parse(change.after.progress?.updatedAt);
    const { status, nextContact } = command;
    if (updatedAt < viewedAt || !same(change, { approval, before: viewed,
      after: { ...viewed, version: next, firstProgressDue: null, progress: { status, nextContact, updatedAt } },
    })) return 'hold';
    return Object.freeze({
      ...(nextContact === firstDate ? {} : { vpcs_next_contact_date: nextContact }),
      vpcs_updated_by_agent_at: updatedAt,
      ...(count === null || count === '0' ? {} : { vpcs_ignored_reminder_count: '0' as const }),
    });
  } catch { return 'hold'; }
}

// Check the writer's exact one-use commitment and a separate physical read.
// A matching projection alone is insufficient after an uncertain commitment.
export function verifyPartnerProperties(change: PartnerPropertyChange, approved: PartnerPropertyPin,
  before: PartnerPropertyRow, commitment: PartnerPropertyCommitment | null, after: PartnerPropertyRow | null) {
  try {
    const properties = partnerPropertyDiff(change, approved, before);
    if (properties === 'hold' || !commitment || !same(commitment, commitment)) return 'hold';
    const updatedAt = instant.parse(commitment.updatedAt);
    if (updatedAt <= before.updatedAt || !same(commitment, {
      outcome: 'committed', change, priorUpdatedAt: before.updatedAt, updatedAt, properties,
    })) return 'hold';
    return same(after, { ...before, updatedAt, dateOrigin: change.approval.command.action === 'view' ? 'first-view' : 'progress',
      properties: { ...before.properties, ...properties } }) ? 'verified' : 'hold';
  } catch { return 'hold'; }
}
