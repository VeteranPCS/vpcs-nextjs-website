import { allowsGoogleMeasurement } from './measurement';
import { safeSessionEntryPath } from './journey-attribution';
import { campaignKeys, isInternalReferrer, readCampaign, type CampaignKey } from './campaign';

const site = 'https://www.veteranpcs.com';
const origins = new Set([site, 'https://veteranpcs.com']);

// A new document gets a new initial view. Keep prior paths only in memory,
// independently of analytics identifiers, session storage and the PostHog SDK.
let previous: string | undefined;

const googleFields = {
  utm_source: 'campaign_source', utm_medium: 'campaign_medium', utm_campaign: 'campaign_name',
  utm_id: 'campaign_id', utm_content: 'campaign_content', utm_term: 'campaign_term',
} as const satisfies Record<CampaignKey, string>;
let landing: { location: string; fields: Record<string, string> } | undefined;

function rememberCampaign(location: string) {
  if (isInternalReferrer(document.referrer)) return;
  const campaign = readCampaign(window.location.search);
  const fields: Record<string, string> = {};
  for (const key of campaignKeys) {
    const value = campaign[key];
    if (value) fields[googleFields[key]] = value;
  }
  if (Object.keys(fields).length) landing = { location, fields };
}

function enabled() {
  return process.env.NEXT_PUBLIC_VPCS_ANALYTICS_ENABLED === '1'
    && typeof window !== 'undefined' && origins.has(window.location.origin);
}

function initialReferrer() {
  try {
    const url = new URL(document.referrer);
    if (url.username || url.password || !['http:', 'https:'].includes(url.protocol)) return '';
    if (!origins.has(url.origin)) return url.origin + '/';
    const path = safeSessionEntryPath(url.pathname);
    return path ? site + path : '';
  } catch { return ''; }
}

// Do not read document.title. It can contain a search term or still refer to
// the prior page while the App Router streams metadata for the next page.
function title(path: string) {
  if (path === '/') return 'VeteranPCS';
  if (path === '/blog-search') return 'Search VeteranPCS Guides | VeteranPCS';
  const label = path.slice(1).replaceAll('/', ' / ').replaceAll('-', ' ')
    .replace(/\b(pcs|bah|va|afb)\b/g, word => word.toUpperCase())
    .replace(/\b[a-z]/g, first => first.toUpperCase());
  return label + ' | VeteranPCS';
}

function update(commit: boolean, restored = false) {
  try {
    if (!enabled()) return;
    const path = allowsGoogleMeasurement() ? safeSessionEntryPath(window.location.pathname) : undefined;
    const location = path ? site + path : site + '/';
    if (!commit && path && previous === undefined) rememberCampaign(location);
    const campaign = commit && path && !restored && previous === undefined && landing?.location === location
      ? landing.fields : undefined;
    if (commit || !path) landing = undefined;
    if (commit && path && !restored && previous === location) return;
    const referrer = !path || restored ? '' : previous ?? initialReferrer();
    const page = {
      page_location: location,
      page_referrer: referrer,
      page_title: path ? title(path) : 'VeteranPCS',
    };
    const target = window as Window & { dataLayer?: unknown[] };
    const layer = target.dataLayer ??= [];
    // gtag consumes an Arguments object. Leave any existing global function
    // and the Next.js GTM loader intact. This command never sends a view.
    const gtag: (verb: 'set', fields: Record<string, string | boolean | undefined>) => void = function () {
      layer.push(arguments);
    };
    if (!path) previous = ''; // Forget old context on withdrawal or a private path.
    // Suppress the initial config view even when the tag starts before hydration.
    gtag('set', commit ? page : { ...page, send_page_view: false });
    if (!commit || !path) return;
    // Global gtag settings persist across SPA routes. Scope the reviewed
    // labels to this landing event, including when GTM drains a queued layer.
    try {
      if (campaign) gtag('set', campaign);
      layer.push({
        event: 'vpcs_google_view',
        vpcs_page_location: location,
        vpcs_page_referrer: referrer,
        vpcs_page_title: page.page_title,
      });
      previous = location;
    } finally {
      if (campaign) gtag('set', Object.fromEntries(Object.values(googleFields).map(key => [key, undefined])));
    }
  } catch { /* Blocked analytics must not break navigation or form handling. */ }
}

/** Run before the GTM container loads. The committed route owns the event. */
export function primeGoogleNavigation() {
  update(false);
}

/** Only committed pathname changes count. Preserve the actual URL for routing. */
export function bindGoogleNavigation(pathname: string | null) {
  if (!enabled() || !pathname) return;
  const commit = (event?: Event) => {
    if (pathname !== window.location.pathname) return;
    update(true, event?.type === 'pageshow' && (event as PageTransitionEvent).persisted);
  };
  commit();
  window.addEventListener('pageshow', commit);
  window.addEventListener('vpcs:analytics-consent', commit);
  window.addEventListener('vpcs:visitor-reset', commit);
  return () => {
    window.removeEventListener('pageshow', commit);
    window.removeEventListener('vpcs:analytics-consent', commit);
    window.removeEventListener('vpcs:visitor-reset', commit);
  };
}
