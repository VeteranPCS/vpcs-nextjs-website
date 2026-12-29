import { buyerMarketEnabled, buyerStates } from '@/lib/blog/market-release';
import { normalizeStateSlug } from '@/lib/states';
import { safeSessionEntryPath } from './journey-attribution';
import { shouldInitializePostHog } from './posthog-before-send';
import type { AnalyticsProperties } from './sanitizer';

// This is a read-only signal from the site's consent owner. The application
// must never manufacture a grant, persist it, or infer it from SDK availability.
declare global {
  interface Window {
    vpcsAnalyticsConsent?: 'granted' | 'denied';
  }
}

export function grantedForBuyers(): boolean {
  return typeof window !== 'undefined' && window.vpcsAnalyticsConsent === 'granted'
    && process.env.NEXT_PUBLIC_VPCS_ANALYTICS_ENABLED === '1'
    && Boolean(process.env.NEXT_PUBLIC_BUYER_MARKETS)
    && shouldInitializePostHog(location.hostname);
}

function state(value: unknown) {
  return typeof value === 'string' ? normalizeStateSlug(value) : null;
}

function market(path: string, p: AnalyticsProperties) {
  if (path === '/contact-agent' || path === '/contact-lender') {
    return state(new URLSearchParams(location.search).get('state'));
  }
  return state(path.slice(1)) || state(p.state_slug);
}

export function enabledForBuyer(path: string, p: AnalyticsProperties) {
  if (!grantedForBuyers()) return false;
  const scope = market(path, p) ?? 'national';
  return path.startsWith('/blog/') ? buyerStates(path.slice(6), scope).length > 0 : buyerMarketEnabled(scope);
}

const events = new Set([
  'article_view_ready', 'article_engagement', 'article_link_clicked',
  'cta_rendered', 'cta_visible', 'cta_clicked', 'resource_visible', 'resource_action',
  'map_visible', 'map_engaged', 'installation_selected', 'directory_ready',
  'directory_section_visible', 'form_ready', 'form_input_started', 'form_submit_attempted',
  'form_validation_failed', 'form_submission_failed', 'form_attempt_status',
  'va_loan_calculated', 'bah_calculator_used', 'moving_bonus_calculated', 'calculator_cta_clicked',
]);

// No generic spreading of SDK, route, DOM or form data. Values must be public,
// registered paths, fixed categories or bounded aggregate measures.
const categories = {
  partner_type: ['agent', 'lender'],
  target_type: ['directory', 'article', 'named_contact', 'contact', 'resource'],
  resource_type: ['calculator', 'toc', 'anchor', 'official_source', 'table', 'finder', 'comparison', 'agent_area', 'state_guides'],
  surface: ['map', 'list', 'finder'],
  action: ['select', 'filter', 'zoom', 'pan', 'activate', 'calculate', 'search', 'branch', 'state', 'open'],
  outcome: ['challenge_pending', 'dispatched', 'client_error', 'accepted_response'],
  failure_stage: ['client_validation', 'server_validation', 'server_submission', 'server', 'network', 'client_error', 'delivery', 'captcha'],
  cta_position: ['mdx_body', 'after_testimonial', 'mobile_sticky_footer', 'blog_post_related_rail',
    'blog_details_cta_band', 'author_card', 'inline_after_intro', 'article_end', 'state_related_guides',
    'state_agent_list_footer', 'state_hero', 'state_cta_band', 'card_button', 'card_heading', 'card_image',
    'article_lookup', 'agent_heading', 'lender_heading', 'below_hero', 'calculator',
    'installation_finder', 'buyer_paths', 'blog_conversion_contact', 'blog_conversion_bonus', 'blog_final_contact'],
  placement: ['state_hero', 'contact_page', 'mdx_body', 'mobile', 'sidebar', 'installation_finder', 'directory_heading', 'agent_heading', 'below_hero'],
};
type Payload = Record<string, string | number>;
function parameters(path: string, p: AnalyticsProperties): Payload {
  const result: Payload = { source_page_path: path, measurement_version: 2 };
  const destination = safeSessionEntryPath(p.destination_path);
  if (destination) result.destination_path = destination;
  const source = market(path, p), target = state(p.destination_state);
  if (source) result.state_slug = source;
  if (target) result.destination_state = target;
  for (const [key, choices] of Object.entries(categories)) {
    const value = p[key];
    if (typeof value === 'string' && choices.includes(value)) result[key] = value;
  }
  if (typeof p.installation_id === 'string' && p.action === 'select'
      && ['finder','map','list'].includes(String(p.surface))
      && (p.installation_id === 'muscatatuck' ||
        /^(?=.{2,80}$)[a-z][a-z0-9]*(?:-[a-z0-9]+)+$/.test(p.installation_id))
      && !/\d{5}|[a-f0-9]{8}-[a-f0-9]{4}-/i.test(p.installation_id)) {
    result.installation_id = p.installation_id;
  }
  if (typeof p.content_revision === 'string' && /^[0-9a-f]{40}$/.test(p.content_revision)) {
    result.content_revision = p.content_revision;
  }
  for (const key of ['end_visible', 'new_tab', 'results_available']) {
    if (typeof p[key] === 'boolean') result[key] = Number(p[key]);
  }
  for (const [key, limit] of [['active_seconds', 86400], ['max_depth_percent', 100]] as const) {
    const value = p[key];
    if (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= limit) result[key] = value;
  }
  return result;
}

// Delivery IDs are held in memory only. Existing per-view instance guards
// handle React remounts. Never deduplicate genuine subsequent clicks.
const delivered = new Set<string>();
export function sendBuyerEvent(event: string, p: AnalyticsProperties) {
  if (!events.has(event) || p.recovery === true || !grantedForBuyers()) return;
  const calculator = event === 'bah_calculator_used' || event === 'moving_bonus_calculated' || event === 'calculator_cta_clicked';
  if (!calculator && p.measurement_version !== 2) return;
  const path = safeSessionEntryPath(p.source_page_path ?? location.pathname);
  if (!path || !enabledForBuyer(path, p)) return;
  // Embedded calculators already send a v2 resource action after success.
  if (calculator && path.startsWith('/blog/') && event !== 'calculator_cta_clicked') return;
  if (event === 'form_attempt_status' && p.outcome === 'accepted_response') return; // conversion_contact_* owns success.
  const id = typeof p.event_id === 'string' ? p.event_id : undefined;
  if (id && delivered.has(id)) return;
  const layer = window as Window & { dataLayer?: unknown[] };
  // Read "buyer" as a GTM Version 1 variable. Replacing the object prevents
  // a prior CTA or form from leaking its parameters into an unrelated event.
  (layer.dataLayer ??= []).push({ event: 'vpcs_' + event, buyer: parameters(path, p) });
  if (id) {
    delivered.add(id);
    if (delivered.size > 512) delivered.delete(delivered.values().next().value!);
  }
}
