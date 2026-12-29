import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const optedOut = vi.hoisted(() => vi.fn());
vi.mock('posthog-js', () => ({ default: { init: vi.fn(), has_opted_out_capturing: optedOut } }));

const site = 'https://www.veteranpcs.com';
const layer: unknown[] = [];
const views = () => layer.filter(row => (row as { event?: string }).event === 'vpcs_google_view');
const fields = (index: number) => (layer[index] as IArguments)[1];
let navigation: typeof import('../google-navigation');

function browser(url: string, referrer = '') {
  const location = new URL(url);
  vi.stubGlobal('document', { referrer, title: 'private search term' });
  vi.stubGlobal('location', location);
  vi.stubGlobal('window', Object.assign(new EventTarget(), { location, dataLayer: layer }));
}

beforeEach(async () => {
  vi.resetModules();
  optedOut.mockReset();
  vi.stubEnv('NEXT_PUBLIC_VPCS_ANALYTICS_ENABLED', '1');
  vi.stubEnv('NEXT_PUBLIC_BUYER_MEASUREMENT_ENABLED', '0');
  layer.length = 0;
  browser(site + '/alabama');
  navigation = await import('../google-navigation');
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('Google route context', () => {
  it('primes the initial defaults from client instrumentation and counts a full reload again', async () => {
    browser(site + '/contact-lender?id=secret', site + '/contact-agent?fn=private');
    await import('../../../instrumentation-client');
    expect(layer).toHaveLength(1);
    expect(fields(0).page_referrer).toBe(site + '/contact-agent');
    navigation.bindGoogleNavigation('/contact-lender')?.();
    vi.resetModules();
    browser(site + '/contact-lender?id=secret');
    await import('../../../instrumentation-client');
    const fresh = await import('../google-navigation');
    fresh.bindGoogleNavigation('/contact-lender')?.();
    expect(views()).toHaveLength(2);
    expect(JSON.stringify(layer)).not.toMatch(/secret|private/);
  });

  it('queues clean defaults before GTM and gives only the committed route a view', () => {
    const url = site + '/contact-agent?id=partner&fn=private&state=alabama&utm_campaign=private#secret';
    browser(url, 'https://www.google.com/search?q=secret');
    navigation.primeGoogleNavigation();
    expect(layer).toHaveLength(1);
    expect(Object.prototype.toString.call(layer[0])).toBe('[object Arguments]');
    expect(Array.from(layer[0] as IArguments)).toEqual(['set', {
      send_page_view: false,
      page_location: site + '/contact-agent',
      page_referrer: 'https://www.google.com/',
      page_title: 'Contact Agent | VeteranPCS',
    }]);
    layer.push({ event: 'gtm.js' });
    navigation.bindGoogleNavigation('/contact-agent');
    expect(views()).toEqual([{
      event: 'vpcs_google_view',
      vpcs_page_location: site + '/contact-agent',
      vpcs_page_referrer: 'https://www.google.com/',
      vpcs_page_title: 'Contact Agent | VeteranPCS',
    }]);
    expect(JSON.stringify(layer)).not.toMatch(/partner|private|secret|utm_|"page_view"|[?#]/);
    expect(location.href).toBe(url);
  });

  it('keeps a public previous path across SPA navigation, including back and forward', () => {
    const paths = ['/alabama', '/contact-agent', '/contact-lender', '/contact-agent', '/contact-lender'];
    for (const path of paths) {
      location.href = site + path + '?id=private#section';
      navigation.bindGoogleNavigation(path)?.();
    }
    expect(views()).toEqual(paths.map((path, i) => expect.objectContaining({
      vpcs_page_location: site + path,
      vpcs_page_referrer: i === 0 ? '' : site + paths[i - 1],
    })));
    expect(JSON.stringify(layer)).not.toContain('private');
  });

  it('deduplicates strict remounts, query or fragment edits and handles restored documents once', () => {
    navigation.bindGoogleNavigation('/alabama')?.();
    location.href = site + '/alabama?area=private#agents';
    const unbind = navigation.bindGoogleNavigation('/alabama');
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: false }));
    expect(views()).toHaveLength(1);
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
    expect(views()).toHaveLength(2);
    unbind?.();
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
    expect(views()).toHaveLength(2);
    expect(JSON.stringify(layer)).not.toContain('private');
  });

  it('omits private routes, clears stale context and ignores effects from the prior route', () => {
    navigation.bindGoogleNavigation('/alabama')?.();
    location.href = site + '/blog/unregistered-secret?query=private';
    navigation.bindGoogleNavigation('/alabama');
    navigation.bindGoogleNavigation(location.pathname)?.();
    expect(views()).toHaveLength(1);
    expect(fields(layer.length - 1)).toEqual({
      page_location: site + '/', page_referrer: '', page_title: 'VeteranPCS',
    });
    location.href = site + '/blog-search?query=private';
    navigation.bindGoogleNavigation(location.pathname);
    expect(views().at(-1)).toEqual({
      event: 'vpcs_google_view', vpcs_page_location: site + '/blog-search',
      vpcs_page_referrer: '', vpcs_page_title: 'Search VeteranPCS Guides | VeteranPCS',
    });
    expect(JSON.stringify(layer)).not.toMatch(/secret|private|query/);
  });

  it.each([
    ['https://veteranpcs.com/contact-lender?id=secret', site + '/contact-lender'],
    [site + '/unknown-secret', ''],
    ['https://secret@example.com/search', ''],
    ['https://example.com/secret?term=private#flag', 'https://example.com/'],
    ['mailto:secret@example.com', ''],
    ['invalid', ''],
  ])('limits initial referrer %s to vetted paths or an external origin', (referrer, expected) => {
    browser('https://veteranpcs.com/blog/alabama-military-bases/', referrer);
    navigation.primeGoogleNavigation();
    expect(fields(0).page_location).toBe(site + '/blog/alabama-military-bases');
    expect(fields(0).page_referrer).toBe(expected);
    expect(JSON.stringify(layer)).not.toMatch(/secret|private/);
  });

  it('keeps safe defaults on an SDK veto and clears the current path on a cross-tab reset', () => {
    vi.stubEnv('NEXT_PUBLIC_BUYER_MEASUREMENT_ENABLED', '1');
    vi.stubEnv('NEXT_PUBLIC_BUYER_IDENTITY_ROLLOUT', 'sitewide');
    vi.stubEnv('NEXT_PUBLIC_BUYER_MARKETS', 'all');
    window.vpcsAnalyticsConsent = 'granted';
    optedOut.mockReturnValue(true);
    navigation.primeGoogleNavigation();
    const release = navigation.bindGoogleNavigation('/alabama');
    expect(views()).toEqual([]);
    expect(fields(0)).toMatchObject({ send_page_view: false, page_location: site + '/' });
    optedOut.mockImplementation(() => { throw Error('offline'); });
    window.dispatchEvent(new Event('vpcs:analytics-consent'));
    expect(views()).toHaveLength(1);
    optedOut.mockReturnValue(true);
    window.dispatchEvent(new Event('vpcs:visitor-reset'));
    expect(fields(layer.length - 1)).toMatchObject({ page_location: site + '/', page_referrer: '' });
    expect(views()).toHaveLength(1);
    release?.();
  });

  it('respects the existing opt-out, and requires a grant for the rolling identity', () => {
    window.vpcsAnalyticsConsent = 'denied';
    navigation.primeGoogleNavigation();
    navigation.bindGoogleNavigation('/alabama');
    expect(views()).toEqual([]);
    expect(JSON.stringify(layer)).not.toContain('alabama');
    vi.stubEnv('NEXT_PUBLIC_BUYER_MEASUREMENT_ENABLED', '1');
    vi.stubEnv('NEXT_PUBLIC_BUYER_IDENTITY_ROLLOUT', 'sitewide');
    vi.stubEnv('NEXT_PUBLIC_BUYER_MARKETS', 'all');
    delete window.vpcsAnalyticsConsent;
    window.dispatchEvent(new Event('vpcs:analytics-consent'));
    expect(views()).toEqual([]);
    window.vpcsAnalyticsConsent = 'granted';
    window.dispatchEvent(new Event('vpcs:analytics-consent'));
    window.dispatchEvent(new Event('vpcs:analytics-consent'));
    expect(views()).toHaveLength(1);
    window.vpcsAnalyticsConsent = 'denied';
    window.dispatchEvent(new Event('vpcs:analytics-consent'));
    expect(views()).toHaveLength(1);
    expect(fields(layer.length - 1).page_referrer).toBe('');
  });

  it('does not enable the loader or send events on previews, local QA or disabled builds', () => {
    for (const origin of ['https://127.0.0.1:3443', 'https://preview.vercel.app', site + '.invalid', 'http://veteranpcs.com']) {
      browser(origin + '/');
      navigation.primeGoogleNavigation();
      navigation.bindGoogleNavigation('/');
    }
    vi.stubEnv('NEXT_PUBLIC_VPCS_ANALYTICS_ENABLED', '0');
    browser(site + '/');
    navigation.primeGoogleNavigation();
    navigation.bindGoogleNavigation('/');
    expect(layer).toEqual([]);
  });

  it('isolates blocked analytics from navigation and permits a clean retry', () => {
    const blocked = vi.spyOn(layer, 'push').mockImplementation(() => { throw new Error('blocked'); });
    try {
      expect(navigation.primeGoogleNavigation).not.toThrow();
      expect(() => navigation.bindGoogleNavigation('/alabama')?.()).not.toThrow();
    } finally { blocked.mockRestore(); }
    navigation.bindGoogleNavigation('/alabama');
    expect(views()).toHaveLength(1);
  });
});
