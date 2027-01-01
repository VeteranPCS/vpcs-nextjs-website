import { expect, it, vi } from 'vitest';
import { prepareWebsiteAgentAnswers } from '@/lib/hubspot/websiteAgentAnswers';
import { fixture } from '../../referral/checks/reviewFixture';
import type { CaptureReadback } from '../../referral/captureReadback';
import { createReviewReceiver } from '../../referral/reviewReceiver';
import type { WebsiteStatusAdmission, WebsiteStatusEvidence } from '../../referral/websiteStatus';
import type { SignedInSummarySource } from '../signedInSummary';
import { createPartnerHttp } from '../partnerHttp';
import { partnerCaseDigest, type PartnerLedgerBlob } from '../partnerLedger';
import type { PartnerPropertyRow } from '../partnerProperties';
import { createPartnerProvider, type PartnerDecision, type PartnerProviderInputs, type PartnerPatch } from '../partnerProvider';
import type { Command } from '../contract';

const initialRevision = '2027-01-04T19:00:00.000Z';
const viewAt = '2027-01-04T20:00:00.000Z';
const viewRevision = '2027-01-04T20:00:00.100Z';
const progressAt = '2027-01-04T20:30:00.000Z';
const progressRevision = '2027-01-04T20:30:00.100Z';
const view = { action: 'view', version: 1 } as const;
const reopen = { action: 'view', version: 2 } as const;
const update = { action: 'progress', version: 2, status: 'Attempted', nextContact: '2027-01-07' } as const;
const denied = { kind: 'unavailable' };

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
  const observe = vi.fn(async () => structuredClone(physical));
  const readback = vi.fn(async () => structuredClone(physical));
  const patchOnce = vi.fn(async (patch: PartnerPatch, current: () => boolean, signal: AbortSignal) => {
    if (!current() || signal.aborted || patch.dealId !== physical.id || patch.priorUpdatedAt !== physical.updatedAt)
      throw Error('stale');
    const viewing = physical.dateOrigin === 'unused-synthetic-blank';
    physical = { ...physical, dateOrigin: viewing ? 'first-view' : 'progress', updatedAt: viewing ? viewRevision : progressRevision,
      properties: { ...physical.properties, ...patch.properties } };
    return { ...patch, outcome: 'committed' as const, updatedAt: physical.updatedAt };
  });

  // A separate server decision for each command, set by the test before any
  // request. Nothing in the mock reads identity or approval from the browser.
  const approve = (command: Command) => ({ scope: 'single-synthetic-agent-action' as const,
    approved: true as const, binding, command });
  let decision: PartnerDecision | null = null;
  function admit(command: Command | null, priorUpdatedAt: string, change: Partial<PartnerDecision> = {}) {
    decision = structuredClone({ ...pin, host: gate.host, initialVersion: 1, binding, priorUpdatedAt,
      approval: command && approve(command), reopen: command?.action === 'progress' ? approve(reopen) : null, ...change });
  }
  const ports: PartnerProviderInputs = { source, signedDecision: () => decision,
    businessDate: () => '2027-01-04', blob, observe, patchOnce, readback };
  const resolve = vi.fn(async (request: Request) => request.signal.aborted ? null : ports);
  const route = createPartnerHttp({ host: gate.host, authorize: createPartnerProvider(resolve) });
  async function send(command: Command | null) {
    const origin = 'https://' + gate.host;
    const method = command ? 'POST' : 'GET';
    const response = await route[method](new Request(origin + '/api/v1/hubspot/agent-actions', {
      method, headers: { host: gate.host, origin, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' },
      body: command ? JSON.stringify(command) : undefined,
    }));
    const data = await response.json();
    if (response.status !== 200) expect(data).toStrictEqual(denied);
    return data;
  }
  async function open() {
    admit(view, initialRevision);
    expect(await send(view)).toMatchObject({ kind: 'viewed', viewedAt: viewAt, referral: { version: 2 }, progress: null });
    now = progressAt;
  }
  return { send, admit, open, observe, readback, patchOnce, proof, login, assignment, binding, pin, put, resolve, ports,
    revoke() { decision = null; }, receipt() { return JSON.parse(slots.get(pathname)!.text); } };
}

it('uses a read-only summary and discloses only after a committed View and independent physical readback', async () => {
  const f = await setup();
  f.admit(null, initialRevision);
  expect(await f.send(null)).toStrictEqual({ kind: 'summary',
    referral: { label: 'Agent referral', city: 'Boulder', state: 'CO', version: 1 } });
  expect(await f.send(view)).toStrictEqual(denied);
  expect(f.patchOnce).not.toHaveBeenCalled();
  expect(f.put).not.toHaveBeenCalled();
  await f.open();
  expect(f.patchOnce.mock.calls[0]?.[0]).toStrictEqual({ dealId: '101', priorUpdatedAt: initialRevision,
    properties: { vpcs_agent_acceptance_status: 'accepted', vpcs_next_contact_date: '2027-01-05' } });
  expect(f.readback).toHaveBeenCalledOnce();
  expect(f.receipt().step).toBe('verified-view');
  expect(f.resolve.mock.calls.every(args => args.length === 1)).toBe(true);
});

it('resumes the verified view across requests, applies only one sparse progress change and never repeats after loss', async () => {
  const f = await setup();
  await f.open();
  f.admit(update, viewRevision);
  const responses = await Promise.all([f.send(update), f.send(update)]);
  expect(responses.filter(v => v.kind === 'viewed')).toHaveLength(1);
  expect(responses.filter(v => v.kind === 'unavailable')).toHaveLength(1);
  expect(f.patchOnce.mock.calls[1]?.[0]).toStrictEqual({ dealId: '101', priorUpdatedAt: viewRevision,
    properties: { vpcs_next_contact_date: update.nextContact, vpcs_updated_by_agent_at: progressAt, vpcs_ignored_reminder_count: '0' } });
  expect(f.receipt().step).toBe('verified-progress');
  const claimAttempts = f.put.mock.calls.length;
  expect(await f.send(update)).toStrictEqual(denied);
  const fresh = { action: 'view', version: 3 } as const;
  f.admit(fresh, progressRevision);
  expect(await f.send(fresh)).toMatchObject({ kind: 'viewed', viewedAt: viewAt,
    progress: { updatedAt: progressAt, nextContact: update.nextContact } });
  expect(f.patchOnce).toHaveBeenCalledTimes(2);
  // Concurrent conditional writers can race. Only one may advance the
  // verified view, and subsequent requests cannot issue another claim.
  expect(f.put.mock.settledResults.filter(r => r.type === 'fulfilled')).toHaveLength(4);
  expect(f.put).toHaveBeenCalledTimes(claimAttempts);
});

it.each(['missing decision', 'host', 'identity', 'session', 'login', 'case', 'revision', 'assignment', 'prior',
  'relationship', 'owner', 'reader', 'observation drift', 'revoked'])('denies %s without a patch', async fault => {
  const f = await setup();
  if (fault !== 'missing decision') f.admit(view, initialRevision);
  if (fault === 'host') f.admit(view, initialRevision, { host: 'vpcs-nextjs-website-other-veteranpcs.vercel.app' });
  if (fault === 'identity') Object.assign(f.login, { subject: 'other-user' });
  if (fault === 'session') Object.assign(f.login, { session: 'other-session' });
  if (fault === 'login') Object.assign(f.login, { verified: false });
  if (fault === 'case') f.admit(view, initialRevision, { synthetic: [...f.pin.synthetic,
    { requestId: '30303030-3131-4141-8181-323232323232', dealId: '123', active: true }] });
  if (fault === 'revision') f.admit(view, initialRevision, { binding: { ...f.binding, assignmentRevision: 'different' } });
  if (fault === 'assignment') Object.assign(f.assignment, { active: false });
  if (fault === 'prior') f.admit(view, viewRevision);
  if (fault === 'relationship') Object.assign(f.proof.observed, { links: f.proof.observed.links.slice(1) });
  if (fault === 'owner') f.admit(view, initialRevision, { ownerId: '999' });
  if (fault === 'reader') Object.assign(f.ports, { readback: f.observe });
  if (fault === 'observation drift' || fault === 'revoked') {
    const initial = await f.observe();
    f.observe.mockResolvedValueOnce(initial).mockImplementationOnce(async () => {
      if (fault === 'revoked') f.revoke();
      return { ...initial, updatedAt: fault === 'revoked' ? initial.updatedAt : viewRevision };
    });
  }
  expect(await f.send(view)).toStrictEqual(denied);
  expect(f.patchOnce).not.toHaveBeenCalled();
});

it.each(['no reopening approval', 'changed command', 'lost readback', 'withdrawn'])(
  'holds uncertain progress after %s', async fault => {
    const f = await setup();
    await f.open();
    f.admit(update, viewRevision, fault === 'no reopening approval' ? { reopen: null } : {});
    const effect = fault === 'lost readback' || fault === 'withdrawn';
    if (effect) {
      const stale = await f.observe();
      f.readback.mockImplementationOnce(async () => {
        if (fault === 'withdrawn') f.revoke();
        return stale;
      });
    }
    expect(await f.send(fault === 'changed command' ? { ...update, status: 'Meeting scheduled' } : update)).toStrictEqual(denied);
    expect(f.receipt().step).toBe(effect ? 'pending-progress' : 'verified-view');
    if (effect) {
      f.admit(update, viewRevision);
      expect(await f.send(update)).toStrictEqual(denied);
      f.admit(reopen, progressRevision);
      expect(await f.send(reopen)).toStrictEqual(denied);
    }
    expect(f.patchOnce).toHaveBeenCalledTimes(effect ? 2 : 1);
  });
