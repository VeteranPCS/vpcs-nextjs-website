// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://vpcs-nextjs-website-example-veteranpcs.vercel.app/"}
import { createHash } from 'node:crypto';
import { StrictMode } from 'react';
import { NextRequest } from 'next/server';
import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { fixture } from '../checks/reviewFixture';
import { createReferral, type ReferralApproval, type WebsiteStatusPin } from '../referral';
import { proxy } from '../proxy';
import { createStatusOnlyRoutes } from '../websiteAssembly';
import { WebsiteReceipt } from '../WebsiteReceipt';

const inbound = vi.hoisted(() => new Headers());
vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({ headers: async () => inbound }));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  history.replaceState(null, '', '/');
});

function visit(path: string) {
  history.replaceState(null, '', path);
  const request = new NextRequest(location.href, { headers: { 'x-vpcs-status-path': fixture().input.href } });
  const forwarded = proxy(request).headers.get('x-middleware-request-x-vpcs-status-path');
  inbound.set('host', location.host);
  inbound.delete('x-vpcs-status-path');
  if (forwarded) inbound.set('x-vpcs-status-path', forwarded);
}

function setup() {
  const { href, attempt, display } = fixture().input;
  const card = { href, attempt, display: { ...display } };
  const bytes = Buffer.from('synthetic portrait');
  const projection: ReferralApproval['projection'] = {
    agent: { alias: display.alias, displayName: display.displayName },
    areas: ['Denver', 'Boulder', 'Pueblo'].map(name => ({ key: name.toLowerCase(), name, state: 'CO' })),
    reviewedPortrait: { alias: display.alias, path: '/directory/reviewed-portrait.webp', verified: true },
  };
  const expected: ReferralApproval = { environment: 'dev-test', origin: location.origin, deployment: 'preview',
    portraitSha256: createHash('sha256').update(bytes).digest('hex'), projection, expiresAtMs: Date.now() + 60_000 };
  const pin: WebsiteStatusPin = JSON.parse(JSON.stringify({ hostedGate: 'approved-dev-test', operatorVerified: true,
    wire: 'existing-request-status-only', origin: expected.origin, deployment: expected.deployment, projection, card }));
  const observed = { ...expected, protected: true, operatorVerified: true } as const;
  const source = { expected, website: 'status-only' as const, status: { card, readPin: (): WebsiteStatusPin | null => pin },
    observe: () => observed, readStagedWebp: () => bytes };
  return { card, source, pin, observed, site: createReferral(async () => source) };
}

it('opens the same existing case from Colorado or a fresh tab and refreshes by explicit GET', async () => {
  const { card, site } = setup();
  const url = location.origin + '/api/v1/hubspot/agent-status?attempt=' + card.attempt;
  const get = vi.fn(async () => Object.defineProperty(Response.json({
    status: get.mock.calls.length === 1 ? 'received' : 'verified',
  }), 'url', { value: url }));
  vi.stubGlobal('fetch', get);
  visit('/colorado');
  const preview = render(await site.colorado());
  expect(screen.getByRole('link', { name: 'View your request' }).getAttribute('href')).toBe(card.href);
  expect(get).not.toHaveBeenCalled();
  preview.unmount();
  visit(card.href);
  for (const count of [1, 3]) {
    expect(sessionStorage.length).toBe(0);
    const page = await site.page();
    expect(page.props).toEqual({ card });
    const ui = render(<StrictMode>{page}</StrictMode>);
    await screen.findByText(count === 1 ? /We received your request/ : /Your referral is confirmed/);
    expect(get).toHaveBeenCalledTimes(count);
    expect(ui.container.querySelector('input,form,select,textarea,details')).toBeNull();
    expect(screen.getAllByRole('button')).toHaveLength(1);
    if (count === 1) {
      fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
      await screen.findByText('Your referral is confirmed.');
      expect(get).toHaveBeenCalledTimes(2);
    }
    ui.unmount();
  }
  for (const call of get.mock.calls) expect(call).toEqual([url, expect.objectContaining({
    method: 'GET', credentials: 'same-origin', redirect: 'error', cache: 'no-store',
  })]);
  expect(sessionStorage.length).toBe(0);
});

it('follows a received receipt with a single delayed GET of the same attempt when verified', async () => {
  vi.useFakeTimers();
  const { card, site } = setup();
  const url = location.origin + '/api/v1/hubspot/agent-status?attempt=' + card.attempt;
  const get = vi.fn(async () => Object.defineProperty(Response.json({
    status: get.mock.calls.length === 1 ? 'received' : 'verified',
  }), 'url', { value: url }));
  vi.stubGlobal('fetch', get);
  visit(card.href);
  render(<StrictMode>{await site.page()}</StrictMode>);
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(screen.getByText(/We received your request/)).toBeTruthy();
  await act(() => vi.advanceTimersByTimeAsync(2_999));
  expect(get).toHaveBeenCalledTimes(1);
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(get).toHaveBeenCalledTimes(2);
  expect(screen.getByText('Your referral is confirmed.')).toBeTruthy();
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(get).toHaveBeenCalledTimes(2);
  for (const call of get.mock.calls) expect(call).toEqual([url, expect.objectContaining({ method: 'GET' })]);
});

it.each(['pending', 'manual', 'navigation', 'binding', 'unmount', 'hold', 'error', 'timeout'])(
  'limits receipt-only reads on %s and never loses confirmed receipt to uncertainty', async cause => {
    vi.useFakeTimers();
    const { card } = setup();
    const url = location.origin + '/api/v1/hubspot/agent-status?attempt=' + card.attempt;
    const response = (status: string) => Object.defineProperty(Response.json({ status }), 'url', { value: url });
    const slow = Promise.withResolvers<Response>();
    const get = vi.fn<typeof fetch>().mockResolvedValueOnce(response('received'));
    if (cause === 'error') get.mockRejectedValueOnce(Error('Unavailable'));
    else if (cause === 'timeout') get.mockReturnValueOnce(slow.promise);
    else get.mockImplementation(async () => response(cause === 'hold' ? 'hold' : 'pending'));
    vi.stubGlobal('fetch', get);
    visit(card.href);
    const page = render(<WebsiteReceipt card={card} />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    if (cause === 'manual') fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    if (cause === 'navigation') act(() => window.dispatchEvent(new PopStateEvent('popstate')));
    if (cause === 'binding') page.rerender(<WebsiteReceipt card={{ ...card,
      attempt: '00000000-0000-4000-8000-000000000497' }} />);
    if (cause === 'unmount') page.unmount();
    await act(() => vi.advanceTimersByTimeAsync(3_000));
    if (cause === 'timeout') {
      fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
      await act(() => vi.advanceTimersByTimeAsync(14_999));
      expect(get).toHaveBeenCalledTimes(2);
      expect(get.mock.calls[1]?.[1]?.signal?.aborted).toBe(false);
      await act(() => vi.advanceTimersByTimeAsync(1));
      expect(get.mock.calls[1]?.[1]?.signal?.aborted).toBe(true);
      await act(async () => slow.resolve(response('verified')));
    }
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    const stopped = ['navigation', 'binding', 'unmount'].includes(cause);
    expect(get).toHaveBeenCalledTimes(stopped ? 1 : cause === 'pending' ? 3 : 2);
    for (const call of get.mock.calls) expect(call).toEqual([url, expect.objectContaining({
      method: 'GET', cache: 'no-store', mode: 'same-origin', redirect: 'error',
    })]);
    if (!stopped) expect(screen.getByText(/We received your request/)).toBeTruthy();
    expect(screen.queryByRole('form')).toBeNull();
  });

it.each(['missing', 'attempt', 'capture pin', 'mixed', 'extra', 'deployment', 'unauthorized', 'revoked'])(
  'disables the directory, page and portrait for %s', async fault => {
    const { card, pin, source, site, observed } = setup();
    if (fault === 'missing') source.status.readPin = () => null;
    if (fault === 'attempt') card.attempt = '00000000-0000-4000-8000-000000000497';
    if (fault === 'capture pin') Object.assign(pin, { wire: 'reserved-requestRef-verified' });
    if (fault === 'mixed') Object.assign(source, { capture: {} });
    if (fault === 'extra') Object.assign(card, { answers: {} });
    if (fault === 'deployment') Object.assign(pin, { deployment: 'elsewhere' });
    if (fault === 'unauthorized') Object.assign(observed, { operatorVerified: false });
    if (fault === 'revoked') source.status.readPin = vi.fn().mockReturnValueOnce(pin).mockReturnValue(null);
    visit('/colorado');
    const ui = render(await site.colorado());
    expect(screen.queryByRole('link')).toBeNull();
    visit(card.href);
    ui.rerender(await site.page());
    expect(screen.getByText(/Referral unavailable/)).toBeTruthy();
    expect((await site.portrait()).status).toBe(404);
  });

it('overwrites a supplied route header and closes on selection, query or browser URL drift', async () => {
  const { card, site } = setup();
  const get = vi.fn();
  vi.stubGlobal('fetch', get);
  visit('/colorado?extra');
  const ui = render(await site.colorado());
  expect(screen.queryByRole('link')).toBeNull();
  for (const path of [card.href + '&extra', card.href.replace('aspen', 'other'), '/contact-agent']) {
    visit(path);
    ui.rerender(await site.page());
    expect(screen.getByText(/Referral unavailable/)).toBeTruthy();
  }
  visit(card.href);
  const page = await site.page();
  history.replaceState(null, '', card.href + '#changed');
  ui.rerender(page);
  await screen.findByText(/This link is unavailable/);
  expect(get).not.toHaveBeenCalled();
});

it('cannot authorize a POST from the status-only assembly', async () => {
  const status = vi.fn(async () => null);
  const routes = createStatusOnlyRoutes(status);
  const request = new Request(location.origin + '/api/v1/hubspot/agent-presentations', { method: 'POST',
    headers: { 'content-type': 'application/json', origin: location.origin }, body: '{}' });
  const response = await routes.capture(request);
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ capture: 'hold' });
  expect(request.bodyUsed).toBe(false);
  expect((await routes.status(request)).status).toBe(409);
  expect(status).not.toHaveBeenCalled();
});
