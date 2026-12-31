import { expect, it, vi } from 'vitest';
import { prepareWebsiteAgentAnswers } from '@/lib/hubspot/websiteAgentAnswers';
import type { CapturePort } from '../boulderCaptureServer';
import type { OperatorReview } from '../compareOperatorReview';
import { createCapturePost } from '../captureRoute';
import { fixture } from '../checks/reviewFixture';

vi.mock('server-only', () => ({}));

const origin = 'https://isolated.example.test';
const endpoint = origin + '/api/v1/hubspot/agent-presentations';
const headers = { origin, 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' };
const clearance = 'clearance.test';
const dispatch = 'dispatch.test';
function body() {
  const { input } = fixture();
  const { attempt, href, display, answers } = input;
  const { firstName, lastName, email, phone, currentBase, state, destinationBase,
    howDidYouHear, tellusMore, additionalComments } = answers;
  return { request: { attempt, href, display, answers: { firstName, lastName, email, phone, currentBase,
    state, destinationBase, howDidYouHear, tellusMore, additionalComments } }, clearance, dispatch };
}
function post(data: BodyInit = JSON.stringify(body()), extra: RequestInit = {}, url = endpoint) {
  return new Request(url, { method: 'POST', headers, body: data, ...extra });
}
async function held(response: Response) {
  expect(response.status).not.toBe(200);
  expect(response.headers.get('cache-control')).toContain('no-store');
  expect(await response.text()).toBe('{"capture":"hold"}');
}

// Exercise the real receiver, review, projection and original-answer verifier.
// The synthetic port is deliberately separate from the incoming HTTP request.
async function capture(verified: boolean) {
  const { server, choice, port } = fixture();
  const admission = port.current();
  const { href, attempt, answers } = body().request;
  const callback = Object.entries({ ...answers, submission_attempt_id: attempt });
  const website: OperatorReview['operator']['website'] = [href, choice, callback, server];
  const prepared = await prepareWebsiteAgentAnswers(...website);
  if (!admission || typeof prepared === 'string' || prepared.kind !== 'pending-profile') throw Error();
  const operator = { website, retained: prepared.retained,
    action: { ...JSON.parse(prepared.retained).answers, submission_attempt_id: attempt },
    reservation: { requestId: server.form.requestId, target: server.form.observed } };
  const wire: OperatorReview['wire'] = [...prepared.entries, ['submission_attempt_id', attempt]];
  const approval = { operator, admission, wire, reference: 'f'.repeat(32) };
  let values: Parameters<CapturePort['submitOnce']>[0] = [];
  const stages: string[] = [];
  const bound: CapturePort = {
    current: () => approval,
    async claimOnce(record, _fields, fresh) {
      if (stages.length || !fresh() || JSON.stringify(record.original) !== JSON.stringify(body().request)) return false;
      stages.push('claimed');
      return true;
    },
    async ready(fresh) { stages.push('ready'); return fresh(); },
    async submitOnce(fields) { stages.push('submitted'); values = fields; return { startMs: 11, endMs: 13 }; },
    async originals() {
      stages.push('originals');
      return { coverage: 'complete', throughMs: 14,
        results: [{ conversionId: 'result-one', submittedAt: 12, pageUrl: '', values }] };
    },
    async verifyContact(receipt, fresh) {
      stages.push('contact');
      return verified && fresh() && receipt.conversionId === 'result-one';
    },
  };
  return { bound, stages };
}

it.each([true, false])('reports only the final capture verdict, Contact verified=%s', async verified => {
  const { bound, stages } = await capture(verified);
  const authorize = vi.fn(async () => bound);
  const handle = createCapturePost(authorize);
  const request = post();
  const response = await handle(request);
  expect(authorize).toHaveBeenCalledExactlyOnceWith(clearance, dispatch, request);
  expect(request.bodyUsed).toBe(true);
  expect(stages).toEqual(['claimed', 'ready', 'submitted', 'originals', 'contact']);
  if (verified) {
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/json');
    expect(response.headers.get('cache-control')).toContain('no-store');
    expect(await response.text()).toBe('{"capture":"accepted"}');
  } else await held(response);
});

it('never authorizes a different endpoint, origin, request method or encoding', async () => {
  const authorize = vi.fn(async () => null);
  const handle = createCapturePost(authorize);
  for (const url of [endpoint + '?', endpoint + '?x=1', endpoint + '/', endpoint + '#test',
    endpoint.replace('isolated', 'elsewhere')]) await held(await handle(post(undefined, {}, url)));
  const insecure = origin.replace('https:', 'http:');
  await held(await handle(post(undefined, { headers: { ...headers, origin: insecure } }, endpoint.replace(origin, insecure))));
  await held(await handle(post(undefined, { method: 'PUT' })));
  await held(await handle(post(undefined, { headers: { 'content-type': 'application/json' } })));
  const invalid: Record<string, string>[] = [
    { origin: 'null' }, { origin: origin + '.invalid' }, { host: 'wrong.example.test' },
    { 'sec-fetch-site': 'same-site' }, { 'content-type': 'text/plain' },
    { 'content-type': 'application/json; charset=utf-16' }, { 'content-encoding': 'gzip' },
    { 'content-length': '1' }, { 'content-length': '24577' },
  ];
  for (const extra of invalid) {
    await held(await handle(post(undefined, { headers: { ...headers, ...extra } })));
  }
  expect(authorize).not.toHaveBeenCalled();
});

it('rejects invalid assertions, extra or duplicated keys at any depth and malformed answers before authorization', async () => {
  const authorize = vi.fn(async () => null);
  const handle = createCapturePost(authorize);
  const payload = body();
  const text = JSON.stringify(payload);
  const { request } = payload;
  for (const bad of [
    '', 'null', '[]', text + ' ', text.slice(0, -1), text.replace('"clearance":', '"clearance":"a.b","clearance":'),
    text.replace('"phone":', '"ph\\u006fne":"other","phone":'),
    JSON.stringify({ ...payload, unexpected: true }), JSON.stringify({ request, dispatch }),
    JSON.stringify({ ...payload, clearance: dispatch }), JSON.stringify({ ...payload, dispatch: 'bad' }),
    JSON.stringify({ ...payload, clearance: 'a'.repeat(4095) + '.b' }),
    JSON.stringify({ ...payload, request: null }), JSON.stringify({ ...payload, request: { ...request, token: 'bad' } }),
    JSON.stringify({ ...payload, request: { ...request, display: { ...request.display, areaName: 'Elsewhere' } } }),
    JSON.stringify({ ...payload, request: { ...request, answers: { ...request.answers, phone: true } } }),
    JSON.stringify({ ...payload, request: { ...request, answers: { ...request.answers, email: 'bad' } } }),
  ]) await held(await handle(post(bad)));
  const bytes = new TextEncoder().encode(text);
  bytes[bytes.indexOf(0xc3)] = 0xff;
  await held(await handle(post(bytes)));
  expect(authorize).not.toHaveBeenCalled();
});

it('caps the actual UTF-8 stream at 24 KiB even without Content-Length', async () => {
  const authorize = vi.fn(async () => null);
  const handle = createCapturePost(authorize);
  const data = body();
  data.request.display.displayName = 'é'.repeat(6000);
  const remaining = 24 * 1024 - Buffer.byteLength(JSON.stringify(data));
  data.request.display.displayName += 'x'.repeat(remaining);
  await held(await handle(post(JSON.stringify(data))));
  expect(authorize).toHaveBeenCalledTimes(1);
  data.request.display.displayName += 'x';
  await held(await handle(post(JSON.stringify(data))));
  expect(authorize).toHaveBeenCalledTimes(1);
});

it('fails closed for absent, withdrawn or failed authorization and an aborted request', async () => {
  const deny = vi.fn(async () => { throw Error('private failure'); });
  await held(await createCapturePost()(post()));
  await held(await createCapturePost(deny)(post(undefined, { signal: AbortSignal.abort() })));
  expect(deny).not.toHaveBeenCalled();
  await held(await createCapturePost(deny)(post()));
  expect(deny).toHaveBeenCalledOnce();
  await held(await createCapturePost(async () => null)(post()));
});

it.each(['complete', 'absent', 'unknown start', 'conflict', 'wrong original', 'no Contact'])(
  'reconciles one interrupted reply, never retrying the POST (%s)', async scenario => {
    const { bound } = await capture(scenario !== 'no Contact');
    const once = bound.submitOnce;
    const send = vi.fn(async (...args: Parameters<CapturePort['submitOnce']>) => {
      await once(...args);
      throw Error('unknown reply');
    });
    bound.submitOnce = send;
    if (scenario !== 'absent') {
      bound.interrupted = async () => scenario === 'unknown start' ? null : { startMs: 11, observedMs: 13,
        ...(scenario === 'conflict' ? { submissionId: 'different-id' } : {}) };
    }
    if (scenario === 'wrong original') {
      bound.originals = async () => ({ coverage: 'complete', throughMs: 14, results: [] });
    }
    const contact = vi.spyOn(bound, 'verifyContact');
    const response = await createCapturePost(async () => bound)(post());
    expect(send).toHaveBeenCalledTimes(1);
    if (scenario === 'complete') {
      expect(response.status).toBe(200);
      expect(await response.text()).toBe('{"capture":"recovered"}');
      expect(contact.mock.calls[0]?.[0].recovered).toBe(true);
    } else await held(response);
  },
);
