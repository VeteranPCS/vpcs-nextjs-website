import posthog from 'posthog-js';
import { allowsClientAnalytics, buyerMeasurementEnabled, grantedForBuyers } from './buyer-permission';
import { currentBuyerVisitor } from './visitor';
import { safeSessionEntryPath } from './journey-attribution';
import { shouldInitializePostHog } from './posthog-before-send';
import type { AnalyticsProperties } from './sanitizer';

// This layer is additive. Legacy analytics, CRM dispatch and the opt-in
// session attribution experiment do not depend on its availability.
// A recorded opt-out is a hard veto. A missing or unavailable provider is
// different: only an explicit, current site grant can authorize the fallback.
export function postHogPermission(): 'allowed' | 'denied' | 'unavailable' {
  try {
    const denied = posthog.has_opted_out_capturing();
    return denied === false ? 'allowed' : denied === true ? 'denied' : 'unavailable';
  } catch { return 'unavailable'; }
}

// The existing Google stream keeps its site policy. Once the buyer rollout
// is active, a stored SDK veto takes precedence over a site grant. The backup
// still works with a current grant when the primary SDK is unreachable.
function googlePermission() {
  return allowsClientAnalytics() && (!buyerMeasurementEnabled() || postHogPermission() !== 'denied');
}

// This is the production GA4 stream, not the container ID. The opt-out
// affects the already loaded GA4 runtime. Other vendors have independent
// controls. Never remove an opt-out set by another owner.
// https://developers.google.com/tag-platform/security/guides/privacy
const disableGA = 'ga-disable-G-G98TNDRRM0';
type GoogleWindow = Window & { [disableGA]?: boolean };
let disabledBySite = false;

export function syncGoogleOptOut() {
  try {
    const target: GoogleWindow = window;
    if (!googlePermission()) {
      if (target[disableGA] !== true) {
        target[disableGA] = true;
        disabledBySite = true;
      }
    } else if (disabledBySite) {
      delete target[disableGA];
      disabledBySite = false;
    }
  } catch { /* A locked browser setting must not interrupt navigation. */ }
}

export function allowsGoogleMeasurement() {
  try {
    return typeof window !== 'undefined' && googlePermission()
      && (window as GoogleWindow)[disableGA] !== true;
  } catch { return false; }
}

export function measurementEnabled(): boolean {
  try {
    return process.env.NEXT_PUBLIC_VPCS_ANALYTICS_ENABLED === '1'
      && typeof window !== 'undefined'
      && shouldInitializePostHog(location.hostname)
      && typeof crypto.randomUUID === 'function'
      && allowsClientAnalytics()
      && (!buyerMeasurementEnabled() || Boolean(currentBuyerVisitor()))
      && (postHogPermission() === 'allowed' || (grantedForBuyers() && postHogPermission() === 'unavailable'))
      && Boolean(window.localStorage && window.sessionStorage);
  } catch { return false; }
}

export type View = {
  path: string;
  id: string;
  seen: Set<string>;
  instances: Map<string, string>;
  context: AnalyticsProperties;
  visitor?: string;
};

let current: View | undefined;

export function committedView(): View | undefined {
  if (!measurementEnabled()) { current = undefined; return; }
  const path = safeSessionEntryPath(location.pathname);
  if (!path) { current = undefined; return; }
  const visitor = currentBuyerVisitor();
  if (current?.path !== path || current.visitor !== visitor) {
    current = { path, visitor, id: crypto.randomUUID(), seen: new Set(), instances: new Map(), context: {} };
  }
  return current;
}

// Prevent an old form attempt or reader timer from crossing a rotation.
export function canMeasureView(view: View) {
  return measurementEnabled() && view.visitor === currentBuyerVisitor();
}

export function instance(view: View, key: string) {
  let id = view.instances.get(key);
  if (!id) {
    id = crypto.randomUUID();
    view.instances.set(key, id);
  }
  return id;
}

export function fields(view: View, props: AnalyticsProperties = {}) {
  return {
    ...view.context, ...props, measurement_version: 2, view_id: view.id,
    source_page_path: view.path, event_id: crypto.randomUUID(),
  };
}

// Restore a fresh activation on browser cache returns. No additional SDK
// pageviews, and no query parameter or hash induced activations.
export function bindView(start: (view: View) => void | (() => void)) {
  let teardown: void | (() => void);
  let mounted: View | undefined;
  function mount() {
    try {
      const view = committedView();
      if (view === mounted) return;
      unmount();
      if (view) {
        mounted = view;
        teardown = start(view);
      }
    } catch { /* A measurement failure must not prevent page or form use. */ }
  }
  function unmount() {
    try { teardown?.(); } finally { teardown = undefined; mounted = undefined; }
  }
  const hide = () => { unmount(); current = undefined; };
  const show = (event: PageTransitionEvent) => { if (event.persisted) mount(); };
  // Consent owners can re-announce the same state. Only committedView can
  // rotate the shared identity for a new visitor, route or withdrawal.
  const refresh = mount;
  mount();
  window.addEventListener('vpcs:analytics-consent', refresh);
  window.addEventListener('vpcs:visitor-reset', refresh);
  window.addEventListener('pagehide', hide);
  window.addEventListener('pageshow', show);
  return () => {
    window.removeEventListener('vpcs:analytics-consent', refresh);
    window.removeEventListener('vpcs:visitor-reset', refresh);
    window.removeEventListener('pagehide', hide);
    window.removeEventListener('pageshow', show);
    unmount();
  };
}

// Use the clicked element to join render → visibility → click. No labels,
// raw anchor attributes, CRM identifiers or query strings in these fields.
export const observedControls = new WeakMap<Element, { view: View; props: AnalyticsProperties }>();

export function clickFields(event: {
  currentTarget: HTMLAnchorElement;
  ctrlKey: boolean; shiftKey: boolean; metaKey: boolean; button: number;
}): AnalyticsProperties {
  try {
    const tracked = observedControls.get(event.currentTarget);
    if (!tracked || !canMeasureView(tracked.view) || tracked.view !== current) return {};
    return fields(tracked.view, {
      ...tracked.props,
      new_tab: Boolean(event.metaKey || event.ctrlKey || event.shiftKey || event.button === 1
        || event.currentTarget.target === '_blank'),
    });
  } catch { return {}; }
}
