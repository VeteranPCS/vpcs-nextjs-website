// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://vpcs-nextjs-website-example-veteranpcs.vercel.app/partner"}
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { PartnerSession } from '../PartnerSession';
import { createPartnerHttp, type PartnerHttp } from '../partnerHttp';
import { demo, offlineBoulder } from '../offlineBoulder';
import type { PartnerPort } from '../contract';

vi.mock('server-only', () => ({}));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const host = 'vpcs-nextjs-website-example-veteranpcs.vercel.app';
const origin = 'https://' + host;
const url = origin + '/api/v1/hubspot/agent-actions';
const headers = { host, origin, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' };
const view = { action: 'view', version: 1 };
const progress = { action: 'progress', version: 2, status: 'Attempted', nextContact: '2027-01-07' };
const summary = () => new Request(url, { headers: { host, 'sec-fetch-site': 'same-origin' } });
const post = (input: unknown, change = {}) => new Request(url, { method: 'POST', headers: { ...headers, ...change },
  body: typeof input === 'string' ? input : JSON.stringify(input) });
async function denied(reply: Response) {
  expect(reply.status).toBe(403);
  expect(reply.headers.get('cache-control')).toBe('private, no-store');
  expect(await reply.json()).toStrictEqual({ kind: 'unavailable' });
}

function fixture() {
  let active = true, session = 'fictional-session';
  const caseData = offlineBoulder({
    principal: () => active ? { subject: demo.subject, session, expiresAt: '2027-01-05T00:00:00.000Z' } : null,
    assignment: () => ({ deal: demo.deal, revision: demo.revision, agents: [demo.partner],
      service: 'agent', active: true, open: true }),
    now: () => '2027-01-04T20:30:00.000Z', businessDate: () => '2027-01-04',
  });
  let port: PartnerPort = caseData.session();
  const authorize = vi.fn<PartnerHttp['authorize']>(() => {
    const currentSession = session;
    return active ? { port, current: () => active && currentSession === session } : null;
  });
  const route = createPartnerHttp({ host, authorize });
  function replace() { session = 'second-session'; port = caseData.session(); }
  return { route, replace, authorize, revoke() { active = false; }, observe: caseData.observe };
}

it('limits each explicit action to the current authenticated session and requires a deliberate reopen', async () => {
  const { route, observe, replace, authorize } = fixture();
  const get = await route.GET(summary());
  expect(await get.json()).toStrictEqual({ kind: 'summary',
    referral: { label: 'Agent referral', city: 'Boulder', state: 'CO', version: 1 } });
  expect(authorize.mock.calls[0]![1]).toBeNull();
  expect(observe().events).toHaveLength(0);
  const response = await route.POST(post(view));
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  expect((await response.json()).kind).toBe('viewed');
  expect(Object.isFrozen(authorize.mock.calls[1]![1])).toBe(true);
  replace();
  expect((await route.GET(summary())).status).toBe(200);
  await denied(await route.POST(post(progress)));
  expect(observe().events).toHaveLength(1);
  expect((await route.POST(post({ ...view, version: 2 }))).status).toBe(200);
  expect((await route.POST(post(progress))).status).toBe(200);
  await denied(await route.POST(post(progress)));
  expect(observe().events.map(e => e.action)).toEqual(['view', 'progress']);
});

it('rejects request ambiguity, identity and case selectors before invoking admission', async () => {
  const { route, authorize } = fixture();
  for (const req of [new Request(url + '?deal=1', { headers }), new Request(url, { headers: { ...headers, host: 'other' } }),
    new Request(url.replace('example', 'second'), { headers }), new Request(url.replace('https:', 'http:'), { headers }),
    new Request(url, { headers: { ...headers, origin: 'https://other.example.test' } }), post(view)]) {
    await denied(await route.GET(req));
  }
  for (const req of [summary(), post(view, { origin: '' }), post(view, { 'sec-fetch-site': 'cross-site' }),
    post(view, { 'content-type': 'text/plain' }), post(view, { 'content-encoding': 'gzip' }),
    post(view, { 'content-length': '99' }), post('{"action":"view","version":2,"version":1}'),
    post(' '.repeat(513)), post({ ...view, version: 0 }), post({ ...progress, nextContact: '2027-02-29' }),
    ...['subject', 'session', 'dealId', 'target', 'approval', 'agentId', 'requestId'].map(key => post({ ...view, [key]: 'other' }))]) {
    await denied(await route.POST(req));
  }
  await denied(await createPartnerHttp().GET(summary()));
  expect(authorize).not.toHaveBeenCalled();
});

it('withholds overbroad GET replies, unexpected progress and late responses after authorization changes', async () => {
  const { route, revoke, authorize } = fixture();
  const referral = { label: 'Agent referral', city: 'Boulder', state: 'CO', version: 3 } as const;
  const port: PartnerPort = {
    async summary() {
      const extra = { ...referral, internal: 'not-public' };
      return { kind: 'summary', referral: extra };
    },
    async submit() {
      return { kind: 'viewed', referral, customer: { name: 'Example', phone: 'sample', email: 'example@example.test' },
        viewedAt: '2027-01-04T20:00:00.000Z', attemptDate: progress.nextContact, progress: null };
    },
  };
  authorize.mockReturnValueOnce({ port, current: () => true }).mockReturnValueOnce({ port, current: () => true });
  await denied(await route.GET(summary()));
  await denied(await route.POST(post(progress)));
  let available = true;
  authorize.mockReturnValueOnce({ port: { ...port, async submit(command) {
    const response = await port.submit(command);
    available = false;
    revoke();
    return response;
  } }, current: () => available });
  await denied(await route.POST(post({ ...view, version: 2 })));
  expect(available).toBe(false);
  await denied(await route.GET(summary()));
});

// In-memory Fetch boundary. The browser and handler use real Requests and
// Responses. No HTTP listener, deployment, login, delivery or CRM connection.
function browser(loseReply = false) {
  const { route, observe, replace } = fixture();
  const transport = vi.fn(async (address: string, init: RequestInit) => {
    const method = init.method === 'POST' ? 'POST' : 'GET';
    const request = new Request(address, { method, body: init.body, headers: {
      ...Object.fromEntries(new Headers(init.headers)), host, origin, 'sec-fetch-site': 'same-origin',
    } });
    const result = await route[method](request);
    if (loseReply && method === 'POST') throw Error('reply lost');
    return Object.defineProperty(result, 'url', { value: address });
  });
  vi.stubGlobal('fetch', transport);
  const app = render(createElement(PartnerSession, { instance: 'mount-one' }));
  return { observe, transport, switchLogin() {
    replace();
    app.rerender(createElement(PartnerSession, { instance: 'mount-two' }));
  } };
}

it('uses only the scoped commands, renders a final receipt and clears details on replacement', async () => {
  const f = browser();
  expect(await screen.findByText('Protected Dev Test · Fictional data')).toBeTruthy();
  const button = await screen.findByRole('button', { name: 'View Lead' });
  expect(f.transport).toHaveBeenCalledOnce();
  expect(screen.queryByText('Alex Example')).toBeNull();
  fireEvent.click(button);
  fireEvent.change(await screen.findByLabelText('Progress status'), { target: { value: 'Attempted' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save progress' }));
  expect(await screen.findByText('Progress saved.')).toBeTruthy();
  expect(screen.getByText(progress.nextContact)).toBeTruthy();
  expect(screen.queryByRole('form')).toBeNull();
  expect(f.observe().events).toHaveLength(2);
  expect(f.transport.mock.calls.map(([, init]) => init.body)).toEqual([undefined, JSON.stringify(view), JSON.stringify(progress)]);
  for (const [address, init] of f.transport.mock.calls) {
    expect(address).toBe(url);
    expect(init).toMatchObject({ mode: 'same-origin', redirect: 'error', credentials: 'same-origin', cache: 'no-store' });
  }
  f.switchLogin();
  expect(screen.queryByText('Alex Example')).toBeNull();
  fireEvent.click(await screen.findByRole('button', { name: 'View Lead' }));
  expect(await screen.findByText('Alex Example')).toBeTruthy();
  expect(screen.queryByRole('form')).toBeNull();
  expect(f.observe().events).toHaveLength(2);
});

it('never repeats a POST when its response is lost', async () => {
  const f = browser(true);
  fireEvent.click(await screen.findByRole('button', { name: 'View Lead' }));
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(f.transport.mock.calls.map(([, init]) => init.method)).toEqual(['GET', 'POST']);
  expect(f.observe().events).toHaveLength(1);
  expect(screen.queryByText('Alex Example')).toBeNull();
});
