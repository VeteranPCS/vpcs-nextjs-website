import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  captureAttributionFromLocation,
  getAttributionSnapshots,
  getClientAnalyticsContext,
  getOrCreateVisitorId,
  clearBuyerVisit,
} from '@/lib/analytics/visitor';

function storageMock() {
  let store: Record<string, string> = {};
  return {
    getItem: vi.fn((key: string) => store[key] ?? null),
    setItem: vi.fn((key: string, value: string) => {
      store[key] = value;
    }),
    removeItem: vi.fn((key: string) => {
      delete store[key];
    }),
    clear: vi.fn(() => {
      store = {};
    }),
  };
}

describe('visitor analytics context', () => {
  beforeEach(() => {
    const localStorage = storageMock();
    vi.stubGlobal('window', {
      localStorage,
      location: {
        protocol: 'https:',
        search: '?utm_source=google&utm_campaign=pcs-guide&email=alex@example.com',
        pathname: '/va-loan-help',
        hostname: 'www.veteranpcs.com',
      },
    });
    vi.stubGlobal('document', {
      cookie: '',
      referrer: 'https://www.google.com/search?q=pcs',
    });
  });

  it('does not credit an unknown landing to the homepage or acquire its campaign', () => {
    window.location.pathname = '/private/unregistered';
    captureAttributionFromLocation();
    const unknown = getClientAnalyticsContext();
    expect(unknown).not.toHaveProperty('source_page_path');
    expect(unknown).not.toHaveProperty('first_touch_attribution');
    window.location.pathname = '/alabama';
    captureAttributionFromLocation();
    const next = getClientAnalyticsContext();
    expect(next.source_page_path).toBe('/alabama');
    expect(next.first_touch_attribution).not.toHaveProperty('utm_source');
  });

  it('persists a first-party visitor id in storage and cookie', () => {
    const visitorId = getOrCreateVisitorId();

    expect(visitorId).toMatch(/^vpcs_/);
    expect(window.localStorage.getItem('vpcs_visitor_id')).toBe(visitorId);
    expect(document.cookie).toContain(`vpcs_visitor_id=${encodeURIComponent(visitorId)}`);
    expect(getOrCreateVisitorId()).toBe(visitorId);
  });

  it('retains the original campaign across same-document navigation and internal referrals', () => {
    captureAttributionFromLocation();
    const original = getAttributionSnapshots();
    window.location.search = '?utm_source=newsletter&utm_medium=email';
    captureAttributionFromLocation();
    window.location.pathname = '/contact-agent';
    captureAttributionFromLocation();
    expect(getAttributionSnapshots()).toEqual(original);
    vi.stubGlobal('document', { cookie: '', referrer: 'https://veteranpcs.com/blog' });
    captureAttributionFromLocation();
    expect(getAttributionSnapshots()).toEqual(original);
    vi.stubGlobal('document', { cookie: '', referrer: '' });
    window.location.search = '';
    captureAttributionFromLocation();
    expect(getAttributionSnapshots()).toEqual(original);

    // Another external arrival may replace the last acquisition only.
    vi.stubGlobal('document', { cookie: '', referrer: '' });
    window.location.search = '?utm_source=newsletter&utm_medium=email';
    captureAttributionFromLocation();
    const next = getAttributionSnapshots();
    expect(next.first_touch_attribution).toEqual(original.first_touch_attribution);
    expect(next.last_touch_attribution).toMatchObject({
      utm_source: 'newsletter', utm_medium: 'email', landing_page_path: '/contact-agent',
    });
    expect(next.last_touch_attribution).not.toHaveProperty('utm_campaign');
  });

  it('keeps six approved dimensions on the original landing and suppresses internal campaigns', () => {
    window.location.search = '?utm_source=Google&utm_medium=CPC&utm_campaign=pcs-guide'
      + '&utm_content=hero&utm_term=va-loan&utm_id=pcs-2026&fn=private&gclid=private';
    captureAttributionFromLocation();
    const first = getAttributionSnapshots().first_touch_attribution;
    expect(first).toMatchObject({
      utm_source: 'google', utm_medium: 'cpc', utm_campaign: 'pcs-guide',
      utm_content: 'hero', utm_term: 'va-loan', utm_id: 'pcs-2026',
    });
    expect(JSON.stringify(first)).not.toContain('private');
    clearBuyerVisit();
    vi.stubGlobal('document', { cookie: '', referrer: 'https://www.veteranpcs.com/blog?fn=private' });
    captureAttributionFromLocation();
    expect(getAttributionSnapshots().first_touch_attribution).toEqual({
      captured_at: expect.any(String), landing_page_path: window.location.pathname,
    });
  });

  it('does not recapture a denied landing or apply it to a new identity on the same document', () => {
    window.vpcsAnalyticsConsent = 'denied';
    captureAttributionFromLocation();
    expect(window.localStorage.getItem('vpcs_first_touch')).toBeNull();
    window.vpcsAnalyticsConsent = 'granted';
    captureAttributionFromLocation();
    expect(getAttributionSnapshots().last_touch_attribution).toEqual({
      captured_at: expect.any(String), landing_page_path: window.location.pathname,
    });
    clearBuyerVisit();
    window.location.search = '?utm_source=bing';
    captureAttributionFromLocation();
    expect(getAttributionSnapshots().first_touch_attribution).not.toHaveProperty('utm_source');
  });

  it('drops malformed stored campaigns and prevents other storage keys from overriding sanitized context', () => {
    window.localStorage.setItem('vpcs_last_touch', '{"utm_source":"private');
    window.localStorage.setItem('vpcs_analytics_counters', JSON.stringify({
      first_touch_attribution: { utm_term: 'private' },
      last_touch_attribution: { gclid: 'private' },
      source_page_path: '/?fn=private',
      pageview_count_before_conversion: 11,
    }));
    const context = getClientAnalyticsContext();
    expect(context.pageview_count_before_conversion).toBe(11);
    expect(JSON.stringify(context)).not.toContain('private');
    expect(window.localStorage.getItem('vpcs_last_touch')).toBeNull();
  });

  it('cleans old snapshots before sending context to a form or chat and removes rejected fields from storage', () => {
    const stored = {
      utm_source: 'google', utm_term: 'private-name', utm_content: '001-private',
      gclid: 'private-id', msclkid: 'private-id', address: 'private-address',
      referrer_domain: 'example.org?fn=private', captured_at: 'private-text',
      landing_page_path: '/alabama?fn=private#private',
    };
    window.localStorage.setItem('vpcs_first_touch', JSON.stringify(stored));
    window.localStorage.setItem('vpcs_last_touch', JSON.stringify({ fbclid: 'private-id' }));
    const context = getClientAnalyticsContext();
    expect(context.first_touch_attribution).toEqual({ utm_source: 'google', landing_page_path: '/alabama' });
    expect(context.last_touch_attribution).toBeUndefined();
    expect(window.localStorage.getItem('vpcs_first_touch')).not.toContain('private');
    expect(window.localStorage.getItem('vpcs_last_touch')).toBeNull();
  });

  it('drops click identifiers, unknown labels and repeated fields at capture', () => {
    window.location.search = '?utm_source=google&utm_medium=cpc&utm_campaign=pcs-guide&utm_campaign=private'
      + '&utm_term=private-name&gclid=private-click&fbclid=private-click';
    captureAttributionFromLocation();
    const snapshot = getAttributionSnapshots().first_touch_attribution;
    expect(snapshot).toMatchObject({ utm_source: 'google', utm_medium: 'cpc' });
    expect(snapshot).not.toHaveProperty('utm_campaign');
    expect(JSON.stringify(snapshot)).not.toMatch(/private|clid|utm_term/);
  });

  it('captures allowlisted attribution without search terms or contact data', () => {
    captureAttributionFromLocation();

    expect(getClientAnalyticsContext()).toMatchObject({
      source_page_path: '/va-loan-help',
      first_touch_attribution: {
        utm_source: 'google',
        utm_campaign: 'pcs-guide',
        referrer_domain: 'google.com',
        landing_page_path: '/va-loan-help',
      },
      last_touch_attribution: {
        utm_source: 'google',
        utm_campaign: 'pcs-guide',
        referrer_domain: 'google.com',
        landing_page_path: '/va-loan-help',
      },
    });
  });
});
