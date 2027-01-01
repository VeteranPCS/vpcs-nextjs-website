import { expect, it, vi } from 'vitest';
import { prepareWebsiteAgentAnswers } from '@/lib/hubspot/websiteAgentAnswers';
import { fixture } from '../../referral/checks/reviewFixture';
import type { CaptureReadback } from '../../referral/captureReadback';
import { createReviewReceiver } from '../../referral/reviewReceiver';
import type { WebsiteStatusAdmission, WebsiteStatusEvidence } from '../../referral/websiteStatus';
import { readSignedInSummary, type SignedInSummarySource } from '../signedInSummary';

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
  return { login, row, mappings, grant, read, assignment, proof, source, controller,
    panel: () => readSignedInSummary(source, controller.signal) };
}

it('joins one verified fictional referral and returns only the three presentation fields', async () => {
  const f = await setup();
  const before = structuredClone(f.proof);
  const panel = await f.panel();
  expect(panel).toStrictEqual({ label: 'Agent referral', city: 'Boulder', state: 'CO' });
  expect(Object.isFrozen(panel)).toBe(true);
  expect(f.read).toHaveBeenCalledExactlyOnceWith(f.controller.signal);
  expect(f.proof).toEqual(before);
  f.source.login.mockReturnValue(null);
  expect(await f.panel()).toBeNull();
  expect(f.read).toHaveBeenCalledTimes(1);
});

it.each(['signed out', 'unverified', 'different environment', 'expired', 'blank issuer', 'wrong issuer',
  'wrong subject', 'wrong session', 'no mapping', 'duplicate mapping', 'revoked approval', 'wrong alias',
  'expanded scope', 'different role', 'changed assignment', 'port failure', 'cancelled'])(
  'does not read a referral on %s', async fault => {
    const f = await setup();
    if (fault === 'signed out') f.source.login.mockReturnValue(null);
    if (fault === 'unverified') Object.assign(f.login, { verified: false });
    if (fault === 'different environment') Object.assign(f.login, { environment: 'production' });
    if (fault === 'expired') Object.assign(f.login, { expiresAt: f.source.now() });
    if (fault === 'blank issuer') {
      Object.assign(f.login, { issuer: ' ' });
      f.row.issuer = ' ';
    }
    if (fault === 'wrong issuer') f.row.issuer = 'https://other.example.test';
    if (fault === 'wrong subject') f.row.subject = 'someone-else';
    if (fault === 'wrong session') Object.assign(f.grant, { session: 'other-session' });
    if (fault === 'no mapping') f.mappings.pop();
    if (fault === 'duplicate mapping') f.mappings.push(structuredClone(f.row));
    if (fault === 'revoked approval') Object.assign(f.grant, { approved: false });
    if (fault === 'wrong alias') Object.assign(f.grant, { subject: f.login.subject });
    if (fault === 'expanded scope') Object.assign(f.grant, { scope: 'view' });
    if (fault === 'different role') Object.assign(f.grant, { role: 'lender' });
    if (fault === 'changed assignment') Object.assign(f.assignment, { revision: 'another' });
    if (fault === 'port failure') f.source.crosswalk.mockImplementation(() => { throw Error('unavailable'); });
    if (fault === 'cancelled') f.controller.abort();
    expect(await f.panel()).toBeNull();
    expect(f.read).not.toHaveBeenCalled();
  });

it.each(['login revoked', 'mapping revoked', 'session and mapping replaced', 'assignment changed',
  'wrong Deal', 'missing link', 'wrong original', 'aborted'])('withholds the panel after %s', async fault => {
  const f = await setup();
  f.read.mockImplementationOnce(async () => {
    if (fault === 'login revoked') f.source.login.mockReturnValue(null);
    if (fault === 'mapping revoked') f.source.crosswalk.mockReturnValue(null);
    if (fault === 'session and mapping replaced') {
      Object.assign(f.login, { session: 'new' });
      Object.assign(f.grant, { session: 'new' });
    }
    if (fault === 'assignment changed') Object.assign(f.assignment, { agents: ['other'] });
    if (fault === 'wrong Deal') Object.assign(f.proof.spent, { dealId: 'other' });
    if (fault === 'missing link') f.proof.observed.links.pop();
    if (fault === 'wrong original') Object.assign(f.proof.attribution, { sourceId: 'changed' });
    if (fault === 'aborted') f.controller.abort();
    return f.proof;
  });
  expect(await f.panel()).toBeNull();
  expect(f.read).toHaveBeenCalledTimes(1);
});
