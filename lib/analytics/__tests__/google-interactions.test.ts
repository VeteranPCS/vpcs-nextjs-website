// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bindGoogleLinks } from '../google-interactions';

const optedOut = vi.hoisted(() => vi.fn());
vi.mock('posthog-js', () => ({ default: { has_opted_out_capturing: optedOut } }));

const site = 'https://www.veteranpcs.com';
const layer: unknown[] = [];
const outbound = { event: 'vpcs_outbound_click' };
const download = { event: 'vpcs_file_download' };
const cleanups: Array<() => void> = [];

function visit(url: string) {
  const env = globalThis as typeof globalThis & { jsdom: { reconfigure(config: { url: string }): void } };
  env.jsdom.reconfigure({ url });
}

function activate(href: string) {
  const a = document.createElement('a');
  a.href = href;
  a.id = 'private-id';
  a.innerHTML = '<span>private text</span>';
  document.body.appendChild(a);
  // Stop jsdom following the test URL after the capture-phase observer runs.
  let canceled = true;
  a.addEventListener('click', e => {
    canceled = e.defaultPrevented;
    e.preventDefault();
  });
  a.firstElementChild!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  expect(canceled).toBe(false);
  expect(a.getAttribute('href')).toBe(href);
}

beforeEach(() => {
  optedOut.mockReset();
  vi.stubEnv('NEXT_PUBLIC_VPCS_ANALYTICS_ENABLED', '1');
  vi.stubEnv('NEXT_PUBLIC_BUYER_MEASUREMENT_ENABLED', '0');
  vi.stubGlobal('dataLayer', layer);
  visit(site + '/contact-agent?id=private&fn=private');
});
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  layer.length = 0;
  delete window.vpcsAnalyticsConsent;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('Google link counts', () => {
  it('counts an external file in both categories without copying any URL, filename or DOM fields', () => {
    cleanups.push(bindGoogleLinks());
    activate('https://docs.example.com/private.PDF?token=private#page=1');
    expect(layer).toStrictEqual([outbound, download]);
  });

  it('classifies relative files, share actions, and deceptive host suffixes by parsed URL', () => {
    visit('https://veteranpcs.com/');
    cleanups.push(bindGoogleLinks());
    activate('/downloads/guide.xlsx#tab');
    activate('//resources.veteranpcs.com/archive.zip?check=private');
    activate('http://share.example.com/?next=private.pdf');
    activate('https://veteranpcs.com.example.org/');
    activate('https://other-veteranpcs.com/');
    expect(layer).toStrictEqual([download, download, outbound, outbound, outbound]);
  });

  it('ignores ordinary internal links, non-web schemes, malformed targets and unrelated controls', () => {
    cleanups.push(bindGoogleLinks());
    for (const href of ['#lenders', '/contact-lender?file=not.pdf', 'https://veteranpcs.com',
      'https://www.veteranpcs.com./', 'http://news.veteranpcs.com/', 'mailto:example@example.org',
      'tel:123', 'data:text/plain,example.pdf', 'blob:https://example.org/file.pdf', 'https://[']) activate(href);
    document.body.appendChild(document.createElement('button')).click();
    expect(layer).toEqual([]);
  });

  it('rechecks consent and public source eligibility on every click, including after navigation', () => {
    vi.stubEnv('NEXT_PUBLIC_BUYER_MEASUREMENT_ENABLED', '1');
    vi.stubEnv('NEXT_PUBLIC_BUYER_IDENTITY_ROLLOUT', 'sitewide');
    vi.stubEnv('NEXT_PUBLIC_BUYER_MARKETS', 'alabama');
    cleanups.push(bindGoogleLinks());
    activate('/guide.pdf');
    window.vpcsAnalyticsConsent = 'granted';
    activate('/guide.pdf');
    visit(site + '/blog/private-unregistered');
    activate('/guide.pdf');
    visit(site + '/alabama');
    window.vpcsAnalyticsConsent = 'denied';
    activate('/guide.pdf');
    window.vpcsAnalyticsConsent = 'granted';
    activate('https://example.org/');
    expect(layer).toStrictEqual([download, outbound]);
  });

  it('respects a buyer SDK veto and preserves the granted backup when the SDK is unavailable', () => {
    vi.stubEnv('NEXT_PUBLIC_BUYER_MEASUREMENT_ENABLED', '1');
    vi.stubEnv('NEXT_PUBLIC_BUYER_IDENTITY_ROLLOUT', 'sitewide');
    vi.stubEnv('NEXT_PUBLIC_BUYER_MARKETS', 'all');
    window.vpcsAnalyticsConsent = 'granted';
    cleanups.push(bindGoogleLinks());
    optedOut.mockReturnValue(true);
    activate('https://example.org/private.pdf');
    expect(layer).toEqual([]);
    optedOut.mockImplementation(() => { throw Error('offline'); });
    activate('https://example.org/private.pdf');
    expect(layer).toEqual([outbound, download]);
  });

  it('does not run on preview, loopback, non-production origins or when analytics is disabled', () => {
    for (const origin of ['https://preview.veteranpcs.com', 'http://127.0.0.1:3287',
      'http://www.veteranpcs.com', 'https://www.veteranpcs.com:9000', 'https://www.veteranpcs.com.example.org']) {
      visit(origin + '/');
      cleanups.push(bindGoogleLinks());
      activate('https://example.org/file.pdf');
    }
    visit(site + '/');
    vi.stubEnv('NEXT_PUBLIC_VPCS_ANALYTICS_ENABLED', '0');
    cleanups.push(bindGoogleLinks());
    activate('/file.pdf');
    expect(layer).toEqual([]);
  });

  it('observes once across overlapping mounts and cleans up without dropping genuine repeats', () => {
    const first = bindGoogleLinks(), second = bindGoogleLinks();
    cleanups.push(first, second);
    activate('/guide.pdf');
    first();
    first();
    activate('/guide.pdf');
    second();
    activate('/guide.pdf');
    expect(layer).toStrictEqual([download, download]);
  });

  it('lets the link work when the data layer rejects writes', () => {
    vi.stubGlobal('dataLayer', Object.freeze([]));
    cleanups.push(bindGoogleLinks());
    activate('https://example.org/file.pdf');
    expect(layer).toEqual([]);
  });
});
