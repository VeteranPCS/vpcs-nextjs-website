import 'server-only';
import { defaultProgressDate } from './reminders';
import { z } from 'zod';
import type { Command, PartnerPort, Result } from './contract';
import { firstProgressAt, nextUnviewedAt } from './clock';

// In-memory synthetic Dev Test adapter only. No provider, cookies or global session.
// The authenticated principal and assignment come from independent fixtures.
// Never allow the browser to choose a partner, identity, CRM record or role.
export type OfflinePrincipal = Readonly<{
  subject: string; session: string; expiresAt: string;
}>;
export type OfflineAssignment = Readonly<{
  deal: string; revision: number; active: boolean; agents: readonly string[];
  service: 'agent' | 'lender'; open: boolean;
}>;
export type OfflineFixtures = {
  principal(): OfflinePrincipal | null;
  assignment(deal: string): OfflineAssignment | null;
  now(): string;
  businessDate(at: string): string;
};
type Event = Readonly<{
  action: 'view' | 'progress'; at: string; actor: string; partner: string;
  revision: number; deal: string; version: number;
} & ({action: 'view'} | {action: 'progress'; status: string; nextContact: string})>;
type Progress = Extract<Result,{kind:'viewed'}>['progress'];

const version = z.number().int().nonnegative().safe();
const command = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('view'), version }),
  z.strictObject({ action: z.literal('progress'), version, status: z.enum(['Attempted', 'Meeting scheduled']),
    nextContact: z.iso.date() }),
]);

export const demo = Object.freeze({
  subject: 'fictional-agent-user', partner: 'fictional-agent', deal: 'fictional-boulder-referral',
  revision: 1, handoff: '2027-01-04T20:15:00.000Z',
});
const profile = Object.freeze({ name: 'Alex Example', email: 'alex@example.test', phone: '(202) 555-0100' });
const none = (): Result => ({kind: 'unavailable'});
const instant = z.iso.datetime({precision: 3});

/** Only the test harness constructs a fixture. One instance represents one
 * independently seeded referral. The second assigned service is out of scope.
 * Atomicity below is local to this process. Never use it for distributed writes. */
export function offlineBoulder(source: OfflineFixtures) {
  let version = 1;
  let viewedAt: string | null = null;
  let progress: Progress = null;
  let due: string | null = nextUnviewedAt(demo.handoff, 0);
  let progressDue: string | null = null;
  const events: Event[] = [];
  const { principal, assignment, now, businessDate } = source;
  const summary = () => ({ label: 'Agent referral', city: 'Boulder', state: 'CO', version } as const);

  function session(): PartnerPort {
    const signedIn = principal.call(source);
    const expected = signedIn && { ...signedIn };
    let revoked = false;
    let presented: number | null = null;
    let disclosed: number | null = null;
    function check(): string | null {
      if (revoked) return null;
      try {
        const at = now.call(source);
        const who = principal.call(source);
        const row = assignment.call(source, demo.deal);
        if (principal === source.principal && now === source.now && assignment === source.assignment &&
            instant.safeParse(at).success && at >= (events.at(-1)?.at ?? demo.handoff) &&
            expected && expected.subject === demo.subject && who?.subject === expected.subject &&
            expected.session?.trim() && who.session === expected.session &&
            instant.safeParse(expected.expiresAt).success && who.expiresAt === expected.expiresAt &&
            at < expected.expiresAt && row?.deal === demo.deal && row.revision === demo.revision &&
            row.service === 'agent' && row.active === true && row.open === true &&
            Array.isArray(row.agents) && row.agents.length === 1 && row.agents[0] === demo.partner) return at;
      } catch { /* Any observation gap closes this synthetic session. */ }
      revoked = true;
      return null;
    }

    return Object.freeze({
      async summary(): Promise<Result> {
        disclosed = null;
        if (!check()) return none();
        presented = version;
        return { kind: 'summary', referral: summary() };
      },
      async submit(input: Command): Promise<Result> {
        const parsed = command.safeParse(input);
        if (!parsed.success) return none();
        const cmd = parsed.data;
        const at = check();
        if (!at || cmd.version !== version || businessDate !== source.businessDate) return none();
        // Use the fixture's business calendar rather than the client time zone.
        const attemptDate = defaultProgressDate(businessDate.call(source, at), 'Attempted');
        if (!attemptDate || attemptDate === 'hold') return none();
        // Synchronous compare + transition. No await between the assignment
        // observation and commit. Previous summaries cannot reopen details.
        const actor = { at, actor: demo.subject, partner: demo.partner, deal: demo.deal, revision: demo.revision };
        if (cmd.action === 'view') {
          if (presented !== version) return none();
          presented = null;
          if (!viewedAt) {
            const next = firstProgressAt(at);
            viewedAt = at;
            due = null;
            progressDue = next;
            events.push({ ...actor, action: 'view', version: ++version });
          }
        } else {
          if (!viewedAt || disclosed !== version) return none();
          if (cmd.status === 'Attempted' && cmd.nextContact !== attemptDate) return none();
          progress = { status: cmd.status, nextContact: cmd.nextContact, updatedAt: at };
          // The explicit date supersedes the first automatic request. Preserve
          // the supplied calendar date, without inferring another interval.
          progressDue = null;
          events.push({ ...actor, action: 'progress', status: cmd.status, nextContact: cmd.nextContact, version: ++version });
        }
        disclosed = version;
        return { kind: 'viewed', referral: summary(), viewedAt, attemptDate, customer: { ...profile },
          progress: progress && { ...progress } };
      },
    });
  }
  return Object.freeze({
    session,
    // Test observer only. No receipt, message or timer is dispatched.
    observe: () => structuredClone({ deal: demo.deal, version, viewedAt, due, progressDue, progress, events }),
  });
}
