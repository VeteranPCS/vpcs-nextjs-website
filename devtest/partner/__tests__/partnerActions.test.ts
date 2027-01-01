import { expect, it, vi } from 'vitest';
import { prepareWebsiteAgentAnswers } from '@/lib/hubspot/websiteAgentAnswers';
import { fixture } from '../../referral/checks/reviewFixture';
import type { CaptureReadback } from '../../referral/captureReadback';
import { createReviewReceiver } from '../../referral/reviewReceiver';
import type { WebsiteStatusAdmission, WebsiteStatusEvidence } from '../../referral/websiteStatus';
import type { SignedInSummarySource } from '../signedInSummary';
import { createPartnerActions, type ActionApproval, type ActionObservation, type PartnerActionSource } from '../partnerActions';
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
    now: () => '2027-01-04T20:00:00.000Z', assignment: () => assignment,
    status: { current: () => gate, read },
  } satisfies SignedInSummarySource;
  const binding = { target, issuer: login.issuer, subject: login.subject, session: login.session, requestId: proof.requestId,
    dealId: grant.dealId, agentId: grant.agentId, assignmentRevision: grant.assignmentRevision };
  const observed: ActionObservation = { source: 'independent-readback', coverage: 'complete', eligible: true, binding,
    state: { version: 1, viewedAt: null, unviewedSuppressed: false, firstProgressDue: null, progress: null } };
  const permit = (cmd: Command): ActionApproval => ({ scope: 'single-synthetic-agent-action',
    approved: true, binding: structuredClone(binding), command: structuredClone(cmd) });
  const approval = vi.fn<PartnerActionSource['approval']>(() => permit(view));
  const observe = vi.fn<PartnerActionSource['observe']>(async () => structuredClone(observed));
  const consumed = new Set<number>();
  const commitOnce = vi.fn<PartnerActionSource['commitOnce']>(async (change, current) => {
    if (!current() || observed.state.version !== change.before.version || consumed.has(change.before.version)) return 'hold';
    consumed.add(change.before.version);
    Object.assign(observed, { state: structuredClone(change.after) });
    return 'committed';
  });
  const provider: PartnerActionSource = { ...source, observe, approval, commitOnce, businessDate: () => '2027-01-04' };
  const open = () => createPartnerActions(provider, controller.signal);
  return { observed, permit, approval, observe, consumed, commitOnce, provider, open,
    login, mappings, read, assignment, proof, source, controller };
}

const view = { action: 'view', version: 1 } as const;
const reopen = { action: 'view', version: 2 } as const;
const attempt = { action: 'progress', version: 2, status: 'Attempted', nextContact: '2027-01-07' } as const;
const denied = { kind: 'unavailable' };
const at = '2027-01-04T20:00:00.000Z';
const viewed = { version: 2, viewedAt: at, unviewedSuppressed: true,
  firstProgressDue: '2027-01-05T15:00:00.000Z', progress: null };

it('Independent QA requires re-open before disclosure to another signed-in session', async () => {
  const f = await setup();
  expect((await f.open().submit(view)).kind).toBe('viewed');
  const second = {session:'second-login'};
  Object.assign(f.login, second);
  Object.assign(f.mappings[0]!.grant, second);
  Object.assign(f.observed.binding, second);
  f.approval.mockReturnValue(f.permit(attempt));
  const newSession = f.open();
  expect((await newSession.summary()).kind).toBe('summary');
  const reply = await newSession.submit(attempt);
  expect({ kind: reply.kind, details: 'customer' in reply, commits:f.commitOnce.mock.calls.length })
    .toEqual({ kind: 'unavailable', details: false, commits:1 });
});

it('requires a verified reopen in the new session, without a second acknowledgment', async () => {
  const f = await setup();
  const original = f.open();
  expect((await original.submit(view)).kind).toBe('viewed');
  for (const row of [f.login, f.mappings[0]!.grant, f.observed.binding]) Object.assign(row, { session: 'new' });
  f.approval.mockReturnValue(f.permit(attempt));
  expect(await original.submit(attempt)).toStrictEqual(denied);
  const port = f.open();
  expect((await port.summary()).kind).toBe('summary');
  f.approval.mockReturnValue(f.permit(reopen));
  expect(await port.submit(reopen)).toMatchObject({ kind: 'viewed', viewedAt: at });
  expect(f.commitOnce).toHaveBeenCalledOnce();
  f.approval.mockReturnValue(f.permit(attempt));
  const replies = await Promise.all([port.submit(attempt), port.submit(attempt)]);
  expect(replies.map(r => r.kind)).toEqual(['viewed', 'unavailable']);
  expect(f.commitOnce).toHaveBeenCalledTimes(2);
  expect(f.commitOnce.mock.calls[1]![0].approval.binding.session).toBe('new');
});

it.each(['GET', 'missing progress approval', 'mutated view decision', 'repurposed decision', 'assignment', 'request',
  'session', 'changed grant', 'changed viewedAt', 'changed version'])(
  'discards the prior disclosure after %s even if the original inputs return', async fault => {
    const f = await setup();
    const port = f.open();
    const approval = f.permit(view);
    f.approval.mockReturnValue(approval);
    expect(await port.submit(view)).toMatchObject({ kind: 'viewed' });
    const snapshot = structuredClone({ login: f.login, assignment: f.assignment, mappings: f.mappings,
      state: f.observed.state, binding: f.observed.binding });
    if (fault === 'GET') expect((await port.summary()).kind).toBe('summary');
    if (fault === 'mutated view decision') Object.assign(approval, { approved: false });
    if (fault === 'assignment') Object.assign(f.assignment, { revision: 'changed' });
    if (fault === 'request') Object.assign(f.observed.binding, { requestId: 'changed' });
    if (fault === 'changed grant') Object.assign(f.mappings[0]!.grant, { approved: false });
    if (fault === 'session') Object.assign(f.login, { session: 'new' });
    if (fault === 'changed viewedAt') Object.assign(f.observed.state, { viewedAt: '2027-01-04T19:59:00.000Z' });
    if (fault === 'changed version') Object.assign(f.observed.state, { version: 3 });
    const cmd = fault === 'changed version' ? { ...attempt, version: 3 } : attempt;
    f.approval.mockReturnValue(fault === 'repurposed decision' ? Object.assign(approval, f.permit(cmd)) :
      fault === 'missing progress approval' ? null : f.permit(cmd));
    expect(await port.submit(cmd)).toStrictEqual(denied);
    Object.assign(f.login, snapshot.login);
    Object.assign(f.assignment, snapshot.assignment);
    Object.assign(f.mappings, snapshot.mappings);
    Object.assign(f.observed, { state: snapshot.state, binding: snapshot.binding });
    f.approval.mockReturnValue(f.permit(attempt));
    expect(await port.submit(attempt)).toStrictEqual(denied);
    expect(f.commitOnce).toHaveBeenCalledOnce();
  });

it('leaves repeated GETs harmless, verifies the single acknowledgment and returns details only on a deliberate action', async () => {
  const f = await setup();
  const port = f.open();
  const panel = { kind: 'summary', referral: { label: 'Agent referral', city: 'Boulder', state: 'CO', version: 1 } };
  expect(await port.summary()).toStrictEqual(panel);
  expect(await port.summary()).toStrictEqual(panel);
  expect(f.commitOnce).not.toHaveBeenCalled();
  expect(f.approval).not.toHaveBeenCalled();
  const [first, second] = await Promise.all([port.submit(view), port.submit(view)]);
  expect(first).toStrictEqual({ kind: 'viewed', referral: { ...panel.referral, version: 2 }, viewedAt: at,
    attemptDate: attempt.nextContact, progress: null,
    customer: { name: 'Alex Example', email: 'alex@example.test', phone: '(202) 555-0100' } });
  expect(second).toStrictEqual(denied);
  expect(f.commitOnce).toHaveBeenCalledOnce();
  expect(f.commitOnce.mock.calls[0]![1]()).toBe(false);
  expect(f.observe).toHaveBeenCalledTimes(4);
  expect(f.observe.mock.invocationCallOrder[3]).toBeGreaterThan(f.commitOnce.mock.invocationCallOrder[0]!);
  expect(f.observed.state).toStrictEqual(viewed);
  expect(await port.summary()).toStrictEqual({ ...panel, referral: { ...panel.referral, version: 2 } });
  expect(await port.submit(attempt)).toStrictEqual(denied);
  expect(f.commitOnce).toHaveBeenCalledOnce();
});

it('requires a new independent approval for progress, retains the first view and supersedes its pending check', async () => {
  const f = await setup();
  const port = f.open();
  expect(await port.submit(view)).toMatchObject({ kind: 'viewed' });
  expect(await f.open().submit(attempt)).toStrictEqual(denied);
  f.approval.mockReturnValue(f.permit(attempt));
  expect(await f.open().submit(attempt)).toStrictEqual(denied);
  const progress = { status: 'Attempted', nextContact: '2027-01-07', updatedAt: at };
  expect(await port.submit(attempt)).toMatchObject({ kind: 'viewed', viewedAt: at, progress });
  expect(f.observed.state).toStrictEqual({ ...viewed, version: 3, progress, firstProgressDue: null });
  expect(await port.submit(attempt)).toStrictEqual(denied);
  expect(await f.open().submit(attempt)).toStrictEqual(denied);
  expect(f.commitOnce).toHaveBeenCalledTimes(2);
});

it('preserves an explicit date without another acknowledgment on deliberate reopen', async () => {
  const f = await setup();
  Object.assign(f.observed, { state: { ...viewed } });
  const port = f.open();
  f.approval.mockReturnValue(f.permit(reopen));
  expect(await port.submit(reopen)).toMatchObject({ kind: 'viewed', viewedAt: at, referral: { version: 2 } });
  expect(f.commitOnce).not.toHaveBeenCalled();
  const selected = { ...attempt, status: 'Meeting scheduled', nextContact: '2027-02-12' } as const;
  f.approval.mockReturnValue(f.permit(selected));
  expect(await port.submit(selected)).toMatchObject({ kind: 'viewed', progress: { nextContact: selected.nextContact } });
  expect(f.commitOnce).toHaveBeenCalledOnce();
});

it('allows one conditional winner across separate coordinators', async () => {
  const f = await setup();
  const replies = await Promise.all([f.open().submit(view), f.open().submit(view)]);
  expect(replies.map(r => r.kind).sort()).toEqual(['unavailable', 'viewed']);
  expect(f.consumed.size).toBe(1);
});

it('withholds progress confirmation on a different next-contact date and never retries', async () => {
  const f = await setup();
  Object.assign(f.observed, { state: { ...viewed } });
  const port = f.open();
  f.approval.mockReturnValue(f.permit(reopen));
  expect(await port.submit(reopen)).toMatchObject({ kind: 'viewed' });
  f.approval.mockReturnValue(f.permit(attempt));
  f.observe.mockResolvedValueOnce(structuredClone(f.observed)).mockImplementationOnce(async () => {
    const copy = structuredClone(f.observed);
    Object.assign(copy.state.progress!, { nextContact: '2027-01-08' });
    return copy;
  });
  expect(await port.submit(attempt)).toStrictEqual(denied);
  expect(await port.submit(attempt)).toStrictEqual(denied);
  expect(f.observe).toHaveBeenCalledTimes(3);
  expect(f.commitOnce).toHaveBeenCalledOnce();
});

it.each(['summary only', 'session', 'subject', 'deal', 'revision', 'target', 'agent', 'request', 'extra fields',
  'role', 'reassigned', 'missing link', 'original changed', 'closed', 'ambiguous role', 'expired', 'version',
  'stale read', 'ineligible', 'no observation', 'progress before view', 'attempted date', 'date', 'forged browser field'])(
  'denies %s before invoking the writer', async fault => {
    const f = await setup();
    const port = f.open();
    const cmd: Command = fault === 'progress before view' ? { ...attempt, version: 1 } :
      fault === 'attempted date' ? { ...attempt, nextContact: '2027-01-08' } :
      fault === 'date' ? { ...attempt, nextContact: '2027-02-29' } : { ...view };
    const permit = f.permit(cmd);
    f.approval.mockReturnValue(permit);
    if (fault === 'summary only') f.approval.mockReturnValue(null);
    if (fault === 'session') Object.assign(permit.binding, { session: 'changed' });
    if (fault === 'subject') Object.assign(permit.binding, { subject: 'other' });
    if (fault === 'deal') Object.assign(permit.binding, { dealId: 'other' });
    if (fault === 'revision') Object.assign(permit.binding, { assignmentRevision: 'changed' });
    if (fault === 'target') Object.assign(permit.binding.target, { environment: 'production' });
    if (fault === 'agent') Object.assign(permit.binding, { agentId: 'other' });
    if (fault === 'request') Object.assign(permit.binding, { requestId: 'other' });
    if (fault === 'extra fields') Object.assign(permit, { another: true });
    if (fault === 'role') Object.assign(f.assignment, { service: 'lender' });
    if (fault === 'reassigned') Object.assign(f.assignment, { revision: 'changed' });
    if (fault === 'missing link') f.proof.observed.links.pop();
    if (fault === 'original changed') Object.assign(f.proof.attribution, { sourceId: 'other' });
    if (fault === 'closed') Object.assign(f.assignment, { open: false });
    if (fault === 'ambiguous role') Object.assign(f.assignment, { agents: ['agent-one', 'another'] });
    if (fault === 'expired') Object.assign(f.login, { expiresAt: at });
    if (fault === 'version') Object.assign(f.observed.state, { version: 3 });
    if (fault === 'stale read') Object.assign(f.observed.binding, { assignmentRevision: 'old' });
    if (fault === 'ineligible') Object.assign(f.observed, { eligible: false });
    if (fault === 'no observation') f.observe.mockResolvedValue(null);
    if (fault === 'attempted date' || fault === 'date') {
      Object.assign(f.observed, { state: { ...viewed } });
      f.approval.mockReturnValue(f.permit(reopen));
      expect(await port.submit(reopen)).toMatchObject({ kind: 'viewed' });
      f.approval.mockReturnValue(permit);
    }
    if (fault === 'forged browser field') Object.assign(cmd, { dealId: 'other' });
    expect(await port.submit(cmd)).toStrictEqual(denied);
    expect(f.commitOnce).not.toHaveBeenCalled();
  });

it.each(['withdrawn', 'lost reply', 'hold', 'different transition', 'wrong actor', 'wrong Deal', 'old state', 'reminders still active',
  'wrong follow-up', 'incomplete', 'missing', 'changed assignment', 'login changed', 'aborted'])(
  'stops permanently without disclosing details after %s', async fault => {
    const f = await setup();
    const port = f.open();
    f.commitOnce.mockImplementationOnce(async ({ after }, current) => {
      if (fault === 'withdrawn') {
        f.approval.mockReturnValue(null);
        expect(current()).toBe(false);
        return 'hold';
      }
      if (fault === 'lost reply') throw Error('uncertain');
      if (fault === 'hold') return 'hold';
      if (fault === 'different transition') Object.assign(after, { version: 3 });
      if (fault !== 'old state') Object.assign(f.observed, { state: structuredClone(after) });
      if (fault === 'wrong actor') Object.assign(f.observed.binding, { subject: 'other' });
      if (fault === 'wrong Deal') Object.assign(f.observed.binding, { dealId: 'other' });
      if (fault === 'reminders still active') Object.assign(f.observed.state, { unviewedSuppressed: false });
      if (fault === 'wrong follow-up') Object.assign(f.observed.state, { firstProgressDue: null });
      if (fault === 'incomplete') Object.assign(f.observed, { coverage: 'partial' });
      if (fault === 'missing') f.observe.mockResolvedValueOnce(null);
      if (fault === 'changed assignment') Object.assign(f.assignment, { revision: 'other' });
      if (fault === 'login changed') Object.assign(f.login, { session: 'other' });
      if (fault === 'aborted') f.controller.abort();
      return 'committed';
    });
    expect(await port.submit(view)).toStrictEqual(denied);
    expect(await port.submit(view)).toStrictEqual(denied);
    expect(f.commitOnce).toHaveBeenCalledOnce();
    expect(f.commitOnce.mock.calls[0]![1]()).toBe(false);
  });
