import { PostHog } from 'posthog-node';
import { logError } from '@/services/loggingService';
import { isProductionSalesforceRuntime } from '@/lib/salesforce/environment.mjs';

interface ServerEvent {
  distinctId: string;
  event: string;
  properties?: Record<string, unknown>;
}

/** A provider failure must never change lead acceptance or a concierge response. */
export async function captureServerEvent({ distinctId, event, properties }: ServerEvent): Promise<void> {
  try {
    await captureServerEventStrict({ distinctId, event, properties });
  } catch (error) {
    logError('PostHog server capture failed', { distinctId, event }, error);
  }
}

export async function captureServerEventStrict({ distinctId, event, properties }: ServerEvent): Promise<void> {
  if (!isProductionSalesforceRuntime()) return;
  const token = process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN;
  if (!token?.trim()) throw new Error('PostHog project token unavailable');

  // capture() prepares events asynchronously. An immediate flush() can finish
  // before enqueue, leaving the request in flight when the function freezes.
  // captureImmediate awaits delivery, but the SDK reports transport errors via
  // a client-wide listener. Scope it to this send to isolate concurrent receipts.
  const client = new PostHog(token, {
    host: process.env.NEXT_PUBLIC_POSTHOG_HOST,
    requestTimeout: 3_000,
    fetchRetryCount: 0,
  });
  let failed = false;
  const unsubscribe = client.on('error', () => { failed = true; });
  try {
    await client.captureImmediate({ distinctId, event, properties });
    if (failed) throw new Error('PostHog transport failed');
  } finally {
    unsubscribe();
  }
}
