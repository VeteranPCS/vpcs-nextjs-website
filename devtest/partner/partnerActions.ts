import 'server-only';
import { z } from 'zod';
import { exactObservation as same } from '@/lib/hubspot/intakeReadback';
import { readSignedInSummary, type SignedInSummarySource } from './signedInSummary';
import type { Command, PartnerPort, Result } from './contract';
import { firstProgressAt } from './clock';
import { defaultProgressDate } from './reminders';

type Assignment = NonNullable<ReturnType<SignedInSummarySource['assignment']>>;
type Binding = Readonly<{
  issuer: string; subject: string; session: string;
  target: Assignment['target']; requestId: string; dealId: string; agentId: string; assignmentRevision: string;
}>;
type State = Readonly<{
  version: number; viewedAt: string | null; unviewedSuppressed: boolean;
  firstProgressDue: string | null; progress: Extract<Result, { kind: 'viewed' }>['progress'];
}>;
export type ActionApproval = Readonly<{
  scope: 'single-synthetic-agent-action'; approved: true; binding: Binding; command: Command;
}>;
export type ActionObservation = Readonly<{
  source: 'independent-readback'; coverage: 'complete'; eligible: true;
  binding: Binding; state: State;
}>;
export type PartnerActionSource = SignedInSummarySource & Readonly<{
  // status proves the retained initial referral. Observe the current state separately,
  // including the sole assignment, actor, holds, suppression and action version.
  observe(signal: AbortSignal): Promise<ActionObservation | null>;
  businessDate(at: string): string;
  // Independent authorization for one exact command. Keep the decision current
  // through readback. The summary grant alone can never authorize an action.
  approval(): ActionApproval | null;
  // The injected writer must atomically consume this action across all workers,
  // comparing the exact prior state and rechecking current immediately before use.
  commitOnce(change: Readonly<{ approval: ActionApproval; before: State; after: State }>,
    current: () => boolean, signal: AbortSignal): Promise<'committed' | 'hold'>;
}>;

const version = z.number().int().positive().safe();
const instant = z.iso.datetime({ precision: 3 });
const status = z.enum(['Attempted', 'Meeting scheduled']);
const command = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('view'), version }),
  z.strictObject({ action: z.literal('progress'), version, status, nextContact: z.iso.date() }),
]);
const state = z.strictObject({
  version, viewedAt: instant.nullable(), unviewedSuppressed: z.boolean(),
  firstProgressDue: instant.nullable(),
  progress: z.strictObject({ status, nextContact: z.iso.date(), updatedAt: instant }).nullable(),
});
const denied = Object.freeze({ kind: 'unavailable' } as const);

/** Keep one adapter per server session and referral. A new adapter has no
 * disclosure history. It needs a deliberate View or reopen, even if the Deal
 * already records an acknowledgment. No browser-supplied disclosure token. */
export function createPartnerActions(source: PartnerActionSource, signal: AbortSignal): PartnerPort {
  const closed = Object.freeze({ summary: async () => denied, submit: async () => denied });
  try {
    if (signal.aborted) return closed;
    const { login, crosswalk, assignment, now, status: original, observe, businessDate, approval, commitOnce } = source;
    const { current, read } = original;
    const who = structuredClone(login.call(source));
    const mappings = structuredClone(crosswalk.call(source));
    const assigned = structuredClone(assignment.call(source));
    const admitted = current.call(original);
    if (signal.aborted || !who || !assigned || !admitted || mappings?.length !== 1 || !mappings[0]) return closed;
    const { issuer, subject, session, expiresAt } = who;
    const { target, dealId, agentId, assignmentRevision } = mappings[0].grant;
    const { requestId } = admitted.review.record;
    const answers = structuredClone(admitted.review.record.original.answers);
    const binding = { issuer, subject, session, target, requestId, dealId, agentId, assignmentRevision };
    const customer = { name: [answers.firstName, answers.lastName].join(' '), phone: answers.phone, email: answers.email };
    type Disclosure = Readonly<{ state: State; approval: ActionApproval; expected: ActionApproval }>;
    let disclosed: Disclosure | null = null;
    let busy = false;
    let stopped = false;
    let last = '';
    function fresh(): boolean {
      try {
        const at = now.call(source);
        if (signal.aborted || !instant.safeParse(at).success || at < last || at >= expiresAt) return false;
        last = at;
        return source.login === login && source.crosswalk === crosswalk && source.assignment === assignment &&
          source.now === now && source.status === original && original.current === current && original.read === read &&
          source.observe === observe && source.businessDate === businessDate &&
          source.approval === approval && source.commitOnce === commitOnce &&
          same(login.call(source), who) && same(crosswalk.call(source), mappings) &&
          same(assignment.call(source), assigned) && current.call(original) === admitted &&
          admitted?.review.record.requestId === requestId && same(admitted.review.record.original.answers, answers);
      } catch { return false; }
    }

    const proof = (value: State): ActionObservation => ({
      source: 'independent-readback', coverage: 'complete', eligible: true, binding, state: value,
    });
    async function inspect() {
      if (!fresh()) return null;
      const panel = await readSignedInSummary(source, signal);
      if (!panel || !fresh()) return null;
      const observed = await observe.call(source, signal);
      if (!observed || !fresh() || !same(observed, observed)) return null;
      const before = state.parse(observed.state);
      if (!same(observed, proof(before))) return null;
      const { viewedAt, progress, unviewedSuppressed, firstProgressDue } = before;
      if (viewedAt === null) {
        if (progress || unviewedSuppressed || firstProgressDue !== null) return null;
      } else if (!unviewedSuppressed || viewedAt > last ||
        firstProgressDue !== (progress ? null : firstProgressAt(viewedAt)) ||
        (progress && (progress.updatedAt < viewedAt || progress.updatedAt > last))) return null;
      return { panel, before };
    }

    async function oneCommand(input: Command, prior: Disclosure | null): Promise<Result> {
      if (!fresh() || !same(input, input)) return denied;
      const cmd = command.parse(input);
      if (cmd.action === 'progress' && (!prior || prior.state.version !== cmd.version)) return denied;
      const permit: ActionApproval = { scope: 'single-synthetic-agent-action', approved: true, binding, command: cmd };
      const decision = approval.call(source);
      if (!decision) return denied;
      const valid = () => {
        try {
          return fresh() && same(decision, permit) && same(approval.call(source), permit) &&
            (!prior || same(prior.approval, prior.expected));
        } catch { return false; }
      };
      if (!valid()) return denied;
      const checked = await inspect();
      if (!checked || !valid() || cmd.version !== checked.before.version) return denied;
      const { panel, before } = checked;
      const at = last;
      const attemptDate = defaultProgressDate(businessDate.call(source, at), 'Attempted');
      if (!attemptDate || attemptDate === 'hold' || !customer.email || !customer.phone || !customer.name.trim()) return denied;
      let after = before;
      if (cmd.action === 'view') {
        // Intentional reopen keeps the original acknowledgment and schedule.
        if (!before.viewedAt) after = { version: before.version + 1, viewedAt: at,
          unviewedSuppressed: true, firstProgressDue: firstProgressAt(at), progress: null };
      } else {
        if (!before.viewedAt || before.progress || !same(before, prior?.state) ||
          (cmd.status === 'Attempted' && cmd.nextContact !== attemptDate)) return denied;
        after = { ...before, version: before.version + 1, firstProgressDue: null,
          progress: { status: cmd.status, nextContact: cmd.nextContact, updatedAt: at } };
      }
      if (!after.viewedAt || !version.safeParse(after.version).success || !valid()) return denied;
      if (after !== before) {
        const expected = { approval: permit, before, after };
        const change = structuredClone(expected);
        let active = true;
        const allowed = () => active && same(change, expected) && valid();
        // An ambiguous effect permanently closes this adapter.
        stopped = true;
        try {
          if (await commitOnce.call(source, change, allowed, signal) !== 'committed' || !allowed()) return denied;
        } finally { active = false; }
        const independent = await observe.call(source, signal);
        if (!valid() || !same(independent, proof(after))) return denied;
        stopped = false;
      }
      if (cmd.action === 'view') {
        disclosed = { state: structuredClone(after), approval: decision, expected: permit };
      }
      return { kind: 'viewed', referral: { ...panel, version: after.version }, customer: { ...customer },
        viewedAt: after.viewedAt, attemptDate, progress: after.progress };
    }

    return Object.freeze({
      async summary(): Promise<Result> {
        if (busy || stopped) return denied;
        busy = true;
        disclosed = null;
        try {
          const checked = await inspect();
          return checked && fresh() ? { kind: 'summary', referral: { ...checked.panel, version: checked.before.version } } : denied;
        } catch { return denied; } finally { busy = false; }
      },
      async submit(input: Command): Promise<Result> {
        if (busy || stopped) return denied;
        busy = true;
        const prior = disclosed;
        disclosed = null;
        try { return await oneCommand(input, prior); }
        catch { return denied; } finally { busy = false; }
      },
    });
  } catch { return closed; }
}
