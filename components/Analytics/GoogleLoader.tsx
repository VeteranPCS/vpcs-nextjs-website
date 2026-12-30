'use client';

import { useSyncExternalStore } from 'react';
import { GoogleTagManager } from '@next/third-parties/google';
import { allowsGoogleMeasurement, syncGoogleOptOut } from '@/lib/analytics/measurement';

function canLoad() {
  return process.env.NEXT_PUBLIC_VPCS_ANALYTICS_ENABLED === '1'
    && (window.location.origin === 'https://www.veteranpcs.com' || window.location.origin === 'https://veteranpcs.com')
    && allowsGoogleMeasurement();
}

function subscribe(refresh: () => void) {
  const check = () => {
    syncGoogleOptOut();
    refresh();
  };
  const triggers = ['vpcs:analytics-consent', 'vpcs:visitor-reset', 'storage', 'pageshow', 'visibilitychange'];
  // Capture before route listeners run. Removing a React component alone
  // cannot disable a Google tag that has already loaded into this document.
  for (const type of triggers) window.addEventListener(type, check, true);
  check();
  return () => {
    for (const type of triggers) window.removeEventListener(type, check, true);
  };
}

// Never render or preload GTM on the server. Wait for the browser's current
// decision, including any SDK veto discovered during client instrumentation.
export function GoogleLoader({ gtmId }: { gtmId: string }) {
  const allowed = useSyncExternalStore(subscribe, canLoad, () => false);
  return allowed && gtmId ? <GoogleTagManager gtmId={gtmId} /> : null;
}
