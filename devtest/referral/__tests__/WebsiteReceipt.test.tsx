// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://vpcs-nextjs-website-example-veteranpcs.vercel.app/"}
import { createHash } from 'node:crypto';
import { StrictMode } from 'react';
import { NextRequest } from 'next/server';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { fixture } from '../checks/reviewFixture';
import { createReferral, type ReferralApproval, type WebsiteStatusPin } from '../referral';
import { proxy } from '../proxy';
import { createStatusOnlyRoutes } from '../websiteAssembly';

const inbound = vi.hoisted(() => new Headers());
vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({ headers: async () => inbound }));
afterEach(() => {
  cleanup();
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

it('opens the same existing case from Colorado or a fresh tab and only refreshes by explicit GET', async () => {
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
