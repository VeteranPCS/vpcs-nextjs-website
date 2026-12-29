import { sendGTMEvent } from '@next/third-parties/google';
import { buyerMarketEnabled } from '@/lib/blog/market-release';
import { normalizeStateSlug } from '@/lib/states';
import { grantedForBuyers } from './buyer-gtm';
import { measurementEnabled } from './measurement';

// The receipt is only a local duplicate guard. No ID goes into the data layer.
const sent = new Set<string>();

export function trackContactResponse(role: 'agent' | 'lender', queryState: string | null, submissionId?: string) {
  try {
    if (typeof window === 'undefined' || window.vpcsAnalyticsConsent === 'denied') return;
    const state = normalizeStateSlug(queryState);
    if (buyerMarketEnabled(state ?? 'national') && (!grantedForBuyers() || !measurementEnabled())) return;
    const key = submissionId && role + ':' + submissionId;
    if (key && sent.has(key)) return;
    sendGTMEvent({ event: 'conversion_contact_' + role, partner_type: role, state: state || '' });
    if (key) {
      sent.add(key);
      if (sent.size > 64) sent.delete(sent.values().next().value!);
    }
  } catch { /* Optional telemetry must not turn an accepted response into a failed submission. */ }
}
