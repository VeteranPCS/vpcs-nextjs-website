import type { PostHog } from 'posthog-js';
import { campaignKeys, safeCampaignValue, type Campaign } from './campaign';
import { safeSessionEntryPath } from './journey-attribution';
import { PRIVATE_ACQUISITION_FIELDS, safeDomain } from './sanitizer';

function referrerOrigin(value: unknown) {
  if (typeof value === 'string') {
    try {
      const url = new URL(value);
      if (/^https?:$/.test(url.protocol) && !url.username && !url.password && safeDomain(url.hostname)) {
        return url.protocol + '//' + url.hostname + '/';
      }
    } catch { /* Direct or malformed referrer. */ }
  }
  return '$direct';
}

type SessionClient = Pick<PostHog,
  'unregister' | 'unregister_for_session' | 'register' | 'register_for_session' | 'onSessionId' | 'get_property'>;

// PostHog JS also uses initial URLs in feature flag requests, outside
// before_send. Retire legacy URL caches before the first request. Keep the
// SDK's session ID, path and referring origin for the existing form journey.
export function bindPostHogAttribution(client: SessionClient, landing: Campaign) {
  for (const key of ['$initial_person_info', '$initial_campaign_params', '$initial_referrer_info']) {
    client.unregister(key);
  }
  for (const key of ['$referrer', ...PRIVATE_ACQUISITION_FIELDS]) client.unregister_for_session(key);
  let initial = true;
  client.onSessionId(sessionId => {
    const first = initial;
    initial = false;
    // The SDK creates this cache before notifying onSessionId listeners.
    // Keep this adapter covered by real-SDK checks on dependency upgrades.
    const cache = client.get_property('$client_session_props') as {
      sessionId?: unknown; props?: { u?: unknown; r?: unknown }; campaign?: Campaign;
    } | undefined;
    const entry = cache?.sessionId === sessionId ? cache : undefined;
    const path = safeSessionEntryPath(entry?.props?.u);
    const r = first ? referrerOrigin(entry?.props?.r) : '$direct';
    const u = path ? 'https://www.veteranpcs.com' + path : '';
    const start = entry?.campaign ?? (first ? landing : {});
    const campaign: Campaign = {};
    const properties: Record<string, string | null> = {
      $referring_domain: r === '$direct' ? r : new URL(r).hostname,
    };
    for (const key of campaignKeys) {
      const value = safeCampaignValue(key, start[key]);
      if (value) campaign[key] = value;
      // Explicitly retire all six fields on an untagged session, even if the
      // same tab still holds an older session's super properties.
      properties[key] = value ?? null;
      properties['$session_entry_' + key] = value ?? null;
    }
    client.register({ $client_session_props: { sessionId, props: { r, u }, campaign } });
    client.register_for_session(properties);
  });
}
