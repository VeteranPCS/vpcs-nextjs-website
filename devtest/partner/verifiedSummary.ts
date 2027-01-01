import 'server-only';
import { z } from 'zod';
import { exactObservation as same } from '@/lib/hubspot/intakeReadback';
import { verifiedSummarySelection, type WebsiteStatusPort } from '../referral/websiteStatus';
import type { Result } from './contract';

type Selection = Parameters<typeof verifiedSummarySelection>[2];
type Session = Readonly<{ subject: string; session: string; expiresAt: string }>;
type Approval = Selection & Readonly<{
  subject: string; session: string; scope: 'synthetic-summary-only'; approved: true; role: 'agent';
}>;
type Assignment = Readonly<{
  target: Selection['target']; dealId: string; revision: string; agents: readonly string[];
  service: 'agent' | 'lender'; active: boolean; open: boolean; confirmed: boolean;
}>;

// Separate, server-held fictional observations. Each reader returns null on
// revocation. No browser-provided identity, selector, or access to View Lead.
export type SummarySource = Readonly<{
  principal(): Session | null;
  approval(): Approval | null;
  assignment(): Assignment | null;
  now(): string;
  status: WebsiteStatusPort;
}>;
type SummaryResult = Extract<Result, {kind: 'summary' | 'unavailable'}>;
const unavailable = Object.freeze({kind: 'unavailable'} as const);
const instant = z.iso.datetime({precision: 3});

export async function readVerifiedSummary(source: SummarySource, signal: AbortSignal): Promise<SummaryResult> {
  try {
    if (signal.aborted) return unavailable;
    const { principal, approval, assignment, now, status } = source;
    const { current, read } = status;
    const who = principal.call(source);
    const grant = approval.call(source);
    if (!who || !grant || !same(who, who) || !same(grant, grant) ||
        who.subject !== 'fictional-agent-user' || !who.session.trim() ||
        !instant.safeParse(who.expiresAt).success || grant.target.environment !== 'dev-test') return unavailable;
    const { subject, session, expiresAt } = who;
    const { target, dealId, agentId, assignmentRevision } = structuredClone(grant);
    const selection = { target, dealId, agentId, assignmentRevision };
    const expected = { ...selection, subject, session, scope: 'synthetic-summary-only', approved: true, role: 'agent' };
    const active = { target, dealId, revision: assignmentRevision, agents: [agentId],
      service: 'agent', active: true, open: true, confirmed: true };
    const fresh = () => {
      if (signal.aborted || source.principal !== principal || source.approval !== approval ||
          source.assignment !== assignment || source.now !== now || source.status !== status ||
          status.current !== current || status.read !== read) return false;
      const at = now.call(source);
      return instant.safeParse(at).success && at < expiresAt &&
        same(principal.call(source), { subject, session, expiresAt }) &&
        same(approval.call(source), expected) && same(assignment.call(source), active);
    };
    if (!same(grant, expected) || !fresh()) return unavailable;
    const admitted = current.call(status);
    if (!admitted) return unavailable;
    const bound: WebsiteStatusPort = {
      current: () => fresh() && current.call(status) === admitted ? admitted : null,
      read: async cancellation => bound.current() ? read.call(status, cancellation) : null,
    };
    if (!await verifiedSummarySelection(bound, signal, selection) || !bound.current()) return unavailable;
    // Version is for this read-only presentation, never the assignment revision.
    return Object.freeze({ kind: 'summary', referral: Object.freeze({
      label: 'Agent referral', city: 'Boulder', state: 'CO', version: 1,
    }) } as const);
  } catch { return unavailable; }
}
