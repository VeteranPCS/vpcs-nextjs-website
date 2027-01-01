import { expect, it, vi } from 'vitest';
import { fixture } from '../../referral/checks/reviewFixture';
import { createReviewReceiver } from '../../referral/reviewReceiver';
import type { WebsiteStatusAdmission } from '../../referral/websiteStatus';
import { createPartnerActions, type ActionApproval } from '../partnerActions';
import { createPartnerLedger, createPartnerLedgerObserver, partnerCaseDigest, type PartnerLedgerBlob } from '../partnerLedger';
import type { PartnerPropertyRow } from '../partnerProperties';
import { createPartnerResume, type PartnerResumeInputs } from '../partnerResume';
import type { Command } from '../contract';

vi.mock('server-only', () => ({}));
// The initial referral was accepted before the view. Provider-level tests cover
// the underlying capture, marker and association evidence.
vi.mock('../../referral/websiteStatus', () => ({ verifiedSummarySelection: async () => true }));

const view = { action: 'view', version: 1 } as const;
const reopen = { action: 'view', version: 2 } as const;
const progress = { action: 'progress', version: 2, status: 'Attempted', nextContact: '2027-01-07' } as const;
const denied = { kind: 'unavailable' };

async function setup() {
  const { input, server, choice, saved, port } = fixture();
  expect(await createReviewReceiver(port)(input)).toBe('pending');
  const record = saved[0]!;
  const { requestId } = record;
  const target = server.form.observed;
  const gate: WebsiteStatusAdmission = {
    host: 'vpcs-nextjs-website-example-veteranpcs.vercel.app', protected: true, reference: 'e'.repeat(32),
    review: { record, admission: port.current()!, wire: record.callback, operator: {
      website: [input.href, choice, record.callback, server], retained: record.retained, action: record.action,
      reservation: { requestId, target },
    } },
  };
  const pin = { target, dealId: '101', agentId: 'agent-one', assignmentRevision: 'assignment-one' };
  const issuer = 'https://issuer.example.test', subject = 'test-user';
  const selectedDigest = partnerCaseDigest({ ...pin, issuer, subject, requestId, session: 'one' });
  const controller = new AbortController();
  let text = '', etag = '', seq = 0;
  const get = vi.fn<PartnerLedgerBlob['get']>(async pathname => !text ? null : ({
    statusCode: 200, blob: { pathname, etag }, headers: new Headers({ etag }), stream: new Response(text).body,
  }));
  const put = vi.fn<PartnerLedgerBlob['put']>(async (pathname, bytes, options) => {
    if (options.allowOverwrite ? etag !== options.ifMatch : !!text) throw Error('collision');
    text = bytes;
    etag = '"rev' + ++seq + '"';
    return { pathname, etag };
  });
  const slot = { selectedDigest, caseDigests: [selectedDigest], blob: { get, put } };
  const row: PartnerPropertyRow = {
    target, source: 'independent-readback', coverage: 'complete', id: pin.dealId,
    assignment: { agentId: pin.agentId, revision: pin.assignmentRevision, soleActiveAgent: true },
    updatedAt: '2027-01-04T19:00:00.000Z', archived: false, dateOrigin: 'unused-synthetic-blank',
    properties: {
      vpcs_referral_request_id: requestId, hubspot_owner_id: '42001', pipeline: 'customer', dealstage: 'new-lead',
      vpcs_agent_acceptance_status: 'pending', vpcs_next_contact_date: null, vpcs_updated_by_agent_at: null,
      vpcs_ignored_reminder_count: '0',
    },
  };
  const observe = vi.fn(async () => structuredClone(row));
  const readback = vi.fn(async () => 'committed' as 'committed' | 'hold');
  const effects: Command[] = [];
  let active = true;
  function request(session: string, cmd: Command): PartnerResumeInputs {
    const binding = { ...pin, issuer, subject, session, requestId };
    const grant = { ...pin, subject: 'fictional-agent-user', session, scope: 'synthetic-summary-only',
      approved: true, role: 'agent' } as const;
    const decision = (command: Command): ActionApproval => ({
      scope: 'single-synthetic-agent-action', approved: true, binding, command,
    });
    const approved = decision(cmd);
    const { commitOnce } = createPartnerLedger({ ...slot, approved, readback, async perform(change, allowed) {
      if (!allowed()) return 'hold';
      effects.push(change.approval.command);
      const { progress: saved, firstProgressDue } = change.after;
      Object.assign(row, { dateOrigin: saved ? 'progress' : 'first-view' });
      Object.assign(row.properties, { vpcs_agent_acceptance_status: 'accepted',
        vpcs_next_contact_date: saved?.nextContact ?? firstProgressDue?.slice(0, 10),
        vpcs_updated_by_agent_at: saved?.updatedAt ?? null });
      return 'committed';
    } });
    return {
      ledger: { ...slot, binding, initialVersion: 1, ownerId: '42001', customerPipeline: 'customer',
        newLeadStage: 'new-lead', current: () => active, observe },
      source: {
        login: () => ({ issuer, subject, session, verified: true, environment: 'isolated-test',
          expiresAt: '2027-01-04T21:00:00.000Z' }),
        crosswalk: () => [{ issuer, subject, grant }],
        assignment: () => ({ target, revision: pin.assignmentRevision, dealId: pin.dealId,
          agents: [pin.agentId], active: true, open: true, confirmed: true, service: 'agent' }),
        status: { current: () => gate, read: async () => null },
        now: () => cmd.action === 'view' ? '2027-01-04T20:00:00.000Z' : '2027-01-04T20:30:00.000Z',
        approval: () => approved, commitOnce, businessDate: () => '2027-01-04',
      },
      reopen: () => decision(reopen),
    };
  }
  const first = request('one', view);
  const start = () => createPartnerActions({ ...first.source,
    observe: createPartnerLedgerObserver(first.ledger) }, controller.signal).submit(view);
  const cold = (session = 'one', overrides: Partial<PartnerResumeInputs> = {}) =>
    createPartnerResume({ ...request(session, progress), ...overrides }, controller.signal);
  return { start, cold, effects, row, put, readback, get, observe, controller,
    bytes: () => text, revoke() { active = false; }, revise() { etag = '"other"'; } };
}

it('resumes a completed View in a new request for the same login and commits progress once', async () => {
  const f = await setup();
  expect((await f.start()).kind).toBe('viewed');
  const saved = f.bytes();
  const port = f.cold();
  const [done, duplicate] = await Promise.all([port.submit(progress), port.submit(progress)]);
  expect(done).toMatchObject({ kind: 'viewed', referral: { version: 3 }, viewedAt: '2027-01-04T20:00:00.000Z',
    progress: { status: 'Attempted', nextContact: progress.nextContact, updatedAt: '2027-01-04T20:30:00.000Z' } });
  expect(duplicate).toEqual(denied);
  expect(await f.cold().submit(progress)).toEqual(denied);
  expect(f.effects).toEqual([view, progress]);
  expect(f.put).toHaveBeenCalledTimes(4);
  expect(JSON.stringify(JSON.parse(f.bytes()).reserved.previous)).toBe(saved);
});

it('never starts a View or returns internal details to a different session or unapproved request', async () => {
  const f = await setup();
  expect(await f.cold().submit(progress)).toEqual(denied);
  expect(f.effects).toEqual([]);
  expect((await f.start()).kind).toBe('viewed');
  expect(await f.cold().summary()).toEqual(denied);
  expect(await f.cold().submit(reopen)).toEqual(denied);
  expect(await f.cold('two').submit(progress)).toEqual(denied);
  expect(await f.cold('one', { reopen: () => null }).submit(progress)).toEqual(denied);
  expect(await f.cold().submit({ ...progress, nextContact: '2027-01-08' })).toEqual(denied);
  expect(f.effects).toEqual([view]);
  expect(f.put).toHaveBeenCalledTimes(2);
});

it.each(['pending', 'wrong row', 'different date', 'withdrawn', 'new version', 'abort'])(
  'requires current physical and same-session receipt evidence on %s', async fault => {
    const f = await setup();
    if (fault === 'pending') f.readback.mockResolvedValueOnce('hold');
    expect((await f.start()).kind).toBe(fault === 'pending' ? 'unavailable' : 'viewed');
    const prior = f.bytes();
    if (fault === 'wrong row') f.row.properties.vpcs_referral_request_id = 'other';
    if (fault === 'different date') f.row.properties.vpcs_next_contact_date = '2027-01-06';
    if (fault === 'withdrawn' || fault === 'new version' || fault === 'abort') {
      f.observe.mockImplementationOnce(async () => {
        if (fault === 'withdrawn') f.revoke();
        if (fault === 'new version') f.revise();
        if (fault === 'abort') f.controller.abort();
        return structuredClone(f.row);
      });
    }
    expect(await f.cold().submit(progress)).toStrictEqual(denied);
    expect(f.effects).toEqual([view]);
    expect(f.bytes()).toBe(prior);
  });

it('returns only a hold after lost progress readback, including on a new request', async () => {
  const f = await setup();
  expect((await f.start()).kind).toBe('viewed');
  f.readback.mockResolvedValueOnce('hold');
  expect(await f.cold().submit(progress)).toEqual(denied);
  expect(await f.cold().submit(progress)).toEqual(denied);
  expect(f.effects).toEqual([view, progress]);
  expect(JSON.parse(f.bytes()).step).toBe('pending-progress');
});
