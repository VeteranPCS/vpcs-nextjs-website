import publicPaths from '@/content/_registry/journey-paths.json';

// URL keys are not a trust boundary. Only reviewed marketing labels can
// become attribution. Never truncate, hash or partially match an unknown value.
export const campaignKeys = [
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_id', 'utm_content', 'utm_term',
] as const;
export type CampaignKey = typeof campaignKeys[number];
export type Campaign = Partial<Record<CampaignKey, string>>;

const sources = new Set([
  'google', 'google.com', 'bing', 'bing.com', 'yahoo', 'duckduckgo', 'duckduckgo.com',
  'facebook', 'facebook.com', 'fb', 'instagram', 'instagram.com', 'ig', 'meta',
  'youtube', 'youtube.com', 'linkedin', 'linkedin.com', 'twitter', 'x', 'x.com',
  'tiktok', 'tiktok.com', 'pinterest', 'reddit', 'threads', 'linktree',
  'chatgpt', 'chatgpt.com', 'openai', 'openai.com', 'perplexity', 'perplexity.ai',
  'gemini', 'gemini.google.com', 'copilot', 'copilot.microsoft.com', 'claude', 'claude.ai',
  'anthropic', 'anthropic.com', 'grok', 'grok.com', 'you.com', 'vertexaisearch',
  'vertexaisearch.cloud.google.com', 'duck.ai', 'newsletter', 'email', 'mailchimp',
  'hubspot', 'hs_email', 'salesforce', 'veteranpcs', 'veteranpcs.com', 'vpcs', 'codex',
]);
const media = new Set([
  'email', 'newsletter', 'sms', 'social', 'social_media', 'social-media', 'organic',
  'organic_social', 'organic-social', 'paid', 'paid_social', 'paid-social', 'paidsocial',
  'cpc', 'ppc', 'cpm', 'display', 'video', 'website', 'blog', 'referral', 'partner', 'affiliate', 'qr', 'print',
]);
const topics = [
  'pcs', 'pcs-guide', 'bah', 'bah-calculator', 'military-bases', 'va-loan',
  'va-loan-guide', 'va-loan-calculator', 'home-buying', 'homebuyer-guide',
  'military-relocation', 'first-time-homebuyer', 'moving-bonus', 'veteranpcs',
];
const campaigns = new Set([
  ...topics, 'pcs-2026', 'pcs-2027', 'newsletter', 'pcs-season', 'state-guide',
  ...publicPaths.flatMap(path => {
    const match = /^\/(?:blog\/)?([a-z0-9-]+)$/.exec(path);
    return match?.[1] ? [match[1]] : [];
  }),
]);
const terms = new Set([...topics, 'va loan', 'va loans', 'military bases', 'bah calculator']);
const content = new Set([
  'hero', 'header', 'footer', 'sidebar', 'button', 'cta', 'banner', 'text', 'image',
  'video', 'post', 'story', 'reel', 'feed', 'bio', 'link_in_bio', 'link', 'article', 'guide',
]);
const labels: Record<CampaignKey, ReadonlySet<string>> = {
  utm_source: sources, utm_medium: media, utm_campaign: campaigns, utm_id: campaigns,
  utm_content: content, utm_term: terms,
};

export function isInternalReferrer(value: string): boolean {
  try {
    return /(^|\.)veteranpcs\.com\.?$/.test(new URL(value).hostname);
  } catch { return false; }
}

function isCampaignKey(key: string): key is CampaignKey {
  return Object.hasOwn(labels, key);
}

export function safeCampaignValue(key: string, value: unknown): string | undefined {
  if (!isCampaignKey(key) || typeof value !== 'string' || value.length > 100
    || /[^a-zA-Z0-9 ._-]/.test(value)) return undefined;
  const normalized = value.toLowerCase();
  return labels[key].has(normalized) ? normalized : undefined;
}

export function readCampaign(search: string): Campaign {
  const fields: Campaign = {};
  const seen = new Set<string>();
  for (const [raw, value] of new URLSearchParams(search)) {
    const key = raw.toLowerCase();
    if (!isCampaignKey(key)) continue;
    // Drop all occurrences of an ambiguous field, including case and encoding
    // variants, while retaining independent validated dimensions.
    if (seen.has(key)) {
      delete fields[key];
      continue;
    }
    seen.add(key);
    const label = safeCampaignValue(key, value);
    if (label) fields[key] = label;
  }
  return fields;
}

// PostHog reads the original query by literal key before its before_send hook.
// Mask even approved keys here. The session adapter supplies vetted values.
export function maskedQueryKeys(search: string): string[] {
  const keys = new Set<string>([
    ...campaignKeys,
    'id', 'fn', 'ln', 'sid', 'agent_id', 'lender_id', 'submission_id', 'visitor_id',
    'first_name', 'last_name', 'firstname', 'lastname', 'name', 'email', 'phone',
    'mobile', 'address', 'zip', 'zipcode', 'zip_code', 'q', 's', 'search', 'query',
    'keyword', 'contact_id', 'lead_id', 'token', 'code', 'uid', 'gad_source', 'mc_cid',
  ]);
  for (const part of search.slice(1).split('&')) {
    const separator = part.indexOf('=');
    if (separator >= 0) keys.add(part.slice(0, separator));
  }
  return [...keys];
}
