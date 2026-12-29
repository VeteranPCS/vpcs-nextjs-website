import { shouldInitializePostHog } from './posthog-before-send';

// The consent owner supplies this value. The application never creates or
// persists a grant. A release of the visible buyer features alone does not
// switch on measurement or change the existing visitor lifetime.
declare global {
  interface Window {
    vpcsAnalyticsConsent?: 'granted' | 'denied';
  }
}

export function buyerMeasurementEnabled(): boolean {
  // Identity is shared between pages, including a cross-state navigation.
  // A geographic release cannot implicitly migrate visitors sitewide.
  return process.env.NEXT_PUBLIC_BUYER_IDENTITY_ROLLOUT === 'sitewide'
    && process.env.NEXT_PUBLIC_BUYER_MEASUREMENT_ENABLED === '1'
    && process.env.NEXT_PUBLIC_VPCS_ANALYTICS_ENABLED === '1'
    && Boolean(process.env.NEXT_PUBLIC_BUYER_MARKETS?.trim())
    && typeof window !== 'undefined'
    && shouldInitializePostHog(window.location.hostname);
}

// A withdrawal in another open tab must take effect here too. Only a
// fresh decision from this tab's consent owner can lift the veto.
let revoked = false;
export function setBuyerVeto(blocked: boolean) {
  revoked = blocked;
}

export function grantedForBuyers(): boolean {
  return !revoked && buyerMeasurementEnabled() && window.vpcsAnalyticsConsent === 'granted';
}

// The legacy setting is unchanged while production consent remains deferred.
export function allowsClientAnalytics(): boolean {
  return buyerMeasurementEnabled() ? grantedForBuyers()
    : typeof window === 'undefined' || window.vpcsAnalyticsConsent !== 'denied';
}
