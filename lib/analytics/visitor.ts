'use client';

import { allowsClientAnalytics, buyerMeasurementEnabled, grantedForBuyers } from './buyer-permission';
import { validSessionId } from './journey-attribution';
import {
  safePath,
  safeReferrerDomain,
  sanitizeAnalyticsProperties,
  type AnalyticsValue,
} from '@/lib/analytics/sanitizer';

const VISITOR_ID_KEY = 'vpcs_visitor_id';
const FIRST_TOUCH_KEY = 'vpcs_first_touch';
const LAST_TOUCH_KEY = 'vpcs_last_touch';
const COUNTERS_KEY = 'vpcs_analytics_counters';
const COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 365;
export const RETURN_DAYS = 90;
export const VISIT_KEY = 'vpcs_last_eligible_visit';
const RETURN_SECONDS = RETURN_DAYS * 86_400;

const CAMPAIGN_PARAM_ALLOWLIST = [
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_content',
  'utm_term',
  'gclid',
  'gbraid',
  'wbraid',
  'fbclid',
  'msclkid',
] as const;

export type CampaignParam = (typeof CAMPAIGN_PARAM_ALLOWLIST)[number];

export type AttributionSnapshot = Partial<Record<CampaignParam, string>> & {
  referrer_domain?: string;
  landing_page_path?: string;
  captured_at?: string;
};

export interface AnalyticsCounters {
  pageview_count_before_conversion: number;
  cta_click_count_before_conversion: number;
  form_attempt_count_before_conversion: number;
}

export interface ClientAnalyticsContext extends AnalyticsCounters {
  vpcs_visitor_id: string;
  source_page_path: string;
  first_touch_attribution?: AttributionSnapshot;
  last_touch_attribution?: AttributionSnapshot;
}

function hasBrowserStorage(): boolean {
  try {
    return typeof window !== 'undefined' && allowsClientAnalytics() && Boolean(window.localStorage);
  } catch { return false; }
}

function isValidVisitorId(value: string | null | undefined): value is string {
  return typeof value === 'string' && /^vpcs_[a-zA-Z0-9-]{16,80}$/.test(value);
}

export function generateVisitorId(): string {
  const random = globalThis.crypto?.randomUUID?.()
    ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 18)}`;
  return `vpcs_${random}`;
}

function getCookieValue(name: string): string | undefined {
  if (typeof document === 'undefined') return undefined;
  const match = document.cookie
    .split('; ')
    .find((part) => part.startsWith(`${name}=`));
  return match ? decodeURIComponent(match.split('=').slice(1).join('=')) : undefined;
}

function setVisitorCookie(visitorId: string, seconds = COOKIE_MAX_AGE_SECONDS): void {
  if (typeof document === 'undefined') return;
  const secure = window.location.protocol === 'https:' ? '; Secure' : '';
  document.cookie = `${VISITOR_ID_KEY}=${encodeURIComponent(visitorId)}; Path=/; Max-Age=${seconds}; SameSite=Lax${secure}`;
}

// In the opt-in build neither a durable storage key nor a cookie alone is
// proof of a recent visit. Only a foreground visit advances this clock.
export function clearBuyerVisit(): void {
  for (const key of [VISIT_KEY, VISITOR_ID_KEY, FIRST_TOUCH_KEY, LAST_TOUCH_KEY, COUNTERS_KEY]) {
    try { window.localStorage.removeItem(key); } catch { /* Storage denied. */ }
  }
  try { setVisitorCookie('', 0); } catch { /* Storage denied. */ }
}

export function currentBuyerVisitor(): string | undefined {
  if (!grantedForBuyers()) return;
  try {
    const record = readJson<{ id: string; at: number }>(VISIT_KEY);
    const id = record?.id;
    if (record && typeof id === 'string' && id.startsWith('vpcs_') && validSessionId(id.slice(5))
      && Number.isSafeInteger(record.at) && record.at > 0 && record.at <= Date.now()
      && Date.now() - record.at < RETURN_SECONDS * 1000
      && window.localStorage.getItem(VISITOR_ID_KEY) === id && getCookieValue(VISITOR_ID_KEY) === id) {
      return id;
    }
  } catch { /* Reject invalid cookies and blocked storage. */ }
  return undefined;
}

// Called only from a visit, an explicit grant or a foreground interaction.
// A background capture can check the clock but cannot refresh or mint an ID.
export function beginBuyerVisit(): string | undefined {
  if (!grantedForBuyers() || !hasBrowserStorage()) return;
  try {
    const current = currentBuyerVisitor();
    if (!current) clearBuyerVisit();
    const id = current ?? generateVisitorId();
    if (!current) window.localStorage.setItem(VISITOR_ID_KEY, id);
    setVisitorCookie(id, RETURN_SECONDS);
    window.localStorage.setItem(VISIT_KEY, JSON.stringify({ id, at: Date.now() }));
    if (currentBuyerVisitor() === id) return id;
  } catch { /* For example, reads work but writes are blocked. */ }
  clearBuyerVisit();
  return undefined;
}

export function getOrCreateVisitorId(): string {
  if (buyerMeasurementEnabled()) return currentBuyerVisitor() ?? generateVisitorId();
  if (!hasBrowserStorage()) return generateVisitorId();

  // A rollback must not turn a bounded visit into a year-long legacy ID.
  if (window.localStorage.getItem(VISIT_KEY) !== null) clearBuyerVisit();
  const stored = window.localStorage.getItem(VISITOR_ID_KEY);
  if (isValidVisitorId(stored)) {
    setVisitorCookie(stored);
    return stored;
  }

  const fromCookie = getCookieValue(VISITOR_ID_KEY);
  if (isValidVisitorId(fromCookie)) {
    window.localStorage.setItem(VISITOR_ID_KEY, fromCookie);
    return fromCookie;
  }

  const visitorId = generateVisitorId();
  window.localStorage.setItem(VISITOR_ID_KEY, visitorId);
  setVisitorCookie(visitorId);
  return visitorId;
}

function readJson<T>(key: string): T | undefined {
  if (!hasBrowserStorage()) return undefined;
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : undefined;
  } catch {
    return undefined;
  }
}

function writeJson(key: string, value: unknown): void {
  if (!hasBrowserStorage()) return;
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Browsers can reject storage in private modes; analytics should degrade quietly.
  }
}

function currentAttributionSnapshot(): AttributionSnapshot {
  if (typeof window === 'undefined') return {};

  const params = new URLSearchParams(window.location.search);
  const snapshot: AttributionSnapshot = {};

  for (const key of CAMPAIGN_PARAM_ALLOWLIST) {
    const value = params.get(key);
    if (value && !/[?&#]/.test(value)) {
      snapshot[key] = value.slice(0, 160);
    }
  }

  const referrerDomain = safeReferrerDomain(document.referrer);
  if (referrerDomain && referrerDomain !== window.location.hostname.replace(/^www\./, '')) {
    snapshot.referrer_domain = referrerDomain;
  }

  snapshot.landing_page_path = safePath(window.location.pathname) ?? '/';
  snapshot.captured_at = new Date().toISOString();
  return sanitizeAnalyticsProperties(snapshot as Record<string, AnalyticsValue>) as AttributionSnapshot;
}

function hasAttributionSignal(snapshot: AttributionSnapshot): boolean {
  return Object.keys(snapshot).some((key) => key !== 'landing_page_path' && key !== 'captured_at');
}

export function captureAttributionFromLocation(): void {
  if (!hasBrowserStorage()) return;

  if (buyerMeasurementEnabled() && !currentBuyerVisitor()) return;
  const snapshot = currentAttributionSnapshot();
  const existingFirst = readJson<AttributionSnapshot>(FIRST_TOUCH_KEY);
  if (!existingFirst) {
    writeJson(FIRST_TOUCH_KEY, snapshot);
  }

  if (hasAttributionSignal(snapshot) || !readJson<AttributionSnapshot>(LAST_TOUCH_KEY)) {
    writeJson(LAST_TOUCH_KEY, snapshot);
  }
}

export function getAttributionSnapshots() {
  if (buyerMeasurementEnabled() && !currentBuyerVisitor()) return {};
  return {
    first_touch_attribution: readJson<AttributionSnapshot>(FIRST_TOUCH_KEY),
    last_touch_attribution: readJson<AttributionSnapshot>(LAST_TOUCH_KEY),
  };
}

function getCounters(): AnalyticsCounters {
  return {
    pageview_count_before_conversion: 0,
    cta_click_count_before_conversion: 0,
    form_attempt_count_before_conversion: 0,
    ...readJson<Partial<AnalyticsCounters>>(COUNTERS_KEY),
  };
}

function writeCounters(counters: AnalyticsCounters): void {
  writeJson(COUNTERS_KEY, counters);
}

export function incrementAnalyticsCounter(
  counter: keyof AnalyticsCounters,
): AnalyticsCounters {
  if (buyerMeasurementEnabled() && !currentBuyerVisitor()) return {
    pageview_count_before_conversion: 0, cta_click_count_before_conversion: 0, form_attempt_count_before_conversion: 0,
  };
  const counters = getCounters();
  counters[counter] += 1;
  writeCounters(counters);
  return counters;
}

export function getClientAnalyticsContext(): ClientAnalyticsContext {
  const visitorId = buyerMeasurementEnabled() ? currentBuyerVisitor() : getOrCreateVisitorId();
  if (!visitorId) throw new Error('No current analytics visit');
  const { first_touch_attribution, last_touch_attribution } = getAttributionSnapshots();
  return {
    vpcs_visitor_id: visitorId,
    source_page_path: safePath(typeof window !== 'undefined' ? window.location.pathname : '/') ?? '/',
    ...getCounters(),
    ...(first_touch_attribution ? { first_touch_attribution } : {}),
    ...(last_touch_attribution ? { last_touch_attribution } : {}),
  };
}
