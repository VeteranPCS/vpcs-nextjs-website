import { buyerMarketEnabled, buyerStates } from '@/lib/blog/market-release';
import markets from '@/lib/blog/referral-markets.json';
import type { AnalyticsProperties } from './sanitizer';

// The four original referrals remain measurable even on the legacy reader.
// New markets and paired guides follow the same switches as their links.
const original = new Set([
  'pcs-to-maxwell-afb-montgomery-2026-guide',
  'prattville-millbrook-wetumpka-maxwell-afb',
  'buying-a-home-montgomery-alabama-va-loan',
  'air-university-maxwell-afb-rent-or-buy',
]);
const subjects = new Map(Object.entries(markets).flatMap(([state, slugs]) =>
  slugs.map(slug => [slug, state] as const)));

export function referralStates(slug: string) {
  const state = subjects.get(slug);
  if (!state) return [];
  return original.has(slug) ? [state] : buyerStates(slug, state);
}

// Only observed clicks on these exact links use standard session analytics.
// Impressions, visibility, unbound clicks and other controls retain their
// separate grant requirements. Never treat a market as a consent signal.
export function standardReferralClick(p: AnalyticsProperties) {
  const { partner_type: role, destination_state: state, source_page_path: path } = p;
  if ((role !== 'agent' && role !== 'lender') || typeof state !== 'string'
      || !Object.hasOwn(markets, state) || !buyerMarketEnabled(state)
      || p.measurement_version !== 2 || !p.cta_instance_id || !p.view_id || !p.event_id
      || typeof p.new_tab !== 'boolean' || path !== location.pathname || p.recovery === true) return false;
  if (p.cta_id === 'buyer_directory_' + role) {
    return typeof p.content_slug === 'string' && path === '/blog/' + p.content_slug
      && p.cta_position === 'article_lookup' && p.target_type === 'directory'
      && p.directory_id === state && p.destination_path === '/' + state
      && referralStates(p.content_slug).includes(state);
  }
  if (path !== '/' + state || p.state_slug !== state) return false;
  if (p.cta_id === 'directory_jump_' + role) {
    return p.cta_position === 'below_hero' && p.target_type === 'directory'
      && p.directory_id === state && p.destination_path === path;
  }
  return p.cta_id === 'directory_' + role + '_match' && p.cta_position === role + '_heading'
    && p.target_type === 'contact' && p.destination_path === '/contact-' + role;
}
