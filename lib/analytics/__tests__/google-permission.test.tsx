// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GoogleLoader } from '@/components/Analytics/GoogleLoader';
import { sendGTMEvent } from '../google-event';
import { sendBuyerEvent } from '../buyer-gtm';
import { setBuyerVeto } from '../buyer-permission';
import { trackContactResponse } from '../contact-success';
import { syncGoogleOptOut } from '../measurement';

const mock = vi.hoisted(() => ({
  sdk: vi.fn<() => boolean | undefined>(), tag: vi.fn(() => null), send: vi.fn(),
}));
vi.mock('posthog-js', () => ({ default: { has_opted_out_capturing: mock.sdk } }));
vi.mock('@next/third-parties/google', () => ({ GoogleTagManager: mock.tag, sendGTMEvent: mock.send }));

const site = 'https://www.veteranpcs.com';
const disabled = 'ga-disable-G-G98TNDRRM0';
const browser = window as Window & { [disabled]?: boolean };
const layer: unknown[] = [];

function visit(url: string) {
  const env = globalThis as typeof globalThis & { jsdom: { reconfigure(config: { url: string }): void } };
  env.jsdom.reconfigure({ url });
}
function announce(value: 'granted' | 'denied') {
  window.vpcsAnalyticsConsent = value;
  act(() => { window.dispatchEvent(new Event('vpcs:analytics-consent')); });
}
function load() { return render(<GoogleLoader gtmId="test" />); }

beforeEach(() => {
  visit(site + '/alabama');
  vi.stubEnv('NEXT_PUBLIC_VPCS_ANALYTICS_ENABLED', '1');
  vi.stubEnv('NEXT_PUBLIC_BUYER_MEASUREMENT_ENABLED', '1');
  vi.stubEnv('NEXT_PUBLIC_BUYER_IDENTITY_ROLLOUT', 'sitewide');
  vi.stubEnv('NEXT_PUBLIC_BUYER_MARKETS', 'alabama');
  vi.stubGlobal('dataLayer', layer);
  mock.sdk.mockReturnValue(false);
});
afterEach(() => {
  cleanup();
  setBuyerVeto(false);
  mock.sdk.mockReturnValue(false);
  window.vpcsAnalyticsConsent = 'granted';
  syncGoogleOptOut();
  delete browser[disabled];
  delete window.vpcsAnalyticsConsent;
  visit('http://localhost/');
  layer.length = 0;
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('Google permission boundary', () => {
  it('preserves the legacy default and prevents both loader and legacy actions on denial', () => {
    vi.stubEnv('NEXT_PUBLIC_BUYER_MEASUREMENT_ENABLED', '0');
    window.vpcsAnalyticsConsent = 'denied';
    load();
    expect(mock.tag).not.toHaveBeenCalled();
    expect(sendGTMEvent({ event: 'blog_to_state_cta_click' })).toBe(false);
    expect(mock.send).not.toHaveBeenCalled();
    announce('granted');
    expect(mock.tag).toHaveBeenCalledOnce();
    delete window.vpcsAnalyticsConsent;
    expect(sendGTMEvent({ event: 'map_interaction' })).toBe(true);
    announce('denied');
    expect(browser[disabled]).toBe(true);
    expect(sendGTMEvent({ event: 'conversion_download' })).toBe(false);
    expect(mock.send).toHaveBeenCalledOnce();
    announce('granted');
    expect(browser[disabled]).toBeUndefined();
  });

  it('requires an active grant on rollout, observes cross-tab withdrawal, and preserves consent on unmount', () => {
    const tree = load();
    const send = () => sendBuyerEvent('directory_ready', { measurement_version: 2 });
    expect(mock.tag).not.toHaveBeenCalled();
    expect(browser[disabled]).toBe(true);
    announce('granted');
    expect(mock.tag).toHaveBeenCalledOnce();
    send();
    expect(layer).toHaveLength(1);
    setBuyerVeto(true);
    act(() => { window.dispatchEvent(new Event('vpcs:visitor-reset')); });
    expect(browser[disabled]).toBe(true);
    send();
    expect(layer).toHaveLength(1);
    expect(sendGTMEvent({ event: 'map_interaction' })).toBe(false);
    tree.unmount();
    expect(browser[disabled]).toBe(true);
  });

  it('honors the SDK veto even when directly invoking the backup sender', () => {
    window.vpcsAnalyticsConsent = 'granted';
    mock.sdk.mockReturnValue(true);
    load();
    expect(mock.tag).not.toHaveBeenCalled();
    expect(browser[disabled]).toBe(true);
    sendBuyerEvent('directory_ready', { measurement_version: 2 });
    expect(layer).toHaveLength(0);
    mock.sdk.mockImplementation(() => { throw new Error('unavailable'); });
    announce('granted');
    expect(mock.tag).toHaveBeenCalledOnce();
    expect(browser[disabled]).toBeUndefined();
    sendBuyerEvent('directory_ready', { measurement_version: 2 });
    expect(layer).toHaveLength(1);
    mock.sdk.mockReturnValue(true);
    act(() => { window.dispatchEvent(new Event('storage')); });
    expect(browser[disabled]).toBe(true);
  });

  it('does not lift a pre-existing GA opt-out', () => {
    browser[disabled] = true;
    load();
    announce('granted');
    expect(browser[disabled]).toBe(true);
    expect(mock.tag).not.toHaveBeenCalled();
    expect(sendGTMEvent({ event: 'map_interaction' })).toBe(false);
  });

  it('does not consume a submission id when the queue is unavailable', () => {
    vi.stubEnv('NEXT_PUBLIC_BUYER_MEASUREMENT_ENABLED', '0');
    mock.send.mockImplementationOnce(() => { throw new Error('blocked'); });
    const send = () => trackContactResponse('agent', 'AL', 'retry-guard');
    send(); send(); send();
    expect(mock.send).toHaveBeenCalledTimes(2);
    expect(mock.send).toHaveBeenLastCalledWith({
      event: 'conversion_contact_agent', partner_type: 'agent', state: 'alabama',
    });
  });

  it.each(['http://veteranpcs.com', 'https://preview.vercel.app', 'https://www.veteranpcs.com.invalid'])(
    'never loads production tags from %s', url => {
      visit(url);
      window.vpcsAnalyticsConsent = 'granted';
      load();
      expect(mock.tag).not.toHaveBeenCalled();
    });
});
