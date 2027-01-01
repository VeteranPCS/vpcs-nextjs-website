// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://vpcs-nextjs-website-example-veteranpcs.vercel.app/"}
import { StrictMode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { prepareWebsiteAgentAnswers } from '@/lib/hubspot/websiteAgentAnswers';
import { WebsiteBoulderPage } from '../WebsiteBoulderPage';
import { createWebsiteRoutes } from '../websiteAssembly';
import { fixture } from '../checks/reviewFixture';
import type { CaptureEvidence, CapturePort } from '../boulderCaptureServer';
import type { WebsiteStatusEvidence } from '../websiteStatus';

vi.mock('server-only', () => ({}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStorage.clear();
  vi.useRealTimers();
});

it.each([false, true])('pairs once and checks the same request through both routes on reload, lost reply=%s', async lost => {
  const { input: { answers, ...card }, port } = fixture();
  const { server, choice } = fixture();
  const { attempt, href } = card;
  const { requestId, observed: target } = server.form;
  const { host, origin } = window.location;
  history.replaceState(null, '', href);
  const post = origin + '/api/v1/hubspot/agent-presentations';
  const status = origin + '/api/v1/hubspot/agent-status?attempt=' + attempt;
  const clearance = 'fixture.clearance', dispatch = 'fixture.dispatch';
  const { firstName, lastName, email, phone, currentBase, state, destinationBase,
    howDidYouHear, tellusMore, additionalComments } = answers;
  const ordered = { firstName, lastName, email, phone, currentBase, state, destinationBase,
    howDidYouHear, tellusMore, additionalComments };
  const callback = Object.entries({ ...ordered, submission_attempt_id: attempt });
  const website: Parameters<typeof prepareWebsiteAgentAnswers> = [href, choice, callback, server];
  const prepared = await prepareWebsiteAgentAnswers(...website);
  if (typeof prepared === 'string' || prepared.kind !== 'pending-profile') throw Error('Unavailable');
  const operator = { website, retained: prepared.retained, reservation: { requestId, target },
    action: { ...JSON.parse(prepared.retained).answers, submission_attempt_id: attempt } };
  const wire = [...prepared.entries, ['submission_attempt_id', attempt] as const];
  const admission = port.current()!;
  const reference = 'e'.repeat(32), conversionId = 'conversion-one';
  const approval = { operator, admission, wire, reference };
  const submit = vi.fn<CapturePort['submitOnce']>(async () => ({ startMs: 100, endMs: 140 }));
  let receipt: CaptureEvidence | undefined;
  const listing = () => ({ coverage: 'complete' as const, throughMs: 150, results: [
    { conversionId, submittedAt: 120, pageUrl: '', values: [...submit.mock.calls[0]![0]].reverse() },
  ] });
  const capture: CapturePort = {
    current: () => approval,
    async claimOnce(record, _fields, valid) { return valid() && JSON.stringify(record.callback) === JSON.stringify(callback); },
    async ready(valid) { return valid(); },
    submitOnce: submit,
    async originals() { return listing(); },
    async verifyContact(value, valid) { receipt = value; return valid() && value.conversionId === conversionId; },
  };
  const read = vi.fn(async (): Promise<WebsiteStatusEvidence | null> => {
    if (!receipt) return null;
    const contactId = '201', dealId = '101';
    const person = { requestId, contactId, customerKey: 'person' };
    const identityEvidence = { ...person, target, source: 'independent-server', coverage: 'complete',
      resolution: 'verified-new-native', revision: 'one', distinctIdentities: 1, unresolved: 0, conflicts: 0 };
    const customer = { ...person, identityEvidence, currentIdentityRevision: 'one' };
    const original = { source: 'independent-server' as const, ...listing(), fromMs: 100, expected: [...submit.mock.calls[0]![0]] };
    const captured = { source: 'independent-server', coverage: 'complete', reference, requestId, attempt,
      target, receipt, original, customer, customerBinding: JSON.stringify(identityEvidence),
      attribution: { contactId, sourceType: 'FORM', sourceId: conversionId, marker: reference, createdMs: 120 } } as const;
    if (read.mock.calls.length === 1) return { ...captured, phase: 'received', claim: 'absent', deals: [] };
    // Only the second independent read has complete assignment evidence.
    const title = 'Alex Example - Boulder, CO';
    const regionalOwner = JSON.parse(JSON.parse(server.reviewed).originalSelection).regionalOwner;
    const retainedBinding = JSON.stringify({ identity: target, requestId, optIn: null, regionalOwner,
      fields: { firstname: 'Alex', lastname: 'Example', email: 'alex@example.test', mobilephone: '2025550100',
        vpcs_destination_state: 'co', vpcs_customer_intake_bucket: 'chose_an_agent', vpcs_destination_base: 'Base B' } });
    return { ...captured, phase: 'spent', spent: { requestId, attempt, reference, conversionId, contactId, dealId },
      expected: { ...customer, dealId, ownerByRegion: { BETH: '42001' }, original: { retainedBinding, target,
        assignmentRevision: 'assignment-one', agentId: 'agent-one', areaId: 'city-one', city: 'Boulder', state: 'CO', region: 'BETH', title } },
      observed: { source: 'independent-readback', target, requestId, assignmentRevision: 'assignment-one',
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
  });
  const routes = createWebsiteRoutes({
    async capture(a, b) { return a === clearance && b === dispatch ? capture : null; },
    async status() {
      if (!receipt) return null;
      const gate = { host, protected: true as const, reference, review: { record: receipt.original, operator, admission, wire } };
      return { current: () => gate, read };
    },
  });
  const replies: string[] = [];
  const bridge = vi.fn<typeof fetch>(async (url, init) => {
    const headers = new Headers(init?.headers);
    headers.set('host', host);
    headers.set('origin', origin);
    headers.set('sec-fetch-site', 'same-origin');
    const request = new Request(String(url), { ...init, headers });
    if (url !== post && url !== status) throw Error('Unapproved destination');
    const response = await (url === post ? routes.capture : routes.status)(request);
    replies.push(await response.clone().text());
    if (lost && url === post) throw Error('Reply lost after server acceptance');
    return Object.defineProperty(response, 'url', { value: url });
  });
  vi.stubGlobal('fetch', bridge);
  const renderPage = () => render(<StrictMode><WebsiteBoulderPage card={card} /></StrictMode>);
  const view = renderPage();
  const send = screen.getByRole('button', { name: 'Send request' }) as HTMLButtonElement;
  expect(send.disabled).toBe(true);
  fireEvent.click(screen.getByText('Test operator setup'));
  fireEvent.input(screen.getByLabelText('Clearance'), { target: { value: clearance } });
  fireEvent.input(screen.getByLabelText('Dispatch'), { target: { value: clearance } });
  expect(send.disabled).toBe(true);
  fireEvent.input(screen.getByLabelText('Dispatch'), { target: { value: dispatch } });
  expect(send.disabled).toBe(false);
  for (const [name, value] of Object.entries(answers)) {
    if (name !== 'state') fireEvent.change(view.container.querySelector('[name="' + name + '"]')!, { target: { value } });
  }
  expect(bridge).not.toHaveBeenCalled();
  fireEvent.click(send);
  fireEvent.click(send);
  await screen.findByText(/We received your request/);
  await screen.findByRole('button', { name: 'Check request status' });
  expect(await vi.waitFor(() => { expect(replies).toHaveLength(2); return replies; }))
    .toEqual(['{"capture":"accepted"}', '{"status":"received"}']);
  expect(view.container.querySelector('input, form, details')).toBeNull();
  expect(Object.entries(sessionStorage)).toEqual([['vpcs:boulder:sent:' + attempt, '1']]);
  view.unmount();
  renderPage();
  await screen.findByText('Your referral is confirmed.');
  expect(screen.getByText('Your assigned agent is Sam Example in Boulder, CO.')).toBeTruthy();
  expect(document.querySelector('input, form, details, button')).toBeNull();
  const options = { mode: 'same-origin', credentials: 'same-origin', referrerPolicy: 'origin', cache: 'no-store', redirect: 'error' };
  const get = [status, { ...options, method: 'GET', signal: expect.any(AbortSignal) }];
  expect(bridge.mock.calls).toEqual([
    [post, { ...options, method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ request: { attempt, href, display: card.display, answers: ordered }, clearance, dispatch }) }],
    get, get,
  ]);
  expect(replies[2]).toBe('{"status":"verified"}');
  expect(read).toHaveBeenCalledTimes(2);
  expect(submit).toHaveBeenCalledTimes(1);
  expect(submit.mock.calls[0]![0]).toHaveLength(12);
});

// Exercise the real outer pairing boundary and the actual fetch signal.
it.each(['deadline', 'unmount', 'pagehide', 'hashchange', 'popstate', 'attempt', 'selection'])(
  'aborts the old customer GET on %s without reopening the capture', async change => {
    vi.useFakeTimers();
    const { attempt, href, display } = fixture().input;
    const card = { attempt, href, display };
    sessionStorage.setItem('vpcs:boulder:sent:' + attempt, '1');
    history.replaceState(null, '', href);
    const requests = vi.fn<typeof fetch>((_url, options) => new Promise<Response>((_resolve, reject) => {
      options?.signal?.addEventListener('abort', () => reject(Error('Aborted')));
    }));
    vi.stubGlobal('fetch', requests);
    const page = render(<StrictMode><WebsiteBoulderPage card={card} /></StrictMode>);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(requests).toHaveBeenCalledTimes(1);
    const first = requests.mock.calls[0]![1];
    expect(first?.method).toBe('GET');
    if (change === 'deadline') {
      await act(() => vi.advanceTimersByTimeAsync(14_999));
      expect(first?.signal?.aborted).toBe(false);
      await act(() => vi.advanceTimersByTimeAsync(1));
      expect(screen.getByText(/couldn’t confirm/)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Check request status' }));
      expect(requests).toHaveBeenCalledTimes(2);
      expect(requests.mock.calls[1]![1]?.signal?.aborted).toBe(false);
    } else if (change === 'unmount') {
      page.unmount();
    } else if (change === 'attempt' || change === 'selection') {
      const changed = change === 'attempt' ? { ...card, attempt: '00000000-0000-4000-8000-000000000497' }
        : { ...card, display: { ...display, contextKey: 'other-context' } };
      page.rerender(<StrictMode><WebsiteBoulderPage card={changed} /></StrictMode>);
      expect(page.container.querySelector('form, input, details')).toBeNull();
      page.rerender(<StrictMode><WebsiteBoulderPage card={card} /></StrictMode>);
      expect(screen.getByText(/unavailable/)).toBeTruthy();
    } else {
      act(() => window.dispatchEvent(new Event(change)));
    }
    expect(first?.signal?.aborted).toBe(true);
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(requests.mock.calls.map(([, options]) => options?.method)).toEqual(change === 'deadline' ? ['GET', 'GET'] : ['GET']);
    expect(page.container.querySelector('form, input, details')).toBeNull();
  });

it.each([false, true])('keeps the same transport on an equivalent card refresh, verified=%s', async verified => {
  vi.useFakeTimers();
  const { attempt, href, display } = fixture().input;
  const card = { attempt, href, display };
  sessionStorage.setItem('vpcs:boulder:sent:' + attempt, '1');
  history.replaceState(null, '', href);
  const requests = vi.fn<typeof fetch>(async (url, options) => {
    if (verified) return Object.defineProperty(Response.json({ status: 'verified' }), 'url', { value: url });
    return new Promise<Response>((_, reject) => options?.signal?.addEventListener('abort', () => reject(Error('Aborted'))));
  });
  vi.stubGlobal('fetch', requests);
  const page = render(<WebsiteBoulderPage card={card} />);
  await act(() => vi.advanceTimersByTimeAsync(0));
  page.rerender(<WebsiteBoulderPage card={structuredClone(card)} />);
  expect(screen.getByText(verified ? 'Your referral is confirmed.' : 'Checking your request…')).toBeTruthy();
  expect(requests.mock.calls.map(([, options]) => options?.method)).toEqual(['GET']);
  if (!verified) expect(requests.mock.calls[0]![1]?.signal?.aborted).toBe(false);
  expect(page.container.querySelector('form, input, details')).toBeNull();
});
