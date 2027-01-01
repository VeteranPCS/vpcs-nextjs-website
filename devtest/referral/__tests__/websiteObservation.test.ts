import { afterEach, expect, it, vi } from 'vitest';
import type { DealReadGet } from '@/lib/hubspot/hubspotDealReadback';
import type { IntakeRelationshipGet } from '@/lib/hubspot/hubspotIntakeRelationships';
import type { InitialReadEvidence, InitialReadPins } from '@/lib/hubspot/hubspotInitialReadback';
import { prepareWebsiteAgentAnswers } from '@/lib/hubspot/websiteAgentAnswers';
import { fixture } from '../checks/reviewFixture';
import { createReviewReceiver } from '../reviewReceiver';
import { createWebsiteRoutes } from '../websiteAssembly';
import { createWebsiteObservation, type WebsiteObservationSource } from '../websiteObservation';

vi.mock('server-only', () => ({}));
afterEach(() => vi.useRealTimers());

const host = 'vpcs-nextjs-website-example-veteranpcs.vercel.app';
const property = 'vpcs_referral_request_id';
const reference = 'e'.repeat(32);

// Same synthetic selection as captureContinuation with decimal CRM endpoints.
function directory() {
  const sample = fixture();
  const { server } = sample;
  const { choice, originalSelection } = JSON.parse(server.reviewed);
  const selected = JSON.parse(originalSelection);
  selected.binding.contact = '202';
  selected.transaction.areaId = '301';
  Object.assign(server.current.assignment, { agentId: '202' });
  Object.assign(server.current.area, { areaId: '301' });
  Object.assign(server, { reviewed: JSON.stringify({ choice, originalSelection: JSON.stringify(selected) }) });
  const resolve = server.directory.resolverForCard;
  server.directory.resolverForCard = () => {
    const current = resolve();
    return Object.defineProperty(() => ({ ...current(), contact: '202' }), 'matchesTarget', {
      value: Object.getOwnPropertyDescriptor(current, 'matchesTarget')?.value,
    });
  };
  return sample;
}

async function setup() {
  const { port, input, saved } = directory();
  const { server, choice } = directory();
  const { attempt, href, answers } = input;
  const { requestId, observed: target } = server.form;
  const website: Parameters<typeof prepareWebsiteAgentAnswers> = [href, choice,
    Object.entries({ ...answers, submission_attempt_id: attempt }), server];
  const prepared = await prepareWebsiteAgentAnswers(...website);
  if (typeof prepared === 'string' || prepared.kind !== 'pending-profile') throw Error('fixture');
  expect(await createReviewReceiver(port)(input)).toBe('pending');
  const record = saved[0]!;
  const operator = { website, retained: prepared.retained, reservation: { requestId, target },
    action: { ...JSON.parse(prepared.retained).answers, submission_attempt_id: attempt } };
  const wire = [...prepared.entries, ['submission_attempt_id', attempt] as const];
  const gate = { host, protected: true as const, reference, review: { record, admission: port.current()!, operator, wire } };
  const conversionId = 'original-one', contactId = '201', dealId = '101';
  const receipt = { requestId, attempt, conversionId, reference, original: structuredClone(record),
    startMs: 110, endMs: 130, recovered: true as const };
  const answersRead = [
    ['firstname', 'Alex'], ['lastname', 'Example'], ['email', 'alex@example.test'], ['mobilephone', '2025550100'],
    ['vpcs_destination_base', 'Base B'], ['vpcs_destination_state', 'co'], ['vpcs_customer_intake_bucket', 'chose_an_agent'],
    ['vpcs_current_base', 'North / A'], ['vpcs_how_heard', 'other'], ['vpcs_how_heard_details', 'Résumé night'],
    ['vpcs_additional_comments', 'First line\nSecond line'], ['synthetic_join', reference],
  ] as const;
  const original = { source: 'independent-server' as const, coverage: 'complete' as const, fromMs: 110, throughMs: 150,
    expected: answersRead.map(([name, value]) => ({ name, value })),
    results: [{ conversionId, submittedAt: 120, pageUrl: null,
      values: answersRead.map(([name, value]) => ({ name, value, objectTypeId: '0-1' as const })).reverse() }] };
  const person = { requestId, customerKey: 'one', contactId };
  const identityEvidence = { ...person, target, source: 'independent-server', coverage: 'complete',
    resolution: 'verified-new-native', revision: 'r1', distinctIdentities: 1, unresolved: 0, conflicts: 0 };
  const customer = { ...person, currentIdentityRevision: 'r1', identityEvidence };
  const title = 'Alex Example - Boulder, CO';
  const regionalOwner = JSON.parse(JSON.parse(server.reviewed).originalSelection).regionalOwner;
  const retainedBinding = JSON.stringify({ identity: target, requestId, optIn: null, regionalOwner,
    fields: { firstname: 'Alex', lastname: 'Example', email: 'alex@example.test', mobilephone: '2025550100',
      vpcs_destination_state: 'co', vpcs_customer_intake_bucket: 'chose_an_agent', vpcs_destination_base: 'Base B' } });
  const proof = { requestId, attempt, source: 'independent-server', coverage: 'complete', phase: 'spent', reference,
    target, receipt, original, customer, customerBinding: JSON.stringify(identityEvidence),
    attribution: { contactId, sourceType: 'FORM', sourceId: conversionId, marker: reference, createdMs: 120 },
    spent: { requestId, attempt, conversionId, reference, contactId, dealId },
    expected: { ...customer, dealId, ownerByRegion: { BETH: '42001' }, original: { target, assignmentRevision: 'assignment-one',
      retainedBinding, agentId: '202', areaId: '301', city: 'Boulder', state: 'CO', region: 'BETH', title } } } as const;
  const pins: InitialReadPins = {
    deal: { target, requestProperty: property, expected: { requestId, dealId, owner: '42001', title } },
    lifecycle: { target, pipeline: 'pipeline', stage: 'new', service: 'agent' },
    relationships: { target, requestId, dealId, customerId: '201', agentId: '202', areaId: '301', areaObjectType: '2-900001',
      forward: { default: 11, customer: 21, agent: 22 }, reverse: { default: 12, customer: 23, agent: 24 },
      toArea: { typeId: 31, category: 'USER_DEFINED' }, fromArea: { typeId: 32, category: 'USER_DEFINED' } },
  };
  const evidence: InitialReadEvidence = { source: 'independent-readback', target, requestId,
    coverage: { customers: 'complete', deals: 'complete' }, customers: [{ stableKey: 'one', contactId }],
    deals: [{ dealId, service: 'agent' }], assignment: { agentId: '202', status: 'eligible', revision: 'assignment-one' } };

  // The GET bodies are independent inputs. Each fault mutates a response or a pin, never both.
  const root = 'https://api.hubapi.com/crm/';
  const fields = 'vpcs_referral_request_id%2Cdealname%2Chubspot_owner_id';
  const unique = root + 'v3/objects/deals/' + requestId + '?idProperty=vpcs_referral_request_id&properties=' + fields;
  const physical = root + 'v3/objects/deals/101?properties=' + fields +
    '%2Cpipeline%2Cdealstage%2Cvpcs_agent_acceptance_status%2Cvpcs_destination_state';
  const byKey = { id: '101', updatedAt: '2027-01-01T00:00:00.000Z', archived: false, properties: { vpcs_referral_request_id: requestId,
    dealname: 'Alex Example - Boulder, CO', hubspot_owner_id: '42001' } };
  const byId = { ...structuredClone(byKey), properties: { ...byKey.properties, pipeline: 'pipeline', dealstage: 'new',
    vpcs_agent_acceptance_status: 'pending', vpcs_destination_state: 'co' } };
  const type = (typeId: number, label: string | null = null) => ({
    typeId, category: typeId < 20 ? 'HUBSPOT_DEFINED' : 'USER_DEFINED', label,
    fromObjectTypeId: null, toObjectTypeId: null,
  });
  const edge = (toObjectId: number, ...associationTypes: ReturnType<typeof type>[]) => ({ toObjectId, associationTypes });
  const agent = edge(202, type(11), type(22, 'Agent'));
  const customerReverse = edge(101, type(12), type(23, 'Deal (customer)'));
  const areaReverse = { results: [edge(101, type(32))] };
  const edges = new Map<string, unknown>([
    ['deals/101/associations/contacts', { results: [edge(201, type(11), type(21, 'Customer')), agent] }],
    ['deals/101/associations/2-900001', { results: [edge(301, type(31))] }],
    ['contacts/201/associations/deals', { results: [customerReverse] }],
    ['contacts/202/associations/deals', { results: [edge(101, type(12), type(24, 'Deal (agent)'))] }],
    ['2-900001/301/associations/deals', areaReverse],
  ]);
  const page = (url: string, body: unknown) => ({ target, visibility: 'complete' as const, response: {
    url, status: 200, redirected: false, headers: new Headers({ 'content-type': 'application/json' }),
    json: async () => structuredClone(body),
  } });
  const calls: string[] = [];
  const options = { method: 'GET', redirect: 'error', cache: 'no-store' };
  const scalar = vi.fn<DealReadGet['get']>(async (bound, url, init) => {
    expect(bound).toEqual(target);
    expect(init).toEqual(options);
    calls.push(url);
    return page(url, url === unique ? byKey : url === physical ? byId : null);
  });
  const base = root + 'v4/objects/';
  const links = vi.fn<IntakeRelationshipGet['get']>(async (bound, url, init) => {
    expect(bound).toEqual(target);
    expect(init).toEqual(options);
    calls.push(url);
    return page(url, edges.get(url.slice(base.length, -'?limit=500'.length)));
  });
  const inputs = { proof, pins, evidence,
    deals: { isolated: true as const, boundTarget: target, uniqueDealProperty: property, get: scalar },
    relationships: { isolated: true as const, boundTarget: target, get: links } };
  const open = vi.fn<WebsiteObservationSource['open']>(async () => inputs);
  let active = true;
  const source = { current: () => active ? gate : null, open };
  const routes = createWebsiteRoutes({ capture: async () => null, status: async () => createWebsiteObservation(source) });
  const get = (signal?: AbortSignal) => routes.status(new Request('https://' + host +
    '/api/v1/hubspot/agent-status?attempt=' + attempt, { signal }));
  const urls = [unique, ...[...edges.keys()].map(k => base + k + '?limit=500'), physical];
  return { get, open, inputs, calls, scalar, links, urls, byKey, byId, agent, customerReverse, areaReverse,
    withdraw() { active = false; } };
}

async function expectHeld(response: Response) {
  expect(response.status).toBe(409);
  expect(await response.text()).toBe('{"status":"hold"}');
}

it('serves the spent request only after two independent Deal GETs and the five typed relationship lists', async () => {
  const f = await setup();
  const result = await f.get();
  expect(f.calls).toEqual(f.urls);
  expect(result.status).toBe(200);
  expect(result.headers.get('cache-control')).toBe('private, no-store');
  expect(await result.text()).toBe('{"status":"verified"}');
});

it.each(['scope', 'original', 'caller observation', 'claim', 'customer', 'role', 'wrong key', 'owner', 'stage', 'inverse',
  'extra direction', 'wrong label', 'inverse label', 'revision', 'missing clock', 'proof replaced', 'area', 'withdrawn', 'changed', 'unavailable'])('holds %s', async fault => {
  const f = await setup();
  const { proof, pins, evidence } = f.inputs;
  if (fault === 'scope') Object.assign(pins.deal, { requestProperty: 'other' });
  if (fault === 'original') Object.assign(proof.original.results[0]!.values[1]!, { value: 'other' });
  if (fault === 'caller observation') Object.assign(proof, { observed: { status: 'verified' } });
  if (fault === 'claim') Object.assign(proof.spent, { conversionId: 'other' });
  if (fault === 'customer') Object.assign(evidence, { customers: [] });
  if (fault === 'revision') f.byId.updatedAt = '2027-01-01T00:00:00.500Z';
  if (fault === 'missing clock') Reflect.deleteProperty(f.byKey, 'updatedAt');
  if (fault === 'wrong label') f.agent.associationTypes[1]!.label = 'Lender';
  if (fault === 'inverse label') f.customerReverse.associationTypes[1]!.label = 'Deal (agent)';
  if (fault === 'proof replaced') {
    const read = f.links.getMockImplementation()!;
    f.links.mockImplementationOnce(async (...args) => {
      const result = await read(...args);
      Object.assign(f.inputs, { proof: { ...f.inputs.proof, reference: 'other' } });
      return result;
    });
  }
  if (fault === 'role') f.agent.associationTypes[1]!.typeId = 21;
  if (fault === 'wrong key') f.byKey.id = '102';
  if (fault === 'owner') f.byId.properties.hubspot_owner_id = '99';
  if (fault === 'stage') f.byId.properties.dealstage = 'closed';
  if (fault === 'inverse') f.customerReverse.associationTypes[1]!.typeId = 24;
  if (fault === 'extra direction') Object.assign(f.agent.associationTypes[0]!, { fromObjectTypeId: '0-3' });
  if (fault === 'area') f.areaReverse.results = [];
  if (fault === 'unavailable') f.open.mockResolvedValue(null);
  if (fault === 'withdrawn' || fault === 'changed') {
    const read = f.scalar.getMockImplementation()!;
    f.scalar.mockImplementationOnce(async (...args) => {
      const result = await read(...args);
      if (fault === 'withdrawn') f.withdraw();
      else pins.relationships.areaId = '302';
      return result;
    });
  }
  await expectHeld(await f.get());
  if (['scope', 'original', 'caller observation', 'claim', 'customer', 'unavailable'].includes(fault)) {
    expect(f.calls).toHaveLength(0);
  }
  if (fault === 'withdrawn' || fault === 'changed') expect(f.links).not.toHaveBeenCalled();
});

it.each(['open', 'scalar', 'abort'])('closes the shared read budget on a stalled %s without a later GET', async fault => {
  const f = await setup();
  vi.useFakeTimers();
  const controller = new AbortController();
  const loaded = Promise.withResolvers<typeof f.inputs>();
  const blocked = Promise.withResolvers<Awaited<ReturnType<typeof f.inputs.deals.get>>>();
  const read = f.scalar.getMockImplementation()!;
  f.open.mockImplementationOnce(async () => loaded.promise);
  f.scalar.mockImplementationOnce(async () => blocked.promise);
  const result = f.get(controller.signal);
  await vi.advanceTimersByTimeAsync(7000);
  if (fault !== 'open') loaded.resolve(f.inputs);
  await vi.advanceTimersByTimeAsync(1000);
  if (fault === 'abort') controller.abort();
  else await vi.advanceTimersByTimeAsync(4001);
  await expectHeld(await result);
  expect(f.open.mock.calls[0]![0].aborted).toBe(true);
  if (fault === 'open') loaded.resolve(f.inputs);
  else blocked.resolve(await read(...f.scalar.mock.calls[0]!));
  await vi.advanceTimersByTimeAsync(0);
  expect(f.scalar).toHaveBeenCalledTimes(fault === 'open' ? 0 : 1);
  expect(f.links).not.toHaveBeenCalled();
});
