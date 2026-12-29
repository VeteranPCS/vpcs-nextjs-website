// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setBuyerVeto } from '../buyer-permission';
import { formTrackingPayload } from '../client';
import { measureForm } from '../form-measurement';
import { bindView, committedView, measurementEnabled } from '../measurement';
import {
  beginBuyerVisit, captureAttributionFromLocation, clearBuyerVisit, currentBuyerVisitor,
  getAttributionSnapshots, getClientAnalyticsContext, getOrCreateVisitorId,
  incrementAnalyticsCounter, VISIT_KEY,
} from '../visitor';

const sdk = vi.hoisted(() => ({
  init: vi.fn(), register: vi.fn(), reset: vi.fn(), set_config: vi.fn(), capture: vi.fn(),
  has_opted_out_capturing: vi.fn(() => false),
}));
vi.mock('posthog-js', () => ({ default: sdk }));

const start = Date.now();
const day = (n: number) => vi.setSystemTime(start + n * 86_400_000);
const visitorKey = 'vpcs_visitor_id';
const legacy = 'vpcs_d8a351ef-9f74-43bc-826a-6111857758b5';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  day(0);
  vi.stubEnv('NEXT_PUBLIC_VPCS_ANALYTICS_ENABLED', '1');
  vi.stubEnv('NEXT_PUBLIC_BUYER_MEASUREMENT_ENABLED', '1');
  vi.stubEnv('NEXT_PUBLIC_BUYER_IDENTITY_ROLLOUT', 'sitewide');
  vi.stubEnv('NEXT_PUBLIC_POSTHOG_ENABLE_LOCAL_CAPTURE', '1');
  vi.stubEnv('NEXT_PUBLIC_BUYER_MARKETS', 'all');
  history.replaceState(null, '', '/contact-agent');
  window.vpcsAnalyticsConsent = 'granted';
  setBuyerVeto(false);
  sdk.has_opted_out_capturing.mockReturnValue(false);
});
afterEach(() => {
  vi.restoreAllMocks();
  clearBuyerVisit();
  localStorage.clear();
  delete window.vpcsAnalyticsConsent;
  committedView();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe('rolling visitor identity', () => {
  it('retains one view across observers and repeated grant notifications', () => {
    beginBuyerVisit();
    const activations: string[] = [];
    const record = () => bindView(view => { activations.push(view.id); });
    const id = committedView()?.id;
    expect(id).toBeTruthy();
    const first = record(), second = record();
    try {
      window.dispatchEvent(new Event('vpcs:analytics-consent'));
      expect(activations).toEqual([id, id]);
      window.vpcsAnalyticsConsent = 'denied';
      window.dispatchEvent(new Event('vpcs:analytics-consent'));
      clearBuyerVisit();
      window.vpcsAnalyticsConsent = 'granted';
      beginBuyerVisit();
      window.dispatchEvent(new Event('vpcs:analytics-consent'));
      const next = committedView()?.id;
      expect(next).not.toBe(id);
      expect(activations).toEqual([id, id, next, next]);
    } finally { first(); second(); }
  });
  it('never migrates the control cohort through a geographic release', () => {
    history.replaceState(null, '', '/georgia');
    vi.stubEnv('NEXT_PUBLIC_BUYER_MARKETS', 'alabama');
    vi.stubEnv('NEXT_PUBLIC_BUYER_IDENTITY_ROLLOUT', undefined);
    delete window.vpcsAnalyticsConsent;
    localStorage.setItem(visitorKey, legacy);
    expect(measurementEnabled()).toBe(true);
    expect(getOrCreateVisitorId()).toBe(legacy);
    window.vpcsAnalyticsConsent = 'granted';
    expect(beginBuyerVisit()).toBeUndefined();
    expect(localStorage.getItem(VISIT_KEY)).toBeNull();
    expect(getOrCreateVisitorId()).toBe(legacy);
  });

  it('leaves legacy visitors intact until measurement and consent are both enabled', () => {
    vi.stubEnv('NEXT_PUBLIC_BUYER_MEASUREMENT_ENABLED', '');
    localStorage.setItem(visitorKey, legacy);
    expect(getOrCreateVisitorId()).toBe(legacy);
    expect(beginBuyerVisit()).toBeUndefined();
    vi.stubEnv('NEXT_PUBLIC_BUYER_MEASUREMENT_ENABLED', '1');
    delete window.vpcsAnalyticsConsent;
    expect(beginBuyerVisit()).toBeUndefined();
    expect(formTrackingPayload('contact_agent')).toEqual({});
    expect(localStorage.getItem(VISIT_KEY)).toBeNull();
    window.vpcsAnalyticsConsent = 'denied';
    expect(beginBuyerVisit()).toBeUndefined();
    window.vpcsAnalyticsConsent = 'granted';
    const next = beginBuyerVisit();
    expect(next).toBeTruthy();
    expect(next).not.toBe(legacy);
    // Rolling back the feature cannot grant the new ID a longer lifetime.
    vi.stubEnv('NEXT_PUBLIC_BUYER_MEASUREMENT_ENABLED', '');
    expect(getOrCreateVisitorId()).not.toBe(next);
    expect(localStorage.getItem(VISIT_KEY)).toBeNull();
  });

  it.each(['cookie', 'malformed cookie', 'id', 'invalid id', 'legacy', 'future', 'invalid clock', 'mismatch'])(
    'rejects a missing or invalid %s and never reuses its attribution', flaw => {
      const id = beginBuyerVisit()!;
      captureAttributionFromLocation();
      incrementAnalyticsCounter('pageview_count_before_conversion');
      expect(getAttributionSnapshots().first_touch_attribution).toBeDefined();
      if (flaw === 'cookie') document.cookie = visitorKey + '=; Path=/; Max-Age=0';
      if (flaw === 'malformed cookie') document.cookie = visitorKey + '=%; Path=/';
      if (flaw === 'id') localStorage.removeItem(visitorKey);
      if (flaw === 'invalid id') {
        document.cookie = visitorKey + '=vpcs_malformed; Path=/';
        localStorage.setItem(visitorKey, 'vpcs_malformed');
        localStorage.setItem(VISIT_KEY, JSON.stringify({ id: 'vpcs_malformed', at: start }));
      }
      if (flaw === 'legacy') localStorage.removeItem(VISIT_KEY);
      if (flaw === 'future') localStorage.setItem(VISIT_KEY, JSON.stringify({ id, at: start + 1 }));
      if (flaw === 'invalid clock') localStorage.setItem(VISIT_KEY, '{bad-json');
      if (flaw === 'mismatch') localStorage.setItem(VISIT_KEY, JSON.stringify({ id: legacy, at: start }));
      expect(currentBuyerVisitor()).toBeUndefined();
      expect(formTrackingPayload()).toEqual({});
      expect(getAttributionSnapshots()).toEqual({});
      expect(beginBuyerVisit()).not.toBe(id);
      expect(getClientAnalyticsContext()).toMatchObject({ pageview_count_before_conversion: 0 });
      expect(getAttributionSnapshots().first_touch_attribution).toBeUndefined();
      expect(getAttributionSnapshots().last_touch_attribution).toBeUndefined();
    });

  it('extends on visits, expires at 90 days of inactivity, and retires an open form attempt', () => {
    const first = beginBuyerVisit();
    expect(first).toBeTruthy();
    const view = committedView()!;
    const attempt = measureForm(view, 'contact_agent')!.attempt(false, 'AL')!;
    expect(attempt.bridge()).toHaveProperty('attempt_id');
    day(60);
    expect(beginBuyerVisit()).toBe(first);
    day(95);
    expect(beginBuyerVisit()).toBe(first);
    day(184);
    expect(formTrackingPayload()).toMatchObject({ vpcs_visitor_id: first });
    // Reading analytics and background SDK traffic never refresh the timestamp.
    expect(currentBuyerVisitor()).toBe(first);
    day(185);
    expect(currentBuyerVisitor()).toBeUndefined();
    expect(formTrackingPayload()).toEqual({});
    expect(getClientAnalyticsContext).toThrow('No current analytics visit');
    expect(beginBuyerVisit()).not.toBe(first);
    expect(committedView()?.id).not.toBe(view.id);
    expect(attempt.bridge()).toEqual({});
    expect(attempt.properties()).toEqual({});
    sdk.capture.mockClear();
    attempt.status('accepted_response');
    expect(sdk.capture).not.toHaveBeenCalled();
  });

  it('excludes blocked storage and SDK opt-outs from the form bridge', () => {
    sdk.has_opted_out_capturing.mockReturnValue(true);
    beginBuyerVisit();
    expect(formTrackingPayload()).toEqual({});
    sdk.has_opted_out_capturing.mockReturnValue(false);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota exceeded'); });
    expect(beginBuyerVisit()).toBeUndefined();
    expect(measurementEnabled()).toBe(false);
    expect(formTrackingPayload()).toEqual({});
  });

  it('starts on grant and rotates the SDK and view on inactivity, withdrawal, and cross-tab revocation', async () => {
    delete window.vpcsAnalyticsConsent;
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    await import('../../../instrumentation-client');
    expect(sdk.init).not.toHaveBeenCalled();
    expect(localStorage.getItem(visitorKey)).toBeNull();
    const mount = vi.fn();
    const cleanup = bindView(mount);
    const consent = (value: 'granted' | 'denied') => {
      window.vpcsAnalyticsConsent = value;
      window.dispatchEvent(new Event('vpcs:analytics-consent'));
    };
    consent('granted');
    const config = sdk.init.mock.calls[0]![1];
    const first = currentBuyerVisitor()!;
    expect(first).toBeTruthy();
    expect(config).toMatchObject({ bootstrap: { distinctID: first }, cookie_expiration: 90, request_batching: false });
    config.loaded(sdk);
    expect(mount).toHaveBeenCalledTimes(1);
    const send = (id: string) => config.before_send({
      event: '$pageview', properties: { distinct_id: id, vpcs_visitor_id: id, $current_url: 'https://www.veteranpcs.com/contact-agent' },
    });
    expect(send(first)).toBeTruthy();
    day(90);
    expect(send(first)).toBeNull();
    window.dispatchEvent(new Event('pointerdown'));
    const next = currentBuyerVisitor()!;
    expect(next).toBeTruthy();
    expect(next).not.toBe(first);
    expect(config.get_device_id('other')).toBe(next);
    expect(sdk.reset).toHaveBeenCalledWith(true);
    expect(send(first)).toBeNull();
    expect(send(next)).toBeTruthy();
    expect(mount).toHaveBeenCalledTimes(2);
    consent('denied');
    expect(localStorage.getItem(visitorKey)).toBeNull();
    expect(send(next)).toBeNull();
    expect(formTrackingPayload()).toEqual({});
    consent('granted');
    expect(currentBuyerVisitor()).not.toBe(next);
    expect(mount).toHaveBeenCalledTimes(3);
    window.dispatchEvent(new StorageEvent('storage', { key: 'vpcs_buyer_withdrawn', newValue: 'yes' }));
    window.dispatchEvent(new Event('keydown'));
    expect(currentBuyerVisitor()).toBeUndefined();
    expect(measurementEnabled()).toBe(false);
    expect(mount).toHaveBeenCalledTimes(3);
    cleanup();
  });
});
