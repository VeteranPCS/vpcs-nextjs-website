import { buyerMeasurementEnabled } from './buyer-permission';
import { allowsGoogleMeasurement, measurementEnabled } from './measurement';
import { referralStates, standardReferralClick } from './referral-scope';
import type { AnalyticsProperties } from './sanitizer';

const positions = new Set([
  'mdx_body', 'author_card', 'after_testimonial', 'inline_after_intro', 'article_end', 'blog_details_cta_band',
  'mobile_sticky_footer', 'blog_conversion_contact', 'blog_final_contact', 'state_agent_list_footer',
  'article_lookup', 'agent_heading', 'lender_heading', 'below_hero',
  'state_hero', 'state_cta_band', 'card_button', 'card_heading', 'card_image',
]);
const actions = new Set(['article_view_ready', 'cta_clicked', 'directory_ready', 'form_ready', 'form_input_started']);
type Role = 'agent' | 'lender';
type Referral = {
  slug: string;
  state: string;
  states: string[];
  path: string;
  expires: number;
  expected?: string;
  choice?: { role: Role; target: 'contact' | 'named_contact' };
  rosters: Map<Role, boolean>;
  form?: string;
  lastEvent?: string;
};

// Only the next committed same-document destination can inherit a click.
// No storage, URL decoration, new identity, or attempt to reconnect tabs.
let referral: Referral | undefined;
const reset = () => { referral = undefined; };

function allowed() {
  return !buyerMeasurementEnabled() && measurementEnabled() && allowsGoogleMeasurement()
    && navigator.cookieEnabled && window.vpcsAnalyticsConsent !== 'denied';
}

export function bindMaxwellRoute(path: string | null) {
  if (referral && path !== referral.path) {
    if (path && path === referral.expected) {
      referral.path = path;
      referral.expected = undefined;
    } else reset();
  }
  const check = () => { if (referral && !allowed()) reset(); };
  check();
  window.addEventListener('pagehide', reset);
  window.addEventListener('vpcs:visitor-reset', reset);
  window.addEventListener('vpcs:analytics-consent', check);
  window.addEventListener('storage', check);
  return () => {
    window.removeEventListener('pagehide', reset);
    window.removeEventListener('vpcs:visitor-reset', reset);
    window.removeEventListener('vpcs:analytics-consent', check);
    window.removeEventListener('storage', check);
  };
}

function click(flow: Referral, role: Role, p: AnalyticsProperties) {
  const id = p.cta_id, position = p.cta_position;
  const target = p.target_type, destination = p.destination_path;
  const state = p.destination_state;
  const article = flow.path === '/blog/' + flow.slug;
  if (typeof position !== 'string' || !positions.has(position) || typeof p.new_tab !== 'boolean'
      || typeof state !== 'string' || !flow.states.includes(state) || (!article && state !== flow.state)) return;
  if (target === 'directory') {
    if (destination !== '/' + state || p.directory_id !== state) return;
    if (!article) {
      // A section jump never arms a new navigation or changes the selected form.
      if (flow.path !== destination || !standardReferralClick(p)) return;
    } else if (!(standardReferralClick(p) || id === 'blog_mdx_directory' || (role === 'agent' &&
        (id === 'blog_find_agent_in_state' || id === 'blog_state_hub_cta' || id === 'blog_mdx_agent_contact')))) return;
  } else {
    if (destination !== '/contact-' + role || (target !== 'named_contact' && target !== 'contact')) return;
    if (article) {
      if (typeof id !== 'string' || !id.startsWith('blog_')) return;
    } else {
      if (flow.path !== '/' + state || !flow.rosters.has(role)) return;
      if (target === 'named_contact' ? !flow.rosters.get(role) || id !== 'state_' + role + '_card_contact'
        : !standardReferralClick(p) && id !== 'state_page_' + role + '_cta' && !(role === 'agent' &&
          (id === 'state_page_find_agent_fallback' || id === 'state_hero_find_agent'))) return;
    }
    if (!p.new_tab) flow.choice = { role, target };
  }
  if (!p.new_tab && destination !== flow.path) {
    flow.state = state;
    flow.expected = destination;
  }
  return { state_slug: state, partner_type: role, target_type: target, destination_path: destination,
    cta_position: position, new_tab: Number(p.new_tab) };
}

function details(flow: Referral, action: string, p: AnalyticsProperties) {
  if (action === 'article_view_ready') return {};
  const role = p.partner_type;
  if (role !== 'agent' && role !== 'lender') return;
  if (action === 'cta_clicked') return click(flow, role, p);
  if (action === 'directory_ready') {
    if (flow.path !== '/' + flow.state || p.directory_id !== flow.state || p.state_slug !== flow.state
        || typeof p.results_available !== 'boolean' || flow.rosters.has(role)) return;
    flow.rosters.set(role, p.results_available);
    return { partner_type: role, results_available: Number(p.results_available) };
  }
  // measureForm supplies the validated selection and a local form instance.
  // Use the latter only to reject stale input. Never send it to Google.
  const instance = p.form_instance_id;
  if (flow.path !== '/contact-' + role || flow.choice?.role !== role || p.form_id !== 'contact_' + role
      || !instance || typeof instance !== 'string' || p.destination_state !== flow.state
      || p.target_type !== flow.choice.target) return;
  if (action === 'form_ready' && !flow.form) flow.form = instance;
  else if (action !== 'form_input_started' || flow.form !== instance) return;
  return { partner_type: role, target_type: flow.choice.target };
}

export function sendMaxwellEvent(action: string, p: AnalyticsProperties) {
  if (!actions.has(action) || p.measurement_version !== 2 || p.recovery === true) return;
  const path = location.pathname;
  if (p.source_page_path !== path || typeof p.event_id !== 'string' || !p.event_id) return;
  if (!allowed()) return reset();
  if (referral && Date.now() >= referral.expires) reset();
  if (referral?.lastEvent === p.event_id) return;
  if (action === 'article_view_ready') {
    const slug = p.content_slug;
    if (typeof slug !== 'string' || path !== '/blog/' + slug) return reset();
    const states = referralStates(slug);
    const state = states[0];
    if (!state || (p.state_slug != null && p.state_slug !== state)) return reset();
    referral = { slug, path, state, states, expires: 0, rosters: new Map() };
  }
  if (!referral || referral.path !== path) return;
  const fields = details(referral, action, p);
  if (!fields) return;
  referral.lastEvent = p.event_id;
  referral.expires = Date.now() + 30 * 60_000;
  const maxwell = { schema: 'maxwell_v1', action, blog_slug: referral.slug,
    state_slug: referral.state, source_page_path: path, ...fields };
  if (action === 'form_input_started') reset();
  const layer = window as Window & { dataLayer?: unknown[] };
  (layer.dataLayer ??= []).push({ event: 'vpcs_maxwell_referral', _clear: true, maxwell });
}
