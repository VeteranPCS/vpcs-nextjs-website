import { safeSessionEntryPath, validSessionId } from './journey-attribution';
import { COLORADO_RELOCATION_GUIDE } from '@/lib/guides/colorado-relocation';
import { campaignKeys, safeCampaignValue, type CampaignKey } from './campaign';

export const ANALYTICS_SCHEMA_VERSION = 1;

export type JourneyStage = 'top' | 'mid' | 'bottom' | 'outcome';

export type AnalyticsValue = string | number | boolean | null | undefined;
export type AnalyticsProperties = Record<string, unknown>;
export type SanitizedAnalyticsProperties = Record<
  string,
  AnalyticsValue | AnalyticsValue[] | Record<string, AnalyticsValue>
>;
export type SanitizedExceptionProperties = Record<string, unknown>;

const BLOCKED_KEY_RE =
  /(^|_)(name|first_name|firstname|last_name|lastname|email|e_mail|phone|mobile|tel|street|address|captcha|message|comment|comments|free_text|payload|form_data|query|search_query|raw_text|text|zip_code|zipcode|zip)$/i;
const SAFE_BLOCKED_KEY_EXCEPTIONS = new Set([
  'has_name',
  'has_email',
  'has_phone',
  'calculator_name',
  'tool_name',
]);

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const EMAIL_GLOBAL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const LONG_PHONE_RE = /(?:\+?1[\s.-]?)?(?:\(?\d{3}\)?[\s.-]?)\d{3}[\s.-]?\d{4}/;
const LONG_PHONE_GLOBAL_RE = /(?:\+?1[\s.-]?)?(?:\(?\d{3}\)?[\s.-]?)\d{3}[\s.-]?\d{4}/g;
const FULL_ZIP_RE = /^\d{5}(?:-\d{4})?$/;

// Generated identifiers can contain ten consecutive decimal digits. Validate
// their format before applying the free-text phone heuristic; PostHog requires
// distinct_id for ingestion. This exception never applies to contact fields.
const ANONYMOUS_ID_KEYS = new Set(['distinct_id', '$device_id', '$anon_distinct_id', '$window_id', 'vpcs_visitor_id']);
function isGeneratedAnonymousId(value: string): boolean {
  const uuid = value.startsWith('vpcs_') ? value.slice(5) : value;
  return Boolean(validSessionId(uuid))
    || /^vpcs_[a-z0-9]{8,12}-[a-z0-9]{8,16}$/.test(value);
}

const FULL_ZIP_GLOBAL_RE = /\b\d{5}(?:-\d{4})?\b/g;
const UNSAFE_URL_RE = /^https?:\/\/.+[?&][^#]+/i;
const URL_GLOBAL_RE = /https?:\/\/[^\s"'<>]+/gi;

// PostHog adds campaign properties to event, session and person updates
// independently of the site's attribution snapshots.
export const PRIVATE_ACQUISITION_FIELDS: ReadonlySet<string> = new Set([
  'gclid', 'gclsrc', 'gclaw', 'dclid', 'gbraid', 'wbraid', 'fbclid', 'msclkid',
  'twclid', 'li_fat_id', 'igshid', 'ttclid', 'rdt_cid', 'epik', 'qclid', 'sccid',
  'irclid', '_kx', 'gad_source', 'gad_campaignid', 'mc_cid', 'mc_eid', 'ph_keyword',
  'search_engine_keyword', 'search_term',
]);

export type AttributionSnapshot = Partial<Record<CampaignKey, string>> & {
  referrer_domain?: string;
  landing_page_path?: string;
  captured_at?: string;
};

const SAFE_ERROR_CODE_FIELDS = new Set([
  'email',
  'phone',
  'firstName',
  'firstname',
  'first_name',
  'lastName',
  'lastname',
  'last_name',
]);

function isBlockedKey(key: string): boolean {
  return !SAFE_BLOCKED_KEY_EXCEPTIONS.has(key) && BLOCKED_KEY_RE.test(key);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// Keep the same literal route allowlist for SDK, CRM attribution and event fields.
// A local test origin may stand in for the site, never for an external referrer.
export function safePath(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  if (/^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\//.test(value)) {
    try { return safeSessionEntryPath(new URL(value).pathname); } catch { return undefined; }
  }
  return safeSessionEntryPath(value);
}

// These are public download controls, never page views or campaign landings.
const guidePaths = new Set([
  '/downloads/VA-Loan-Guide.pdf',
  '/downloads/first-time-home-buyer-guide.pdf',
  COLORADO_RELOCATION_GUIDE.path,
]);

export function safeDestination(value: unknown): string | undefined {
  return typeof value === 'string' && guidePaths.has(value) ? value : safePath(value);
}

export function safeDomain(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 253 || hasPii(value)) return undefined;
  return /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(value)
    ? value.toLowerCase() : undefined;
}

export function safeReferrerDomain(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    const url = new URL(value);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) return undefined;
    return safeDomain(url.hostname.replace(/^www\./, ''));
  } catch {
    return undefined;
  }
}

/** Validate stored, browser-supplied and server-side snapshots identically. */
export function sanitizeAttributionSnapshot(value: unknown): AttributionSnapshot | undefined {
  if (!isRecord(value)) return;
  const clean: AttributionSnapshot = {};
  for (const key of campaignKeys) {
    const field = safeCampaignValue(key, value[key]);
    if (field) clean[key] = field;
  }
  const domain = safeDomain(value.referrer_domain);
  if (domain) clean.referrer_domain = domain;
  const path = value.landing_page_path;
  if (typeof path === 'string' && path.startsWith('/') && !path.startsWith('//')) {
    const landing = safePath(path);
    if (landing && !landing.includes('%') && !hasPii(landing)) clean.landing_page_path = landing;
  }
  const timestamp = value.captured_at;
  if (typeof timestamp === 'string' && timestamp.length === 24 && Number.isFinite(Date.parse(timestamp))
    && new Date(timestamp).toISOString() === timestamp) clean.captured_at = timestamp;
  return Object.keys(clean).length ? clean : undefined;
}

export function bucketCount(value: number): string {
  if (value <= 0) return '0';
  if (value === 1) return '1';
  if (value <= 3) return '2_3';
  if (value <= 10) return '4_10';
  return '11_plus';
}

export function resultBucket(value: number): string {
  if (value <= 0) return '0';
  if (value <= 3) return '1_3';
  if (value <= 10) return '4_10';
  return '11_plus';
}

export function zipPrefix(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const digits = value.replace(/\D/g, '');
  return digits.length >= 3 ? digits.slice(0, 3) : undefined;
}

export function hasPii(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  return EMAIL_RE.test(trimmed)
    || LONG_PHONE_RE.test(trimmed)
    || FULL_ZIP_RE.test(trimmed)
    || UNSAFE_URL_RE.test(trimmed);
}

function urlToSafePath(value: string): string {
  const trailingMatch = /[.,;:!?]+$/.exec(value);
  const trailing = trailingMatch?.[0] ?? '';
  const rawUrl = trailing ? value.slice(0, -trailing.length) : value;

  try {
    const url = new URL(rawUrl);
    const asset = url.origin === 'https://www.veteranpcs.com' && !url.username && !url.password
      && /^\/_next\/static\/chunks\/[a-z0-9./_-]+\.js$/i.test(url.pathname);
    return (asset ? url.pathname : safePath(rawUrl) ?? '[redacted_url]') + trailing;
  } catch {
    return `[redacted_url]${trailing}`;
  }
}

export function redactAnalyticsText(value: string, maxLength = 512): string | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;

  const clean = trimmed
    .replace(URL_GLOBAL_RE, urlToSafePath)
    .replace(EMAIL_GLOBAL_RE, '[redacted_email]')
    .replace(LONG_PHONE_GLOBAL_RE, '[redacted_phone]')
    .replace(FULL_ZIP_GLOBAL_RE, '[redacted_zip]')
    .slice(0, maxLength)
    .trim();

  return clean || undefined;
}

function cleanScalar(key: string, value: unknown): AnalyticsValue {
  if (key === 'posthog_session_id' || key === '$session_id') return validSessionId(value);
  if (['contact_agent_experiment_view_id', 'form_instance_id', 'attempt_id', 'cta_instance_id',
    'view_id', 'professional_key', 'resource_instance_id'].includes(key)) return validSessionId(value);
  if ((key === 'content_revision' || key === 'release_id') && typeof value === 'string'
    && /^[a-f0-9]{40}$/.test(value)) return value;
  if (value === undefined) return undefined;
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value !== 'string') return undefined;

  const trimmed = value.trim();
  if (!trimmed) return undefined;

  if (key === 'zip_prefix') {
    return /^\d{3}$/.test(trimmed) ? trimmed : undefined;
  }

  if (key === 'state_code') {
    return /^[A-Z]{2}$/.test(trimmed.toUpperCase()) ? trimmed.toUpperCase() : undefined;
  }

  if (ANONYMOUS_ID_KEYS.has(key) && isGeneratedAnonymousId(trimmed)) return trimmed;

  if (hasPii(trimmed)) return undefined;

  return trimmed.slice(0, 256);
}

export function sanitizeAnalyticsProperties(
  properties: AnalyticsProperties = {},
): SanitizedAnalyticsProperties {
  const clean: SanitizedAnalyticsProperties = {};

  for (const [key, value] of Object.entries(properties)) {
    if (/session_entry.*(?:url|referrer|pathname)/i.test(key)) continue;
    if (isBlockedKey(key)) continue;
    const field = key.toLowerCase().replace(/^(?:\$?(?:initial|session_entry|entry)_)*\$?/, '');
    if (PRIVATE_ACQUISITION_FIELDS.has(field)) continue;
    if (field === 'url' || field === 'current_url' || field === 'referrer') continue;
    if (field === 'pathname' || field.endsWith('_pathname') || field === 'path' || field.endsWith('_path')) {
      const path = field === 'destination_path' ? safeDestination(value) : safePath(value);
      if (path) clean[key] = path;
      continue;
    }
    if (field === 'referring_domain' || field === 'referrer_domain') {
      const domain = value === '$direct' ? value : safeDomain(value);
      if (domain) clean[key] = domain;
      continue;
    }
    if (field.startsWith('utm_')) {
      const valid = safeCampaignValue(field, value);
      if (valid) clean[key] = valid;
      continue;
    }
    if (key === 'first_touch_attribution' || key === 'last_touch_attribution') {
      const snapshot = sanitizeAttributionSnapshot(value);
      if (snapshot) clean[key] = snapshot;
      continue;
    }
    // Receipt joins require one UUID on each side. Reject structured data
    // and malformed identifiers before the generic phone-number heuristic.
    if (key === 'submission_id' || key === 'event_id') {
      const id = validSessionId(value);
      if (id) clean[key] = id;
      continue;
    }

    if (Array.isArray(value)) {
      const values = value
        .map((entry) => cleanScalar(key, entry))
        .filter((entry): entry is Exclude<AnalyticsValue, undefined> => entry !== undefined);
      if (values.length > 0) clean[key] = values;
      continue;
    }

    if (typeof value === 'object' && value !== null) {
      const snapshot = sanitizeAttributionSnapshot(value);
      if (snapshot) clean[key] = snapshot;
      continue;
    }

    const safeValue = cleanScalar(key, value);
    if (safeValue !== undefined) clean[key] = safeValue;
  }

  return clean;
}

function cleanExceptionText(value: unknown, maxLength = 512): string | undefined {
  return typeof value === 'string' ? redactAnalyticsText(value, maxLength) : undefined;
}

function cleanExceptionNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'string') return undefined;

  const trimmed = value.trim();
  if (!/^-?\d+(?:\.\d+)?$/.test(trimmed)) return undefined;

  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function cleanExceptionBoolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

function sanitizeExceptionFrame(frame: unknown): Record<string, unknown> | undefined {
  if (!isRecord(frame)) return undefined;

  const clean: Record<string, unknown> = {};

  for (const key of ['filename', 'abs_path', 'function', 'module']) {
    const value = cleanExceptionText(frame[key], key === 'function' || key === 'module' ? 256 : 1024);
    if (value !== undefined) clean[key] = value;
  }

  for (const key of ['lineno', 'colno', 'line', 'column']) {
    const value = cleanExceptionNumber(frame[key]);
    if (value !== undefined) clean[key] = value;
  }

  const inApp = cleanExceptionBoolean(frame.in_app);
  if (inApp !== undefined) clean.in_app = inApp;

  return Object.keys(clean).length > 0 ? clean : undefined;
}

function sanitizeExceptionFrames(value: unknown): Record<string, unknown>[] | undefined {
  if (!Array.isArray(value)) return undefined;

  const frames = value
    .map(sanitizeExceptionFrame)
    .filter((frame): frame is Record<string, unknown> => frame !== undefined);

  return frames.length > 0 ? frames : undefined;
}

function sanitizeExceptionStacktrace(value: unknown): Record<string, unknown> | undefined {
  if (!isRecord(value)) return undefined;

  const frames = sanitizeExceptionFrames(value.frames);
  if (!frames) return undefined;

  return { frames };
}

function sanitizeExceptionMechanism(value: unknown): Record<string, unknown> | undefined {
  if (!isRecord(value)) return undefined;

  const clean: Record<string, unknown> = {};
  const type = cleanExceptionText(value.type, 128);
  const handled = cleanExceptionBoolean(value.handled);
  const synthetic = cleanExceptionBoolean(value.synthetic);

  if (type !== undefined) clean.type = type;
  if (handled !== undefined) clean.handled = handled;
  if (synthetic !== undefined) clean.synthetic = synthetic;

  return Object.keys(clean).length > 0 ? clean : undefined;
}

function sanitizeExceptionItem(item: unknown): Record<string, unknown> | undefined {
  if (!isRecord(item)) return undefined;

  const clean: Record<string, unknown> = {};
  const type = cleanExceptionText(item.type, 256);
  const value = cleanExceptionText(item.value, 1024);
  const stacktrace = sanitizeExceptionStacktrace(item.stacktrace);
  const mechanism = sanitizeExceptionMechanism(item.mechanism);
  const hasExceptionDetail = type !== undefined || value !== undefined || stacktrace !== undefined;

  if (!hasExceptionDetail) return undefined;

  if (type !== undefined) clean.type = type;
  if (value !== undefined) clean.value = value;
  if (stacktrace !== undefined) clean.stacktrace = stacktrace;
  if (mechanism !== undefined) clean.mechanism = mechanism;

  return Object.keys(clean).length > 0 ? clean : undefined;
}

export function sanitizeExceptionList(value: unknown): Record<string, unknown>[] | undefined {
  if (!Array.isArray(value)) return undefined;

  const exceptions = value
    .map(sanitizeExceptionItem)
    .filter((item): item is Record<string, unknown> => item !== undefined);

  return exceptions.length > 0 ? exceptions : undefined;
}

function sanitizeExceptionTextArray(value: unknown, maxLength = 512): string[] | undefined {
  if (!Array.isArray(value)) return undefined;

  const clean = value
    .map((entry) => cleanExceptionText(entry, maxLength))
    .filter((entry): entry is string => entry !== undefined);

  return clean.length > 0 ? clean : undefined;
}

function sanitizeExceptionFingerprint(value: unknown): string | string[] | undefined {
  if (typeof value === 'string') return cleanExceptionText(value, 512);

  const values = sanitizeExceptionTextArray(value, 512);
  return values && values.length > 0 ? values : undefined;
}

export function sanitizeExceptionProperties(
  properties: AnalyticsProperties = {},
): SanitizedExceptionProperties | undefined {
  const exceptionList = sanitizeExceptionList(properties.$exception_list);
  if (!exceptionList) return undefined;

  const clean: SanitizedExceptionProperties = sanitizeAnalyticsProperties(properties);

  clean.$exception_list = exceptionList;
  delete clean.$exception_steps;

  const exceptionFrames = sanitizeExceptionFrames(properties.$exception_frames);
  if (exceptionFrames) clean.$exception_frames = exceptionFrames;

  const exceptionTypes = sanitizeExceptionTextArray(properties.$exception_types, 256);
  if (exceptionTypes) clean.$exception_types = exceptionTypes;

  const exceptionValues = sanitizeExceptionTextArray(properties.$exception_values, 1024);
  if (exceptionValues) clean.$exception_values = exceptionValues;

  const exceptionFingerprint = sanitizeExceptionFingerprint(properties.$exception_fingerprint);
  if (exceptionFingerprint !== undefined) clean.$exception_fingerprint = exceptionFingerprint;

  const exceptionLevel = cleanExceptionText(properties.$exception_level, 64);
  if (exceptionLevel !== undefined) clean.$exception_level = exceptionLevel;

  const exceptionHandled = cleanExceptionBoolean(properties.$exception_handled);
  if (exceptionHandled !== undefined) clean.$exception_handled = exceptionHandled;

  return clean;
}

export function errorCodesFromErrors(errors: unknown): string[] {
  if (!errors || typeof errors !== 'object') return ['unknown'];
  return Object.keys(errors as Record<string, unknown>)
    .filter((key) => SAFE_ERROR_CODE_FIELDS.has(key) || !isBlockedKey(key))
    .map((key) => key.replace(/[^a-zA-Z0-9_]/g, '_').toLowerCase())
    .slice(0, 12);
}

export function queryMetrics(query: string) {
  const trimmed = query.trim();
  return {
    query_length: trimmed.length,
    query_word_count: trimmed ? trimmed.split(/\s+/).length : 0,
  };
}
