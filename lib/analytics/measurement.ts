import posthog from 'posthog-js';
import { grantedForBuyers } from './buyer-gtm';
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
export function measurementEnabled(): boolean {
  try {
    return process.env.NEXT_PUBLIC_VPCS_ANALYTICS_ENABLED === '1'
      && typeof window !== 'undefined'
      && shouldInitializePostHog(location.hostname)
      && typeof crypto.randomUUID === 'function'
      && window.vpcsAnalyticsConsent !== 'denied'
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
};

let current: View | undefined;

export function committedView(): View | undefined {
  if (!measurementEnabled()) { current = undefined; return; }
  const path = safeSessionEntryPath(location.pathname);
  if (!path) { current = undefined; return; }
  if (current?.path !== path) {
    current = { path, id: crypto.randomUUID(), seen: new Set(), instances: new Map(), context: {} };
  }
  return current;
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
  function mount() {
    try {
      const view = committedView();
      if (view) teardown = start(view);
    } catch { /* A measurement failure must not prevent page or form use. */ }
  }
  function unmount() {
    try { teardown?.(); } finally { teardown = undefined; }
  }
  const hide = () => { unmount(); current = undefined; };
  const show = (event: PageTransitionEvent) => { if (event.persisted) mount(); };
  const refresh = () => {
    // Never replay pre-consent interaction or resume a withdrawn view.
    hide();
    mount();
  };
  mount();
  window.addEventListener('vpcs:analytics-consent', refresh);
  window.addEventListener('pagehide', hide);
  window.addEventListener('pageshow', show);
  return () => {
    window.removeEventListener('vpcs:analytics-consent', refresh);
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
    if (!tracked || !measurementEnabled() || tracked.view !== current) return {};
    return fields(tracked.view, {
      ...tracked.props,
      new_tab: Boolean(event.metaKey || event.ctrlKey || event.shiftKey || event.button === 1
        || event.currentTarget.target === '_blank'),
    });
  } catch { return {}; }
}
