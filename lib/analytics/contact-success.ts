import { sendGTMEvent } from '@next/third-parties/google';
import { allowsClientAnalytics, buyerMeasurementEnabled } from './buyer-permission';
import { normalizeStateSlug } from '@/lib/states';
import { measurementEnabled } from './measurement';

// The receipt is only a local duplicate guard. No ID goes into the data layer.
const sent = new Set<string>();

export function trackContactResponse(role: 'agent' | 'lender', queryState: string | null, submissionId?: string, selectedState?: string) {
  try {
    if (typeof window === 'undefined' || !allowsClientAnalytics()) return;
    // Existing response events are sitewide. Only the additional buyer stream
    // uses staged markets. Keep the same state priority as CRM dispatch.
    const state = normalizeStateSlug(queryState) ?? normalizeStateSlug(selectedState);
    if (buyerMeasurementEnabled() && !measurementEnabled()) return;
    const key = submissionId && role + ':' + submissionId;
    if (key && sent.has(key)) return;
    sendGTMEvent({ event: 'conversion_contact_' + role, partner_type: role, state: state || '' });
    if (key) {
      sent.add(key);
      if (sent.size > 64) sent.delete(sent.values().next().value!);
    }
  } catch { /* Optional telemetry must not turn an accepted response into a failed submission. */ }
}
