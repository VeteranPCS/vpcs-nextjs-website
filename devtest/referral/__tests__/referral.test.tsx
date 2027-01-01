// @vitest-environment jsdom
import { createHash } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { NextRequest } from 'next/server';
import sharp from 'sharp';
import { createReferral, type ReferralApproval } from '../referral';
import { proxy } from '../proxy';
import Page from '../app/contact-agent/page';
import { GET } from '../app/directory/reviewed-portrait.webp/route';

vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({ headers: async () => new Headers({ host: 'example.invalid' }) }));
afterEach(cleanup);

async function fixture() {
  const bytes = await sharp({ create: { width: 2, height: 2, channels: 3, background: 'white' } }).webp().toBuffer();
  const agent = { alias: 'sample', displayName: 'Example Agent' };
  const projection = {
    agent, areas: ['Boulder', 'Denver', 'Pueblo'].map(name => ({ name, key: name.toLowerCase(), state: 'CO' as const })),
    reviewedPortrait: { alias: agent.alias, path: '/directory/reviewed-portrait.webp' as const, verified: true as const },
  };
  const expected: ReferralApproval = {
    origin: 'https://example.invalid', deployment: 'synthetic', environment: 'dev-test',
    expiresAtMs: Date.now() + 60000, portraitSha256: createHash('sha256').update(bytes).digest('hex'), projection,
  };
  const observed = { ...JSON.parse(JSON.stringify(expected)), protected: true, operatorVerified: true };
  const review = {
    synthetic: true as const, attempt: '00000000-0000-4000-8000-000000000497',
    href: '/contact-agent?form=agent&agent=sample&state=colorado&area=boulder',
    display: { ...agent, areaName: 'Boulder', areaKey: 'boulder', state: 'CO', contextKey: 'example', requestKey: 'review' },
    answers: { firstName: 'Sample', lastName: 'Example', email: 'sample@example.invalid', phone: '',
      currentBase: 'Example Base', destinationBase: 'Boulder', state: 'CO', howDidYouHear: 'Other',
      tellusMore: 'Synthetic source', additionalComments: 'Synthetic notes' },
  };
  const pin = { hostedGate: 'approved-dev-test', operatorVerified: true, wire: 'reserved-requestRef-verified',
    attempt: review.attempt, projection, review } as const;
  const source = { expected, observe: () => observed, readStagedWebp: () => bytes, capture: { review, readPin: () => pin } };
  return { source, observed, bytes };
}

it('leaves both actual Node entries closed without the private assembler', async () => {
  render(await Page());
  expect(screen.getByRole('status').textContent).toContain('Submission disabled');
  expect((await GET()).status).toBe(404);
});

it('serves the exact pinned image and enables only an explicit reviewed choice', async () => {
  const { source, bytes } = await fixture();
  const app = createReferral(async () => source);
  const image = await app.portrait();
  expect(image.headers.get('cache-control')).toContain('no-store');
  expect(image.headers.get('content-type')).toBe('image/webp');
  expect(Buffer.from(await image.arrayBuffer())).toEqual(bytes);
  const { container } = render(await app.page());
  expect(container.innerHTML).not.toContain(source.expected.portraitSha256);
  expect(screen.queryByText('Confirm Dev Test capture')).toBeNull();
  fireEvent.click(screen.getByText('Boulder, CO'));
  fireEvent.click(screen.getByRole('button', { name: 'Example Agent' }));
  expect(screen.getByText('Confirm Dev Test capture')).toBeTruthy();
});

it('keeps review only when the independent attempt no longer matches', async () => {
  const { source } = await fixture();
  const app = createReferral(async () => ({ ...source, capture: { ...source.capture, readPin: () => null } }));
  render(await app.page());
  expect(screen.getByText('Submission unavailable')).toBeTruthy();
  expect(screen.queryByDisplayValue('sample@example.invalid')).toBeNull();
});

it.each(['deployment', 'protection', 'operator', 'expiry', 'origin', 'extra', 'alias', 'bytes', 'drift'])(
  'withholds display and bytes on %s failure', async failure => {
    const { source, observed, bytes } = await fixture();
    if (failure === 'deployment') observed.deployment = 'different';
    if (failure === 'protection') observed.protected = false;
    if (failure === 'operator') observed.operatorVerified = false;
    if (failure === 'expiry') observed.expiresAtMs = source.expected.expiresAtMs = Date.now();
    if (failure === 'origin') observed.origin = source.expected.origin = 'https://other.invalid';
    if (failure === 'extra') Object.assign(source.expected.projection.agent, { extra: 'unexpected' });
    if (failure === 'alias') source.expected.projection.reviewedPortrait.alias = 'other';
    if (failure === 'bytes') bytes.fill(0);
    if (failure === 'drift') source.readStagedWebp = () => { observed.protected = false; return bytes; };
    const app = createReferral(async () => source);
    render(await app.page());
    expect(screen.getByText(/Referral unavailable/)).toBeTruthy();
    expect((await app.portrait()).status).toBe(404);
  });

it('forwards a fresh script nonce to Next and the browser and limits connections to same origin', () => {
  const request = new NextRequest('https://example.invalid/contact-agent', {
    headers: { 'content-security-policy': 'unexpected', 'x-nonce': 'unexpected' },
  });
  const headers = proxy(request).headers;
  const policy = headers.get('content-security-policy');
  expect(policy).toMatch(/script-src 'nonce-[A-Za-z0-9+/]{24}' 'strict-dynamic'/);
  expect(policy).toContain("connect-src 'self'");
  expect(policy).toContain("frame-ancestors 'none'");
  expect(headers.get('x-middleware-request-content-security-policy')).toBe(policy);
  expect(headers.get('x-middleware-request-x-nonce')).toBeNull();
  expect(proxy(request).headers.get('content-security-policy')).not.toBe(policy);
});

it('admits only the verified Colorado card and keeps the synthetic answer sheet on the server', async () => {
  const { source } = await fixture();
  const app = createReferral(async () => ({ ...source, website: 'selected-agent' }));
  const ui = render(await app.colorado());
  expect(screen.getByRole('link').getAttribute('href')).toBe(source.capture.review.href);
  history.replaceState(null, '', source.capture.review.href);
  const node = await app.page();
  expect(Object.keys((node.props as { card: { display: object } }).card.display)).toEqual([
    'requestKey', 'contextKey', 'alias', 'displayName', 'state', 'areaKey', 'areaName',
  ]);
  expect(JSON.stringify(node.props)).not.toContain('sample@example.invalid');
  ui.rerender(node);
  expect(screen.getByRole('button', { name: 'Send request' })).toBeTruthy();
  expect(screen.queryByText('Operator only')).toBeNull();
  expect(screen.queryByDisplayValue('sample@example.invalid')).toBeNull();
  const expired = createReferral(async () => ({ ...source, website: 'selected-agent',
    capture: { ...source.capture, readPin: () => null } }));
  ui.rerender(await expired.page());
  expect(screen.queryByRole('button')).toBeNull();
  ui.rerender(await expired.colorado());
  expect(screen.queryByRole('link')).toBeNull();
  history.replaceState(null, '', '/');
});
