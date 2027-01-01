import { expect, it, vi } from 'vitest';
import { prepareWebsiteAgentAnswers } from '@/lib/hubspot/websiteAgentAnswers';
import { fixture } from '../../referral/checks/reviewFixture';
import type { CaptureReadback } from '../../referral/captureReadback';
import { createReviewReceiver } from '../../referral/reviewReceiver';
import type { WebsiteStatusAdmission, WebsiteStatusEvidence } from '../../referral/websiteStatus';
import { readVerifiedSummary, type SummarySource } from '../verifiedSummary';

vi.mock('server-only', () => ({}));

// Existing fictional Boulder case. Retained website answers and the later
// independent original/relationship observations enter through separate ports.
async function setup() {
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
  const identity = { subject: 'fictional-agent-user', session: 'fictional-session' };
  const who = { ...identity, expiresAt: '2027-01-04T21:15:00.000Z' };
  const grant = { ...identity, target: structuredClone(target), dealId, agentId, assignmentRevision: 'assignment-one',
    role: 'agent', scope: 'synthetic-summary-only', approved: true } as const;
  const assignment = { target: structuredClone(target), dealId, agents: [agentId], revision: 'assignment-one',
    service: 'agent', active: true, open: true, confirmed: true } as const;
  const controller = new AbortController();
  const read = vi.fn<SummarySource['status']['read']>(async () => proof);
  let admitted = true;
  const source: SummarySource = { principal: () => who, assignment: () => assignment, approval: () => grant,
    now: () => '2027-01-04T20:15:00.000Z', status: { current: () => admitted ? gate : null, read } };
  return { proof, grant, who, assignment, read, controller, withdraw() { admitted = false; },
    summary: () => readVerifiedSummary(source, controller.signal) };
}

it('projects only the verified summary without viewing the lead or exposing any identifiers', async () => {
  const f = await setup();
  const before = structuredClone(f.proof);
  expect(await f.summary()).toStrictEqual({
    kind: 'summary', referral: { label: 'Agent referral', city: 'Boulder', state: 'CO', version: 1 },
  });
  expect(f.read).toHaveBeenCalledTimes(1);
  expect(f.proof).toEqual(before);
  f.withdraw();
  expect(await f.summary()).toEqual({ kind: 'unavailable' });
  expect(f.read).toHaveBeenCalledTimes(1);
});

it.each(['subject', 'session', 'expired', 'approval', 'scope', 'role', 'not confirmed', 'inactive',
  'closed', 'lender', 'multiple', 'none', 'agent', 'revision', 'wrong deal', 'target', 'other account', 'aborted'])(
  'blocks %s before reading the referral', async fault => {
    const f = await setup();
    if (fault === 'subject') f.who.subject = 'different';
    if (fault === 'session') f.who.session = 'different';
    if (fault === 'expired') f.who.expiresAt = '2027-01-04T20:15:00.000Z';
    if (fault === 'approval') Object.assign(f.grant, { approved: false });
    if (fault === 'scope') Object.assign(f.grant, { scope: 'all' });
    if (fault === 'role') Object.assign(f.grant, { role: 'lender' });
    if (fault === 'not confirmed') Object.assign(f.assignment, { confirmed: false });
    if (fault === 'inactive') Object.assign(f.assignment, { active: false });
    if (fault === 'closed') Object.assign(f.assignment, { open: false });
    if (fault === 'lender') Object.assign(f.assignment, { service: 'lender' });
    if (fault === 'multiple') Object.assign(f.assignment, { agents: ['agent-one', 'agent-two'] });
    if (fault === 'none') Object.assign(f.assignment, { agents: [] });
    if (fault === 'agent') Object.assign(f.assignment, { agents: ['agent-two'] });
    if (fault === 'revision') Object.assign(f.assignment, { revision: 1 });
    if (fault === 'wrong deal') Object.assign(f.assignment, { dealId: 'other' });
    if (fault === 'target') Object.assign(f.assignment.target, { environment: 'production' });
    if (fault === 'other account') {
      Object.assign(f.assignment.target, { account: 'other' });
      Object.assign(f.grant.target, { account: 'other' });
    }
    if (fault === 'aborted') f.controller.abort();
    expect(await f.summary()).toEqual({ kind: 'unavailable' });
    expect(f.read).not.toHaveBeenCalled();
  });

it.each(['changed original', 'missing inverse', 'pending', 'switched deal', 'switched agent', 'switched revision',
  'status revoked', 'assignment changed', 'session changed', 'access revoked', 'aborted'])(
  'withholds the summary on %s at readback', async fault => {
    const f = await setup();
    if (fault === 'switched deal') {
      Object.assign(f.assignment, { dealId: 'other' });
      Object.assign(f.grant, { dealId: 'other' });
    }
    if (fault === 'switched agent') {
      Object.assign(f.assignment, { agents: ['other'] });
      Object.assign(f.grant, { agentId: 'other' });
    }
    if (fault === 'switched revision') {
      Object.assign(f.assignment, { revision: 'another' });
      Object.assign(f.grant, { assignmentRevision: 'another' });
    }
    f.read.mockImplementationOnce(async () => {
      if (fault === 'changed original') Object.assign(f.proof.original.results[0]!.values[0]!, { value: 'other' });
      if (fault === 'missing inverse') f.proof.observed.links.pop();
      if (fault === 'pending') {
        const { target, requestId, attempt, reference, source, coverage } = f.proof;
        return { target, requestId, attempt, reference, source, coverage, phase: 'pending' };
      }
      if (fault === 'status revoked') f.withdraw();
      if (fault === 'assignment changed') Object.assign(f.assignment, { revision: 'another' });
      if (fault === 'session changed') f.who.session = 'other';
      if (fault === 'access revoked') Object.assign(f.grant, { approved: false });
      if (fault === 'aborted') f.controller.abort();
      return f.proof;
    });
    expect(await f.summary()).toEqual({ kind: 'unavailable' });
    expect(f.read).toHaveBeenCalledTimes(1);
  });
