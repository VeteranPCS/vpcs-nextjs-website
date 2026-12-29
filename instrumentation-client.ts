import posthog from 'posthog-js';
import { committedView } from '@/lib/analytics/measurement';
import { customerJourney } from '@/lib/analytics/journey-client';
import { initializeClientAnalytics } from '@/lib/analytics/client';
import { createReplayPilot, replayPrivacy } from '@/lib/analytics/replay-pilot';
import {
  sanitizePostHogBeforeSendEvent,
  shouldInitializePostHog,
} from '@/lib/analytics/posthog-before-send';

const hostname = typeof window !== 'undefined' ? window.location.hostname : undefined;

let initialized = false;
function initializeIfAllowed() {
  if (initialized || window.vpcsAnalyticsConsent === 'denied') return;
  try {
    const visitorId = initializeClientAnalytics();
    const replayPilot = createReplayPilot();

    posthog.init(process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN!, {
      api_host: '/ingest',
      ui_host: 'https://us.posthog.com',
      defaults: '2026-01-30',
      bootstrap: {
        distinctID: visitorId,
      },
      autocapture: false,
      // 'history_change' sends a $pageview on App Router navigations as well as
      // on the initial load. `true` records full page loads only.
      capture_pageview: 'history_change',
      capture_pageleave: true,
      capture_exceptions: true,
      disable_session_recording: true,
      capture_heatmaps: false,
      enable_recording_console_log: false,
      session_recording: replayPrivacy,
      mask_all_text: true,
      mask_all_element_attributes: true,
      before_send: (event) => {
        if (window.vpcsAnalyticsConsent === 'denied') return null;
        if (event?.properties) customerJourney.observe(event.properties);
        const clean = sanitizePostHogBeforeSendEvent(event, visitorId);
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
        customerJourney.initialize(client);
        client.register({ vpcs_visitor_id: visitorId });
        replayPilot.attach(client);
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
  initializeIfAllowed();
  window.addEventListener?.('vpcs:analytics-consent', initializeIfAllowed);
}
