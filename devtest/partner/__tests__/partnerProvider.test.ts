import { expect, it, vi } from 'vitest';
import { prepareWebsiteAgentAnswers } from '@/lib/hubspot/websiteAgentAnswers';
import { fixture } from '../../referral/checks/reviewFixture';
import type { CaptureReadback } from '../../referral/captureReadback';
import { createReviewReceiver } from '../../referral/reviewReceiver';
import type { WebsiteStatusAdmission, WebsiteStatusEvidence } from '../../referral/websiteStatus';
import { isDeepStrictEqual as same } from 'node:util';
import type { SignedInSummarySource } from '../signedInSummary';
import { createPartnerActions, type ActionApproval, type ActionObservation, type PartnerActionSource } from '../partnerActions';
import { createPartnerLedger, createPartnerLedgerObserver, partnerCaseDigest, type PartnerLedgerBlob } from '../partnerLedger';
import { partnerPropertyDiff, verifyPartnerProperties, type PartnerPropertyPin,
  type PartnerPropertyRow, type PartnerPropertyCommitment } from '../partnerProperties';
import type { Command } from '../contract';

vi.mock('server-only', () => ({}));

// Existing fictional Boulder case. Retained website answers and the later
// independent original/relationship observations enter through separate ports.
async function syntheticCase() {
  const { input, port, saved } = fixture();
  const { server, choice } = fixture();
  const { href, answers, attempt } = input;
  const { requestId, observed: target } = server.form;
  const website: Parameters<typeof prepareWebsiteAgentAnswers> = [href, choice,
    Object.entries({ ...answers, submission_attempt_id: attempt }), server];
  const prepared = await prepareWebsiteAgentAnswers(...website);
  if (typeof prepared === 'string' || prepared.kind !== 'pending-profile') throw Error('Missing profile');
  expect(await createReviewReceiver(port)(input)).toBe('pending');
  const record = saved[0], admission = port.current();
  if (!record || !admission) throw Error('Missing retained fixture');
  const operator = { website, retained: prepared.retained, reservation: { requestId, target },
    action: { ...JSON.parse(prepared.retained).answers, submission_attempt_id: attempt } };
  const wire = [...prepared.entries, ['submission_attempt_id', attempt] as const];
  const reference = 'e'.repeat(32);
  const gate: WebsiteStatusAdmission = { host: 'vpcs-nextjs-website-example-veteranpcs.vercel.app',
    protected: true, reference, review: { record, admission, operator, wire } };
  const fields = { firstname: 'Alex', lastname: 'Example', email: 'alex@example.test', mobilephone: '2025550100',
    vpcs_destination_state: 'co', vpcs_customer_intake_bucket: 'chose_an_agent', vpcs_destination_base: 'Base B' };
  const native = { ...fields, vpcs_current_base: 'North / A', vpcs_how_heard: 'other',
    vpcs_how_heard_details: 'Résumé night', vpcs_additional_comments: 'First line\nSecond line', synthetic_join: reference };
  type Native = Extract<CaptureReadback['results'][number], {pageUrl: null}>;
  const values: Native['values'] = (Object.keys(native) as (keyof typeof native)[]).map(
    name => ({ name, value: native[name], objectTypeId: '0-1' }));
  const expected = [...wire.slice(0, -1).map(([name, value]) => ({ name, value })),
    { name: 'synthetic_join', value: reference }];
  const conversionId = 'conversion-one', contactId = '201', dealId = '101', agentId = 'agent-one';
  const person = { requestId, customerKey: 'person', contactId };
  const identityEvidence = { ...person, target, source: 'independent-server', coverage: 'complete',
    resolution: 'verified-new-native', revision: 'r1', distinctIdentities: 1, unresolved: 0, conflicts: 0 };
  const customer = { ...person, currentIdentityRevision: 'r1', identityEvidence };
  const regionalOwner = JSON.parse(JSON.parse(server.reviewed).originalSelection).regionalOwner;
  const retainedBinding = JSON.stringify({ identity: target, requestId, optIn: null, regionalOwner, fields });
  const title = 'Alex Example - Boulder, CO';
  const proof: Extract<WebsiteStatusEvidence, {phase: 'spent'}> = {
    source: 'independent-server', coverage: 'complete', phase: 'spent', target, requestId, attempt, reference,
    receipt: { reference, requestId, attempt, conversionId, startMs: 100, endMs: 140, original: structuredClone(record) },
    original: { source: 'independent-server', coverage: 'complete', fromMs: 100, throughMs: 150, expected,
      results: [{ conversionId, submittedAt: 120, pageUrl: null, values }] },
    customer, customerBinding: JSON.stringify(identityEvidence),
    attribution: { contactId, sourceType: 'FORM', sourceId: conversionId, marker: reference, createdMs: 120 },
    spent: { requestId, contactId, dealId, conversionId, attempt, reference },
    expected: { ...customer, dealId, ownerByRegion: { BETH: '42001' }, original: { target,
      retainedBinding, assignmentRevision: 'assignment-one', agentId, areaId: 'city-one',
      city: 'Boulder', state: 'CO', region: 'BETH', title } },
    observed: { source: 'independent-readback', requestId, target, assignmentRevision: 'assignment-one',
      coverage: { customers: 'complete', deals: 'complete', forward: 'complete', reverse: 'complete' },
      customers: [{ stableKey: 'person', contactId }],
      deals: [{ requestId, dealId, service: 'agent', title, owner: '42001', state: 'CO',
        pipeline: 'Customer transactions', stage: 'New Lead', agentStatus: 'Pending' }],
      links: [
        { requestId, from: ['deal', dealId], role: 'customer', to: ['contact', contactId] },
        { requestId, from: ['contact', contactId], role: 'customer-referral', to: ['deal', dealId] },
        { requestId, from: ['deal', dealId], role: 'assigned-agent', to: ['contact', agentId] },
        { requestId, from: ['contact', agentId], role: 'assigned-referral', to: ['deal', dealId] },
        { requestId, from: ['deal', dealId], role: 'transaction-area', to: ['area', 'city-one'] },
        { requestId, from: ['area', 'city-one'], role: 'transaction-referral', to: ['deal', dealId] },
      ] },
  };
  return { gate, proof };
}

async function setup() {
  let now = viewAt;
  const { gate, proof } = await syntheticCase();
  const login = { verified: true, environment: 'isolated-test', issuer: 'https://issuer.example.test',
    subject: 'test-user', session: 'test-session', expiresAt: '2027-01-04T21:00:00.000Z' } as const;
  const target = { environment: 'dev-test', account: 'sample', form: 'intro', revision: 'form-v1' } as const;
  const grant = { target, dealId: '101', agentId: 'agent-one', assignmentRevision: 'assignment-one',
    subject: 'fictional-agent-user', session: 'test-session', scope: 'synthetic-summary-only',
    approved: true, role: 'agent' } as const;
  const row = { issuer: 'https://issuer.example.test', subject: 'test-user', grant };
  const mappings = [row];
  const assignment = { target: structuredClone(target), dealId: '101', revision: 'assignment-one',
    service: 'agent', agents: ['agent-one'], active: true, open: true, confirmed: true } as const;
  const controller = new AbortController();
  const read = vi.fn<SignedInSummarySource['status']['read']>(async () => proof);
  const source = {
    login: vi.fn<SignedInSummarySource['login']>(() => login),
    crosswalk: vi.fn<SignedInSummarySource['crosswalk']>(() => mappings),
    now: () => now, assignment: () => assignment,
    status: { current: () => gate, read },
  } satisfies SignedInSummarySource;
  const binding = { issuer: login.issuer, subject: login.subject, session: login.session,
    requestId: proof.requestId, target, dealId: grant.dealId, agentId: grant.agentId, assignmentRevision: grant.assignmentRevision };
  const selectedDigest = partnerCaseDigest(binding);
  const pathname = 'partner/' + selectedDigest + '.json';
  const slots = new Map<string, { text: string; etag: string }>();
  const get = vi.fn<PartnerLedgerBlob['get']>(async (path, options) => {
    const stored = slots.get(path);
    if (!stored || options.access !== 'private' || options.useCache || options.headers['Accept-Encoding'] !== 'identity') return null;
    return { statusCode: 200, headers: new Headers({ etag: stored.etag }),
      blob: { pathname: path, etag: stored.etag }, stream: new Response(stored.text).body };
  });
  let sequence = 0;
  const put = vi.fn<PartnerLedgerBlob['put']>(async (path, text, options) => {
    const prior = slots.get(path);
    if (path !== pathname || options.access !== 'private' ||
      (options.allowOverwrite ? !prior || options.ifMatch !== prior.etag : !!prior)) throw Error('held');
    const etag = '"e' + ++sequence + '"';
    slots.set(path, { text, etag });
    return { pathname: path, etag };
  });
  const blob = { get, put };
  const pin = { synthetic: [{ dealId: '101', requestId: proof.requestId, active: true }],
    ownerId: '42001', customerPipeline: 'customer', newLeadStage: 'new-lead' };
  let physical: PartnerPropertyRow = {
    source: 'independent-readback', coverage: 'complete', target, id: '101', updatedAt: initialRevision, archived: false,
    assignment: { agentId: 'agent-one', revision: 'assignment-one', soleActiveAgent: true },
    dateOrigin: 'unused-synthetic-blank', properties: {
      vpcs_referral_request_id: proof.requestId, hubspot_owner_id: '42001', pipeline: 'customer', dealstage: 'new-lead',
      vpcs_agent_acceptance_status: 'pending', vpcs_next_contact_date: null, vpcs_updated_by_agent_at: null,
      vpcs_ignored_reminder_count: '1',
    },
  };
  const write = vi.fn((properties: PartnerPropertyCommitment['properties']) => {
    const viewing = physical.dateOrigin === 'unused-synthetic-blank';
    physical = { ...physical, dateOrigin: viewing ? 'first-view' : 'progress', updatedAt: viewing ? viewRevision : progressRevision,
      properties: { ...physical.properties, ...properties } };
    return physical.updatedAt;
  });
  const physicalRead = vi.fn(async () => structuredClone(physical));
  const readback = vi.fn(async () => physicalRead());
  const reopenCheck = vi.fn();

  function worker() {
    const actor = { ...binding, session: login.session };
    let approved: PartnerPropertyPin | null = null;
    let reopened: ActionObservation | null = null;
    let lastObservation: ActionObservation | null = null;
    // The retained acceptance and first progress history are server facts.
    // Each observation reads the actual mock row and the private slot afresh.
    const readState = createPartnerLedgerObserver({
      blob, selectedDigest, caseDigests: [selectedDigest], binding: actor, initialVersion: 1,
      ownerId: pin.ownerId, customerPipeline: pin.customerPipeline, newLeadStage: pin.newLeadStage,
      current: () => !controller.signal.aborted && login.session === actor.session && grant.session === actor.session &&
        login.subject === actor.subject && assignment.confirmed && assignment.active && assignment.open &&
        assignment.dealId === actor.dealId && assignment.revision === actor.assignmentRevision &&
        same(assignment.agents, [actor.agentId]) && source.status.current() === gate,
      observe: physicalRead,
    });
    const observe: PartnerActionSource['observe'] = async signal => {
      lastObservation = await readState(signal);
      return structuredClone(lastObservation);
    };
    const commitOnce: PartnerActionSource['commitOnce'] = async (change, valid, signal) => {
      const admitted = approved;
      if (!admitted || !valid()) return 'hold';
      const before = await physicalRead();
      const properties = partnerPropertyDiff(change, admitted, before);
      if (properties === 'hold' || !valid()) return 'hold';
      let commitment: PartnerPropertyCommitment | null = null;
      const ledger = createPartnerLedger({
        selectedDigest, caseDigests: [selectedDigest], approved: admitted.approval, blob,
        reopened(binding, state) {
          const ok = !!reopened && same(reopened.binding, binding) && same(reopened.state, state);
          reopenCheck(ok);
          return ok;
        },
        async perform(delta, current) {
          if (!same(before, await physicalRead()) || !current()) return 'hold';
          const updatedAt = write(properties);
          commitment = { outcome: 'committed', change: delta, properties, priorUpdatedAt: before.updatedAt, updatedAt };
          return 'committed';
        },
        async readback(delta, current) {
          const after = await readback();
          return current() && verifyPartnerProperties(delta, admitted, before, commitment, after) === 'verified'
            ? 'committed' : 'hold';
        },
      });
      try { return await ledger.commitOnce(change, valid, signal); }
      finally { reopened = null; }
    };
    const session = createPartnerActions({ ...source, observe, commitOnce, businessDate: () => '2027-01-04',
      approval: () => approved?.approval ?? null }, controller.signal);
    return {
      summary() { reopened = null; return session.summary(); },
      admit(command: Command, priorUpdatedAt: string) {
        const approval: ActionApproval = { binding: structuredClone(actor), approved: true,
          scope: 'single-synthetic-agent-action', command: structuredClone(command) };
        approved = { ...pin, priorUpdatedAt, approval };
      },
      async submit(command: Command) {
        const result = await session.submit(command);
        // Only the same server instance's own successful deliberate reopen
        // can attest the cross-session continuation to the private ledger.
        if (command.action === 'view' && result.kind === 'viewed' && result.referral.version === command.version) {
          reopened = structuredClone(lastObservation);
        }
        return result;
      },
    };
  }
  return { worker, write, readback, physicalRead, get, put, slots, pathname, reopenCheck, requestId: proof.requestId,
    advance() { now = progressAt; },
    replaceSession() { for (const x of [login, grant]) Object.assign(x, { session: 'second-login' }); } };
}

const initialRevision = '2027-01-04T19:00:00.000Z';
const viewAt = '2027-01-04T20:00:00.000Z';
const viewRevision = '2027-01-04T20:00:00.100Z';
const progressAt = '2027-01-04T20:30:00.000Z';
const progressRevision = '2027-01-04T20:30:00.100Z';
const view = { action: 'view', version: 1 } as const;
const reopen = { action: 'view', version: 2 } as const;
const update = { action: 'progress', version: 2, status: 'Attempted', nextContact: '2027-01-07' } as const;
const denied = { kind: 'unavailable' };

it.each(['same worker', 'cold worker', 'new session'])(
  'verifies one Boulder request through view and progress in one private entry, %s', async mode => {
    const f = await setup();
    let port = f.worker();
    const summary = { label: 'Agent referral', city: 'Boulder', state: 'CO', version: 1 };
    expect(await port.summary()).toStrictEqual({ kind: 'summary', referral: summary });
    expect(f.slots.size).toBe(0);
    port.admit(view, initialRevision);
    expect(await port.submit(view)).toMatchObject({ kind: 'viewed', viewedAt: viewAt, referral: { version: 2 } });
    expect(f.write).toHaveBeenCalledExactlyOnceWith({
      vpcs_agent_acceptance_status: 'accepted', vpcs_next_contact_date: '2027-01-05',
    });
    const initial = f.slots.get(f.pathname)!.text;
    expect(JSON.parse(initial)).toMatchObject({ step: 'verified-view',
      reserved: { version: 2, viewedAt: viewAt, firstProgressDue: '2027-01-05T15:00:00.000Z' } });
    f.advance();
    if (mode !== 'same worker') {
      if (mode === 'new session') {
        f.replaceSession();
        port.admit(update, viewRevision);
        expect(await port.submit(update)).toStrictEqual(denied);
        expect(await port.summary()).toStrictEqual(denied);
      }
      port = f.worker();
      expect(await port.summary()).toStrictEqual({ kind: 'summary', referral: { ...summary, version: 2 } });
      port.admit(update, viewRevision);
      expect(await port.submit(update)).toStrictEqual(denied);
      port.admit(reopen, viewRevision);
      expect(await port.submit(reopen)).toMatchObject({ kind: 'viewed', viewedAt: viewAt, referral: { version: 2 } });
      expect(f.slots.get(f.pathname)!.text).toBe(initial);
      expect(f.write).toHaveBeenCalledOnce();
    }
    port.admit(update, viewRevision);
    const replies = await Promise.all([port.submit(update), port.submit(update)]);
    expect(replies[0]).toMatchObject({kind: 'viewed', viewedAt: viewAt, referral: { version: 3 },
      progress: { status: 'Attempted', nextContact: '2027-01-07', updatedAt: progressAt } });
    expect(replies[1]).toStrictEqual(denied);
    expect(f.write).toHaveBeenCalledTimes(2);
    expect(f.write).toHaveBeenLastCalledWith({ vpcs_ignored_reminder_count: '0',
      vpcs_next_contact_date: '2027-01-07', vpcs_updated_by_agent_at: progressAt });
    expect(f.readback).toHaveBeenCalledTimes(2);
    expect(f.reopenCheck.mock.calls.length > 0).toBe(mode === 'new session');
    expect(f.slots.size).toBe(1);
    const text = f.slots.get(f.pathname)!.text;
    expect(JSON.parse(text)).toMatchObject({ step: 'verified-progress',
      reserved: { previous: JSON.parse(initial), version: 3 } });
    expect(text).not.toContain(f.requestId);
    expect(f.put.mock.calls.map(([, , opts]) => opts.allowOverwrite ? opts.ifMatch : null))
      .toEqual([null, '"e1"', '"e2"', '"e3"']);
    expect(await f.physicalRead()).toMatchObject({ id: '101', updatedAt: progressRevision, properties: {
      vpcs_referral_request_id: f.requestId, hubspot_owner_id: '42001', vpcs_agent_acceptance_status: 'accepted',
      vpcs_next_contact_date: '2027-01-07', vpcs_updated_by_agent_at: progressAt, vpcs_ignored_reminder_count: '0' } });
    const fresh = f.worker();
    expect(await fresh.summary()).toStrictEqual({ kind: 'summary', referral: { ...summary, version: 3 } });
    fresh.admit(update, viewRevision);
    expect(await fresh.submit(update)).toStrictEqual(denied);
    expect(f.write).toHaveBeenCalledTimes(2);
  });

it.each(['view', 'progress'])('blocks a new login after an uncertain %s, despite the changed physical row', async action => {
  const f = await setup();
  const first = f.worker();
  first.admit(view, initialRevision);
  if (action === 'progress') {
    expect((await first.submit(view)).kind).toBe('viewed');
    f.advance();
    first.admit(update, viewRevision);
  }
  f.readback.mockImplementationOnce(async () => {
    const copy = await f.physicalRead();
    copy.properties.vpcs_referral_request_id = 'different';
    return copy;
  });
  expect(await first.submit(action === 'view' ? view : update)).toStrictEqual(denied);
  expect(JSON.parse(f.slots.get(f.pathname)!.text).step).toBe('pending-' + action);
  const changed = await f.physicalRead();
  expect(changed.properties.vpcs_agent_acceptance_status).toBe('accepted');
  expect(changed.properties.vpcs_updated_by_agent_at).toBe(action === 'view' ? null : progressAt);
  const cold = f.worker();
  cold.admit(view, initialRevision);
  expect(await cold.submit(view)).toStrictEqual(denied);
  f.replaceSession();
  const other = f.worker();
  expect(await other.summary()).toStrictEqual(denied);
  const check = { ...reopen, version: action === 'view' ? 2 : 3 };
  other.admit(check, changed.updatedAt);
  expect(await other.submit(check)).toStrictEqual(denied);
  other.admit(update, viewRevision);
  expect(await other.submit(update)).toStrictEqual(denied);
  expect(f.write).toHaveBeenCalledTimes(action === 'view' ? 1 : 2);
  expect(f.slots.size).toBe(1);
  expect(f.put).toHaveBeenCalledTimes(action === 'view' ? 1 : 3);
});
