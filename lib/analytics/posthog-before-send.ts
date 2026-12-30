import type { CaptureResult } from 'posthog-js';
import {
  sanitizeAnalyticsProperties,
  sanitizeExceptionProperties,
  safePath,
  safeReferrerDomain,
} from '@/lib/analytics/sanitizer';

const PRODUCTION_POSTHOG_HOSTS = new Set(['www.veteranpcs.com', 'veteranpcs.com']);
const LOCAL_POSTHOG_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

interface PostHogInitOptions {
  enableLocalCapture?: boolean;
}

export function shouldInitializePostHog(
  hostname: string | undefined,
  options: PostHogInitOptions = {},
): boolean {
  if (!hostname) return false;

  const normalizedHost = hostname.toLowerCase();
  if (PRODUCTION_POSTHOG_HOSTS.has(normalizedHost)) return true;

  const enableLocalCapture = options.enableLocalCapture
    ?? process.env.NEXT_PUBLIC_POSTHOG_ENABLE_LOCAL_CAPTURE === '1';

  return enableLocalCapture && LOCAL_POSTHOG_HOSTS.has(normalizedHost);
}

// Normalize before the final sanitizer, including SDK person changes that live
// outside properties. Never turn a search engine's path into a site route.
function routeProperties(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const properties = { ...value as Record<string, unknown> };
  for (const prefix of ['$', '$initial_']) {
    for (const [source, target] of [['current_url', 'pathname'], ['referrer', 'referring_path']] as const) {
      const urlKey = prefix + source;
      const pathKey = prefix + target;
      if (!(urlKey in properties)) continue;
      const raw = properties[urlKey];
      const path = safePath(raw);
      delete properties[urlKey];
      delete properties[pathKey];
      if (path) properties[pathKey] = path;
      if (source === 'referrer' && !path) {
        const domain = safeReferrerDomain(raw);
        const key = prefix + 'referring_domain';
        // The SDK may already have the session source on internal navigations.
        if (domain && domain !== 'veteranpcs.com' && !(key in properties)) properties[key] = domain;
      }
    }
  }
  return properties;
}

function sanitizePersonUpdate(value: unknown) {
  return sanitizeAnalyticsProperties(routeProperties(value));
}

export function sanitizePostHogBeforeSendEvent(
  event: CaptureResult | null,
  visitorId: string,
): CaptureResult | null {
  if (!event) return event;

  const originalProperties = event.properties as Record<string, unknown> | undefined;
  if (!originalProperties && event.event === '$exception') return null;

  const properties = routeProperties(originalProperties);
  const cleanProperties = event.event === '$exception'
    ? sanitizeExceptionProperties(properties)
    : sanitizeAnalyticsProperties(properties);

  if (!cleanProperties) return null;

  return {
    ...event,
    ...(event.$set ? { $set: sanitizePersonUpdate(event.$set) } : {}),
    ...(event.$set_once ? { $set_once: sanitizePersonUpdate(event.$set_once) } : {}),
    properties: {
      ...cleanProperties,
      vpcs_visitor_id: visitorId,
    },
  };
}
