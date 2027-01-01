import { expect, it, vi } from 'vitest';
import { prepareWebsiteAgentAnswers } from '@/lib/hubspot/websiteAgentAnswers';
import { makeBoulderCapture, type CaptureEvidence } from '../boulderCaptureServer';
import type { CaptureReadback } from '../captureReadback';
import type { OperatorReview } from '../compareOperatorReview';
import { fixture } from '../checks/reviewFixture';
import { createWebsiteStatusGet, type WebsiteStatusAdmission, type WebsiteStatusEvidence } from '../websiteStatus';

vi.mock('server-only', () => ({}));

const host = 'vpcs-nextjs-website-example-veteranpcs.vercel.app';
const origin = 'https://' + host;
const reference = 'e'.repeat(32);
const endpoint = origin + '/api/v1/hubspot/agent-status?attempt=';

async function setup(recovered = false) {
  const { port, input } = fixture();
  const { server, choice } = fixture();
  const { requestId, observed: target } = server.form;
  const { attempt, href, answers } = input;
  const callback = Object.entries({ ...answers, submission_attempt_id: attempt });
  const website: OperatorReview['operator']['website'] = [href, choice, callback, server];
  const prepared = await prepareWebsiteAgentAnswers(...website);
  if (typeof prepared === 'string' || prepared.kind !== 'pending-profile') throw Error('fixture');
  const operator = { website, retained: prepared.retained, reservation: { requestId, target },
    action: { ...JSON.parse(prepared.retained).answers, submission_attempt_id: attempt } };
  const wire: OperatorReview['wire'] = [...prepared.entries, ['submission_attempt_id', attempt]];
  const admission = port.current()!;
  const approved = { admission, operator, wire, reference };
  const conversionId = 'conversion-one';
  let receipt!: CaptureEvidence;
  let fields: CaptureReadback['expected'] = [];
  type Native = Extract<CaptureReadback['results'][number], { pageUrl: null }>;
  const listing = () => ({ coverage: 'complete' as const, throughMs: 150, results: [
    { conversionId, submittedAt: 120, pageUrl: null,
      values: fields.map(value => ({ ...value, name: value.name as Native['values'][number]['name'], objectTypeId: '0-1' as const })).reverse() },
  ] });
  const capture = makeBoulderCapture({
    current: () => approved,
    async claimOnce(_, entries, fresh) { fields = structuredClone([...entries]); return fresh(); },
    async ready(fresh) { return fresh(); },
    async submitOnce() {
      if (recovered) throw Error('Lost reply');
      return { startMs: 100, endMs: 140 };
    },
    async interrupted() { return { startMs: 100, observedMs: 140 }; },
    async originals() { return listing(); },
    async verifyContact(value, fresh) { receipt = value; return fresh(); },
  });
  expect(await capture(input)).toBe(recovered ? 'recovered' : 'accepted');
  const review = { record: structuredClone(receipt.original), admission, operator, wire };
  const original = { source: 'independent-server', ...listing(), expected: fields, fromMs: 100 } as const;
  const contactId = '201', dealId = '101';
  const person = { requestId, customerKey: 'person', contactId };
  const identityEvidence = { ...person, target, source: 'independent-server', coverage: 'complete',
    resolution: 'verified-new-native', revision: 'r1', distinctIdentities: 1, unresolved: 0, conflicts: 0 };
  const customer = { ...person, currentIdentityRevision: 'r1', identityEvidence };
  const scope = { source: 'independent-server', coverage: 'complete', target, requestId, attempt, reference } as const;
  const captured = { ...scope, receipt, original, customer, customerBinding: JSON.stringify(identityEvidence),
    attribution: { contactId, sourceType: 'FORM', sourceId: conversionId, marker: reference, createdMs: 120 } } as const;
  const pending = { ...scope, phase: 'pending' } as const;
  const received = { ...captured, phase: 'received', claim: 'absent', deals: [] } as const;
  const regionalOwner = JSON.parse(JSON.parse(server.reviewed).originalSelection).regionalOwner;
  const retainedBinding = JSON.stringify({ identity: target, requestId, optIn: null, regionalOwner,
    fields: { firstname: 'Alex', lastname: 'Example', email: 'alex@example.test', mobilephone: '2025550100',
      vpcs_destination_state: 'co', vpcs_customer_intake_bucket: 'chose_an_agent', vpcs_destination_base: 'Base B' } });
  const title = 'Alex Example - Boulder, CO';
  const expected = { ...customer, dealId, ownerByRegion: { BETH: '42001' },
    original: { target, retainedBinding, assignmentRevision: 'assignment-one', agentId: 'agent-one',
      areaId: 'city-one', city: 'Boulder', state: 'CO', region: 'BETH', title } };
  const verified: Extract<WebsiteStatusEvidence, { phase: 'spent' }> = {
    ...captured, phase: 'spent', spent: { requestId, contactId, dealId, conversionId, attempt, reference },
    expected, observed: { source: 'independent-readback', target, requestId, assignmentRevision: 'assignment-one',
      coverage: { customers: 'complete', deals: 'complete', forward: 'complete', reverse: 'complete' },
      customers: [{ stableKey: 'person', contactId }],
      deals: [{ requestId, dealId, service: 'agent', title, owner: '42001', state: 'CO',
        pipeline: 'Customer transactions', stage: 'New Lead', agentStatus: 'Pending' }],
      links: [
        { requestId, from: ['deal', dealId], role: 'customer', to: ['contact', contactId] },
        { requestId, from: ['contact', contactId], role: 'customer-referral', to: ['deal', dealId] },
        { requestId, from: ['deal', dealId], role: 'assigned-agent', to: ['contact', 'agent-one'] },
        { requestId, from: ['contact', 'agent-one'], role: 'assigned-referral', to: ['deal', dealId] },
        { requestId, from: ['deal', dealId], role: 'transaction-area', to: ['area', 'city-one'] },
        { requestId, from: ['area', 'city-one'], role: 'transaction-referral', to: ['deal', dealId] },
      ] },
  };
  const gate: WebsiteStatusAdmission = { host, protected: true, review, reference };
  const read = vi.fn<(signal: AbortSignal) => Promise<WebsiteStatusEvidence | null>>(async () => verified);
  let active = true;
  const get = createWebsiteStatusGet({ current: () => active ? gate : null, read });
  return { get, gate, read, pending, received, verified, url: endpoint + attempt, withdraw: () => { active = false; } };
}

async function check(response: Response, status = 'hold') {
  expect(response.status).toBe(status === 'hold' ? 409 : 200);
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  expect(await response.text()).toBe(JSON.stringify({ status }));
}

it.each([true, false])('reconciles the same scoped request after a recovered response=%s', async lost => {
  const f = await setup(lost);
  f.read.mockResolvedValueOnce(f.pending).mockResolvedValueOnce(f.received);
  for (const status of ['pending', 'received', 'verified']) {
    const req = new Request(f.url, { headers: { origin, host, 'sec-fetch-site': 'same-origin' } });
    await check(await f.get(req), status);
    expect(f.read).toHaveBeenLastCalledWith(req.signal);
  }
  expect(f.read).toHaveBeenCalledTimes(3);
});

it('rejects a matched original and marker after the recovered observation ended', async () => {
  const f = await setup(true);
  const late = f.verified.receipt.endMs + 1;
  Object.assign(f.verified.original.results[0]!, { submittedAt: late });
  Object.assign(f.verified.attribution, { createdMs: late });
  await check(await f.get(new Request(f.url)));
});

it('never reads on an unbound host, malformed attempt, extra evidence or an unauthorized request', async () => {
  const f = await setup();
  await check(await createWebsiteStatusGet()(new Request(f.url)));
  for (const url of [f.url + '&attempt=other', f.url + '&status=verified', f.url.replace('https:', 'http:'),
    f.url.replace(host, 'example.invalid'), f.url.replace('agent-status', 'other'), f.url.slice(0, -1) + '2',
    f.url.replace('?attempt=', '?attempt=not-a-uuid'), f.url.replace('?attempt=', '?attempt=%61')]) {
    await check(await f.get(new Request(url)));
  }
  const invalidHeaders: HeadersInit[] = [{ origin: 'https://other.invalid' }, { host: 'other.invalid' },
    { 'sec-fetch-site': 'cross-site' }, { 'content-length': '2' }];
  for (const headers of invalidHeaders) {
    await check(await f.get(new Request(f.url, { headers })));
  }
  await check(await f.get(new Request(f.url, { method: 'POST', body: '{"status":"verified"}' })));
  Object.assign(f.gate, { protected: false });
  await check(await f.get(new Request(f.url)));
  expect(f.read).not.toHaveBeenCalled();
});

it.each(['missing', 'failed', 'withdrawn', 'changed gate', 'stale review', 'abort', 'ambiguous pending',
  'unsettled', 'original', 'extra original', 'marker', 'source', 'time', 'wrong attempt', 'unbound customer',
  'alias', 'role', 'conflict', 'wrong request', 'wrong target', 'nonmatching receipt', 'no spent', 'wrong spent',
  'wrong owner', 'wrong assignment', 'duplicate deal', 'wrong region', 'wrong lifecycle', 'wrong title',
  'wrong deal', 'incomplete', 'customer', 'agent', 'area', 'extra link', 'missing inverse'])(
  'holds %s without leaking evidence', async fault => {
    const f = await setup(true);
    const controller = new AbortController();
    const p = f.verified;
    const { observed } = p;
    if (fault === 'missing') f.read.mockResolvedValue(null);
    if (fault === 'failed') f.read.mockRejectedValue(Error('Private detail'));
    if (fault === 'withdrawn') f.read.mockImplementation(async () => { f.withdraw(); return p; });
    if (fault === 'changed gate') f.read.mockImplementation(async () => { Object.assign(f.gate, { reference: 'f'.repeat(32) }); return p; });
    if (fault === 'stale review') f.read.mockImplementation(async () => { f.gate.review.record.action.email = 'drift'; return p; });
    if (fault === 'abort') f.read.mockImplementation(async () => { controller.abort(); return p; });
    if (fault === 'ambiguous pending') f.read.mockResolvedValue(Object.assign(f.pending, { deals: ['unexpected'] }));
    if (fault === 'unsettled') f.read.mockResolvedValue(Object.assign(f.received, { writer: true }));
    if (fault === 'original') p.original.results[0]!.values[0]!.value = 'changed';
    if (fault === 'extra original') Object.assign(p.original, { results: [...p.original.results, ...p.original.results] });
    if (fault === 'marker') Object.assign(p.attribution, { marker: 'a'.repeat(32) });
    if (fault === 'source') Object.assign(p.attribution, { sourceId: 'unrelated' });
    if (fault === 'time') Object.assign(p.attribution, { createdMs: 119 });
    if (fault === 'wrong attempt') Object.assign(p.receipt, { attempt: 'wrong' });
    if (fault === 'unbound customer') Object.assign(p.attribution, { contactId: '900' });
    if (fault === 'alias') Object.assign(p.customer, { contactId: '202' });
    if (fault === 'role') Object.assign(p.customer, { identityEvidence: { resolution: 'verified-existing' } });
    if (fault === 'conflict') Object.assign(p.customer, { currentIdentityRevision: 'conflicting' });
    if (fault === 'wrong request') Object.assign(p, { requestId: 'other' });
    if (fault === 'wrong target') Object.assign(p, { target: { ...p.target, account: 'other' } });
    if (fault === 'nonmatching receipt') Object.assign(p.receipt, { original: null });
    if (fault === 'no spent') Object.assign(p, { spent: undefined });
    if (fault === 'wrong spent') Object.assign(p.spent, { dealId: 'other' });
    if (fault === 'wrong owner') observed.deals[0]!.owner = '999';
    if (fault === 'wrong assignment') observed.assignmentRevision = 'other';
    if (fault === 'duplicate deal') Object.assign(observed, { deals: [...observed.deals, ...observed.deals] });
    if (fault === 'wrong region') Object.assign(p.expected.ownerByRegion, { BETH: '999' });
    if (fault === 'wrong lifecycle') Object.assign(observed.deals[0]!, { stage: 'Other' });
    if (fault === 'wrong title') observed.deals[0]!.title = 'Other';
    if (fault === 'wrong deal') observed.deals[0]!.dealId = 'other';
    if (fault === 'incomplete') Object.assign(observed.coverage, { reverse: 'unknown' });
    if (fault === 'customer') observed.links[0]!.role = 'assigned-agent';
    if (fault === 'agent') observed.links[3]!.role = 'customer-referral';
    if (fault === 'area') Object.assign(observed.links[4]!, { to: ['area', 'coverage-one'] });
    if (fault === 'extra link') observed.links.push(observed.links[2]!);
    if (fault === 'missing inverse') observed.links.pop();
    await check(await f.get(new Request(f.url, { signal: controller.signal })));
  });
