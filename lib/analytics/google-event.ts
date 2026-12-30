import { sendGTMEvent as enqueue } from '@next/third-parties/google';
import { allowsGoogleMeasurement } from './measurement';

// All legacy messages use the same live decision as page views and links.
// Recheck at send time, including after an async form or calculator response.
export function sendGTMEvent(message: { event: string; [key: string]: unknown }): boolean {
  try {
    if (typeof window === 'undefined' || process.env.NEXT_PUBLIC_VPCS_ANALYTICS_ENABLED === '0'
        || !allowsGoogleMeasurement()) return false;
    enqueue(message);
    return true;
  } catch {
    // A blocked analytics provider must never interrupt a submission or link.
    return false;
  }
}
