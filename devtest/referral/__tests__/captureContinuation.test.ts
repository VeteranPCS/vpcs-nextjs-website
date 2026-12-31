import { expect, it, vi } from 'vitest';
import { prepareWebsiteAgentAnswers } from '@/lib/hubspot/websiteAgentAnswers';
import { makeBoulderCapture, type CaptureEvidence } from '../boulderCaptureServer';
import { createCaptureContinuation, type CaptureContinuation, type CaptureContinuationPort } from '../captureContinuation';
import type { CaptureReadback } from '../captureReadback';
import type { OperatorReview } from '../compareOperatorReview';
import { fixture } from '../checks/reviewFixture';

vi.mock('server-only', () => ({}));

// Existing synthetic selection with decimal provider IDs for the Deal builder.
function review() {
  const sample = fixture();
  const { server } = sample;
  const { choice, originalSelection } = JSON.parse(server.reviewed);
  const selection = JSON.parse(originalSelection);
  selection.binding.contact = '202';
  selection.transaction.areaId = '301';
  Object.assign(server.current.assignment, { agentId: '202' });
  Object.assign(server.current.area, { areaId: '301' });
  Object.assign(server, { reviewed: JSON.stringify({ choice, originalSelection: JSON.stringify(selection) }) });
  const resolve = server.directory.resolverForCard;
  server.directory.resolverForCard = () => {
    const original = resolve();
    return Object.defineProperty(() => ({ ...original(), contact: '202' }), 'matchesTarget', {
      value: Object.getOwnPropertyDescriptor(original, 'matchesTarget')?.value,
    });
  };
  return sample;
}

async function captured(lost = true) {
  const { input, port } = review();
  const { choice, server } = review();
  const { attempt, href, answers } = input;
  const admission = port.current()!;
  const callback = Object.entries({ ...answers, submission_attempt_id: attempt });
  const website: OperatorReview['operator']['website'] = [href, choice, callback, server];
  const prepared = await prepareWebsiteAgentAnswers(...website);
  if (typeof prepared === 'string' || prepared.kind !== 'pending-profile') throw Error('Preparation failed');
  const { requestId, observed: target } = server.form;
  const operator = { website, retained: prepared.retained,
    action: { ...JSON.parse(prepared.retained).answers, submission_attempt_id: attempt },
    reservation: { requestId, target } };
  const wire: OperatorReview['wire'] = [...prepared.entries, ['submission_attempt_id', attempt]];
  const reference = 'e'.repeat(32);
  const approval = { admission, operator, wire, reference };
  const conversionId = 'conversion-one';
  const startMs = 100;
  const endMs = 140;
  const submittedAt = 120;
  const throughMs = 150;
  let receipt!: CaptureEvidence;
  let expected: CaptureReadback['expected'] = [];
  const originals = { coverage: 'complete', throughMs,
    results: [{ conversionId, submittedAt, pageUrl: '', values: [] as CaptureReadback['expected'] }] } as const;
  const capture = makeBoulderCapture({
    current: () => approval,
    async claimOnce(_, fields, fresh) { expected = structuredClone([...fields]); return fresh(); },
    async ready(fresh) { return fresh(); },
    async submitOnce(fields) {
      originals.results[0].values.push(...structuredClone([...fields]).reverse());
      if (lost) throw Error('Lost reply');
      return { startMs, endMs };
    },
    async interrupted() { return { startMs, observedMs: endMs }; },
    async originals() { return { ...originals, results: [...originals.results] }; },
    async verifyContact(value, fresh) { receipt = value; return fresh(); },
  });
  expect(await capture(input)).toBe(lost ? 'recovered' : 'accepted');
  const original: CaptureReadback = { source: 'independent-server', ...originals, results: [...originals.results],
    expected, fromMs: startMs };
  const person = { requestId, customerKey: 'person', contactId: '201' };
  const identityEvidence = { ...person, target, source: 'independent-server', coverage: 'complete',
    resolution: 'verified-new-native', revision: 'r1', distinctIdentities: 1, unresolved: 0, conflicts: 0 };
  const customer = { ...person, currentIdentityRevision: 'r1', identityEvidence };
  const customerBinding = JSON.stringify(identityEvidence);
  const { originalSelection } = JSON.parse(server.reviewed);
  const fields = { firstname: 'Alex', lastname: 'Example', email: 'alex@example.test', mobilephone: '2025550100',
    vpcs_destination_state: 'co', vpcs_customer_intake_bucket: 'chose_an_agent' as const, vpcs_destination_base: 'Base B' };
  const accepted = { source: 'independent-server', status: 'accepted', matches: 1, originalSelection, customerBinding,
    binding: { identity: target, requestId, optIn: null, regionalOwner: JSON.parse(originalSelection).regionalOwner, fields } } as const;
  const settlement = { source: 'independent-server', coverage: 'complete', status: 'settled-no-effect', target,
    requestId, attempt, reference, startMs, endMs, throughMs, submittedAt, byRequest: [{ requestId, conversionId }],
    byConversion: [{ requestId, conversionId }], originalSelection, customerBinding, role: 'customer', claim: 'absent',
    requestDeals: [], customerDeals: [], pendingWriters: [] } as const;
  const configured = { uniqueDealProperty: 'vpcs_referral_request_id',
    lifecycle: { target, service: 'agent', pipeline: 'sample-pipe', stage: 'sample-stage' },
    relationships: { requestId, target, customerId: '201', agentId: '202', areaId: '301', areaObjectType: '2-900001',
      forward: { default: 11, customer: 21, agent: 22 }, reverse: { default: 12, customer: 23, agent: 24 },
      toArea: { category: 'USER_DEFINED', typeId: 31 }, fromArea: { category: 'USER_DEFINED', typeId: 32 } } } as const;
  const proof = { receipt, original, settlement, customer, accepted, configured, verified: structuredClone(configured) };
  const source = { review: { record: structuredClone(receipt.original), admission, operator, wire }, proof } satisfies CaptureContinuation;
  let current = true;
  const createIfAbsent = vi.fn<CaptureContinuationPort['claims']['createIfAbsent']>(
    async (id, claim) => ({ status: 'created' as const, requestId: id, claim }));
  const handoff = vi.fn<CaptureContinuationPort['handoff']>(async () => {});
  const grant = vi.fn<CaptureContinuationPort['grant']>(winner => ({ source: 'durable-claim', status: 'initial-grant',
    holderId: winner.holderId, retained: winner.retained, customerBinding }));
  const runtime = { current: () => current ? source : null, claims: { createIfAbsent }, grant, handoff };
  return { resume: createCaptureContinuation(runtime), createIfAbsent, handoff, grant, source, proof,
    withdraw: () => { current = false; } };
}

it.each([true, false])('hands off one scoped command after independent evidence, lost=%s', async lost => {
  const { resume, createIfAbsent, handoff, source } = await captured(lost);
  expect(await Promise.all([resume(), resume()])).toEqual(['handed-off', 'hold']);
  expect(await resume()).toBe('hold');
  expect(createIfAbsent).toHaveBeenCalledTimes(1);
  expect(handoff).toHaveBeenCalledTimes(1);
  const [winner, command] = handoff.mock.calls[0]!;
  expect(winner).toBe(createIfAbsent.mock.calls[0]![1]);
  const body = JSON.parse(command.body);
  expect(body.properties).toEqual({ vpcs_referral_request_id: source.review.record.requestId,
    dealname: 'Alex Example - Boulder, CO', hubspot_owner_id: '42001', pipeline: 'sample-pipe', dealstage: 'sample-stage',
    vpcs_agent_acceptance_status: 'pending', vpcs_destination_state: 'co' });
  expect(body.associations.map((r: { to: { id: string }; types: { associationTypeId: number }[] }) =>
    [r.to.id, r.types.map(t => t.associationTypeId)])).toEqual([['201', [11, 21]], ['202', [11, 22]], ['301', [31]]]);
});

it('accepts the separately verified null-page Contact format without dropping any answer', async () => {
  const { resume, proof, handoff } = await captured();
  const row = proof.original.results[0]!;
  Object.assign(proof.original, { results: [{ ...row, pageUrl: null,
    values: row.values.map(value => ({ ...value, objectTypeId: '0-1' })) }] });
  expect(await resume()).toBe('handed-off');
  expect(handoff).toHaveBeenCalledTimes(1);
});

it.each(['status only', 'extra original', 'changed comments', 'wrong request', 'assignment', 'withdrawn', 'reordered receipt',
  'ambiguous identity', 'stale customer', 'previous Deal', 'prior claim', 'pending', 'window', 'reverse',
  'unverified owner', 'wrong conversion', 'no settlement', 'lost role', 'missing admission', 'wrong association'])(
  'never claims with %s', async fault => {
    const { resume, createIfAbsent, handoff, source, proof, withdraw } = await captured();
    const { settlement, customer, receipt, original, verified, accepted } = proof;
    if (fault === 'status only') Object.assign(proof, { receipt: { capture: 'recovered' } });
    if (fault === 'extra original') Object.assign(original, { results: [...original.results, ...original.results] });
    if (fault === 'changed comments') Object.assign(original.results[0]!.values.find(v =>
      v.name === 'vpcs_additional_comments')!, { value: 'changed' });
    if (fault === 'wrong request') Object.assign(receipt, { requestId: 'changed' });
    if (fault === 'reordered receipt') Object.assign(receipt.original.original, {
      answers: Object.fromEntries(Object.entries(receipt.original.original.answers).reverse()),
    });
    if (fault === 'assignment') Object.assign(source.review.operator.website[3].current!.assignment, { revision: 'other' });
    if (fault === 'withdrawn') withdraw();
    if (fault === 'ambiguous identity') customer.identityEvidence.distinctIdentities++;
    if (fault === 'stale customer') customer.currentIdentityRevision = 'r2';
    if (fault === 'previous Deal') Object.assign(settlement, { customerDeals: ['other'] });
    if (fault === 'prior claim') Object.assign(settlement, { claim: 'recorded' });
    if (fault === 'pending') Object.assign(settlement, { pendingWriters: ['other'] });
    if (fault === 'window') Object.assign(settlement, { throughMs: 151 });
    if (fault === 'reverse') Object.assign(settlement.byConversion[0], { conversionId: 'other' });
    if (fault === 'unverified owner') Object.assign(accepted.binding.regionalOwner, { ownerId: '402' });
    if (fault === 'wrong conversion') Object.assign(receipt, { conversionId: 'other' });
    if (fault === 'no settlement') Object.assign(proof, { settlement: null });
    if (fault === 'lost role') Object.assign(settlement, { role: 'agent' });
    if (fault === 'missing admission') Object.assign(proof, { accepted: null });
    if (fault === 'wrong association') Object.assign(verified.relationships, { customerId: '202' });
    expect(await resume()).toBe('hold');
    expect(createIfAbsent).not.toHaveBeenCalled();
    expect(handoff).not.toHaveBeenCalled();
  });

it.each(['exists', 'uncertain', 'different winner', 'withdrawn', 'directory replaced', 'missing grant', 'other grant', 'lost reply'])(
  'never regrants after %s', async fault => {
    const { resume, createIfAbsent, grant, withdraw, handoff, source } = await captured();
    if (fault === 'exists' || fault === 'uncertain') createIfAbsent.mockResolvedValueOnce({ status: fault });
    if (['different winner', 'withdrawn', 'directory replaced'].includes(fault)) createIfAbsent.mockImplementationOnce(async (requestId, claim) => {
      if (fault === 'withdrawn') withdraw();
      if (fault === 'directory replaced') Object.assign(source.review.admission.server, { directory: review().server.directory });
      return { status: 'created', requestId, claim: fault === 'different winner' ? { ...claim, holderId: 'other' } : claim };
    });
    if (fault === 'missing grant') grant.mockReturnValueOnce(null);
    if (fault === 'other grant') grant.mockImplementationOnce(winner => ({ source: 'durable-claim',
      status: 'initial-grant', holderId: 'other', retained: winner.retained, customerBinding: winner.customerBinding! }));
    if (fault === 'lost reply') handoff.mockRejectedValueOnce(Error('Uncertain'));
    expect(await resume()).toBe('hold');
    expect(await resume()).toBe('hold');
    expect(createIfAbsent).toHaveBeenCalledTimes(1);
    expect(handoff).toHaveBeenCalledTimes(fault === 'lost reply' ? 1 : 0);
  });
