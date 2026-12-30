import posthog from 'posthog-js';
import { primeGoogleNavigation } from '@/lib/analytics/google-navigation';
import { isInternalReferrer, maskedQueryKeys, readCampaign } from '@/lib/analytics/campaign';
import { bindPostHogAttribution } from '@/lib/analytics/posthog-attribution';
import { safeSessionEntryPath } from '@/lib/analytics/journey-attribution';
import { allowsClientAnalytics, buyerMeasurementEnabled, setBuyerVeto } from '@/lib/analytics/buyer-permission';
import {
  beginBuyerVisit, captureAttributionFromLocation, clearBuyerVisit, currentBuyerVisitor, RETURN_DAYS, VISIT_KEY,
} from '@/lib/analytics/visitor';
import { committedView, postHogPermission, syncGoogleOptOut } from '@/lib/analytics/measurement';
import { customerJourney } from '@/lib/analytics/journey-client';
import { initializeClientAnalytics } from '@/lib/analytics/client';
import { createReplayPilot, replayPrivacy } from '@/lib/analytics/replay-pilot';
import {
  sanitizePostHogBeforeSendEvent,
  shouldInitializePostHog,
} from '@/lib/analytics/posthog-before-send';

// Runs before hydration, including the afterInteractive Google tag scripts.
primeGoogleNavigation();

const hostname = typeof window !== 'undefined' ? window.location.hostname : undefined;

const rolling = buyerMeasurementEnabled();
const landingCampaign = process.env.NEXT_PUBLIC_VPCS_ANALYTICS_ENABLED === '1' && shouldInitializePostHog(hostname)
  && typeof document !== 'undefined' && allowsClientAnalytics() && !isInternalReferrer(document.referrer)
  && safeSessionEntryPath(window.location.pathname)
  && (!rolling || postHogPermission() !== 'denied') ? readCampaign(window.location.search) : {};
const REVOKED_KEY = 'vpcs_buyer_withdrawn';
let initialized = false;
let activeId: string | undefined;
let lastInteraction = 0;

// Keep the SDK, view observers and server bridge on the same identity.
// Reset never identifies or aliases a new visitor with a previous one.
function rotate(id?: string) {
  if (activeId === id) return;
  activeId = id;
  if (id) captureAttributionFromLocation();
  if (initialized && postHogPermission() === 'allowed') {
    try {
      // Clear the previous SDK session and prevent its cookies from being
      // repopulated under the old persistence name on a long-lived tab.
      posthog.set_config({ disable_persistence: true, advanced_disable_flags: !id });
      posthog.reset(true);
      if (id) {
        posthog.register({ vpcs_visitor_id: id });
        customerJourney.initialize(posthog);
      }
    } catch { /* Stale SDK events fail the ID check in before_send. */ }
  }
}

function visit() {
  if (document.visibilityState === 'hidden' || !allowsClientAnalytics() || postHogPermission() === 'denied') return;
  const previous = activeId;
  initializeIfAllowed();
  if (previous !== activeId) window.dispatchEvent(new Event('vpcs:visitor-reset'));
}

function interaction() {
  // Avoid sending cross-tab updates on every keystroke.
  const now = Date.now();
  if (now >= lastInteraction && now - lastInteraction < 60_000 && activeId && currentBuyerVisitor() === activeId) return;
  lastInteraction = now;
  visit();
}

function withdraw() {
  setBuyerVeto(true);
  syncGoogleOptOut();
  rotate();
  clearBuyerVisit();
  // A transient change propagates the veto without persisting a new ID.
  try {
    window.localStorage.setItem(REVOKED_KEY, '1');
    window.localStorage.removeItem(REVOKED_KEY);
  } catch { /* Storage denied. */ }
}

function initializeIfAllowed() {
  if (!allowsClientAnalytics() || (rolling && (document.visibilityState === 'hidden' || postHogPermission() === 'denied'))) return;
  if (initialized) {
    if (rolling) rotate(beginBuyerVisit());
    return;
  }
  try {
    if (rolling && !beginBuyerVisit()) return;
    const visitorId = initializeClientAnalytics();
    activeId = visitorId;
    const replayPilot = createReplayPilot();

    posthog.init(process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN!, {
      api_host: '/ingest',
      ui_host: 'https://us.posthog.com',
      defaults: '2026-01-30',
      bootstrap: {
        distinctID: visitorId,
      },
      ...(rolling && {
        cookie_expiration: RETURN_DAYS,
        persistence_name: 'buyer_' + visitorId,
        cross_subdomain_cookie: false,
        request_batching: false,
        get_device_id: (fallback: string) => activeId ?? fallback,
      }),
      autocapture: false,
      // 'history_change' sends a $pageview on App Router navigations as well as
      // on the initial load. `true` records full page loads only.
      capture_pageview: 'history_change',
      mask_personal_data_properties: true,
      custom_personal_data_properties: maskedQueryKeys(window.location.search || ''),
      save_campaign_params: false,
      save_referrer: false,
      capture_pageleave: true,
      // Wait for legacy attribution cookies to be cleaned before fetching
      // the exception extension through the same-origin analytics proxy.
      capture_exceptions: false,
      disable_session_recording: true,
      capture_heatmaps: false,
      enable_recording_console_log: false,
      session_recording: replayPrivacy,
      mask_all_text: true,
      mask_all_element_attributes: true,
      before_send: (event) => {
        // The SDK copies search keywords into sessionStorage independently
        // of save_referrer. Discard them on capture as well as in the payload.
        posthog.unregister_for_session?.('ph_keyword');
        if (!allowsClientAnalytics() || !activeId) return null;
        if (rolling && (currentBuyerVisitor() !== activeId ||
            event?.properties?.distinct_id !== activeId ||
            (event.properties.vpcs_visitor_id && event.properties.vpcs_visitor_id !== activeId))) return null;
        if (event?.properties) customerJourney.observe(event.properties);
        const clean = sanitizePostHogBeforeSendEvent(event, activeId);
        if (clean && event?.event === '$pageview') {
          try {
            const view = committedView();
            if (view && view.path === clean.properties.$pathname) {
              return { ...clean, properties: { ...clean.properties, view_id: view.id, measurement_version: 2 } };
            }
          } catch { /* Preserve the SDK event even if measurement is unavailable. */ }
        }
        if (event?.event !== '$snapshot' && event?.event !== '$$heatmap') return clean;
        const payload = replayPilot.capturePayload(event);
        return clean && payload ? { ...clean, properties: { ...clean.properties, ...payload } } : null;
      },
      loaded: (client) => {
        // An existing SDK opt-out may only become visible once the SDK has
        // received the project token. Never overwrite that opt-out.
        if (rolling && client.has_opted_out_capturing()) {
          activeId = undefined;
          syncGoogleOptOut();
          window.dispatchEvent(new Event('vpcs:visitor-reset'));
          clearBuyerVisit();
          client.set_config({ disable_persistence: true, advanced_disable_flags: true });
          return;
        }
        try {
          bindPostHogAttribution(client, landingCampaign);
          client.set_config({ capture_exceptions: true });
        } catch { /* Optional SDK storage must not prevent journey or identity setup. */ }
        customerJourney.initialize(client);
        client.register({ vpcs_visitor_id: visitorId });
        if (!rolling) replayPilot.attach(client);
      },
      debug: process.env.NODE_ENV === 'development',
    });
    initialized = true;
  } catch {
    // Storage/SDK initialization is optional and must not prevent form rendering.
  }
}

if (typeof window !== 'undefined' && process.env.NEXT_PUBLIC_VPCS_ANALYTICS_ENABLED === '1'
    && shouldInitializePostHog(hostname)) {
  if (rolling && window.vpcsAnalyticsConsent === 'denied') withdraw();
  else initializeIfAllowed();
  syncGoogleOptOut();
  window.addEventListener?.('vpcs:analytics-consent', () => {
    if (rolling) {
      if (window.vpcsAnalyticsConsent !== 'granted') return withdraw();
      setBuyerVeto(false);
    }
    initializeIfAllowed();
    // The SDK and cross-tab veto may have changed during this grant.
    // Update GA before the current view's consent listener runs.
    syncGoogleOptOut();
  }, true);
  if (rolling) {
    // Timer flushes, retries and other SDK traffic never extend a visit.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') visit();
    });
    window.addEventListener('pageshow', e => { if (e.persisted) visit(); });
    window.addEventListener('pointerdown', interaction, { passive: true, capture: true });
    window.addEventListener('keydown', interaction, true);
    window.addEventListener('storage', e => {
      if (e.key === REVOKED_KEY && e.newValue) {
        setBuyerVeto(true);
        syncGoogleOptOut();
      } else if (e.key !== VISIT_KEY && e.key !== null) return;
      const id = currentBuyerVisitor();
      if (id === activeId) return;
      rotate(id);
      window.dispatchEvent(new Event('vpcs:visitor-reset'));
    });
  }
}
