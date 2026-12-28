'use client';

import posthog from 'posthog-js';
import { customerJourney } from './journey-client';
import {
  ANALYTICS_SCHEMA_VERSION,
  errorCodesFromErrors,
  sanitizeAnalyticsProperties,
  type AnalyticsProperties,
  type JourneyStage,
} from '@/lib/analytics/sanitizer';
import {
  captureAttributionFromLocation,
  getClientAnalyticsContext,
  getOrCreateVisitorId,
  incrementAnalyticsCounter,
} from '@/lib/analytics/visitor';

export type AnalyticsEventName =
  | 'article_view_ready'
  | 'article_engagement'
  | 'cta_rendered'
  | 'cta_visible'
  | 'resource_visible'
  | 'resource_action'
  | 'map_visible'
  | 'map_engaged'
  | 'installation_selected'
  | 'article_link_clicked'
  | 'directory_ready'
  | 'form_ready'
  | 'form_input_started'
  | 'form_attempt_status'
  | 'content_viewed'
  | 'state_page_viewed'
  | 'blog_search_submitted'
  | 'blog_search_results'
  | 'homepage_location_search_completed'
  | 'bah_calculator_used'
  | 'moving_bonus_calculated'
  | 'calculator_cta_clicked'
  | 'cta_clicked'
  | 'form_started'
  | 'contact_agent_experiment_viewed'
  | 'contact_agent_experiment_form_started'
  | 'form_submit_attempted'
  | 'form_validation_failed'
  | 'form_submission_failed'
  | 'guide_download_requested'
  | 'guide_download_started'
  | 'concierge_opened'
  | 'concierge_message_sent'
  | 'concierge_tool_approval_responded';

const EVENT_STAGE: Record<AnalyticsEventName, JourneyStage> = {
  content_viewed: 'top',
  article_view_ready: 'top',
  article_engagement: 'top',
  cta_rendered: 'mid',
  cta_visible: 'mid',
  resource_visible: 'mid',
  resource_action: 'mid',
  map_visible: 'mid',
  map_engaged: 'mid',
  installation_selected: 'mid',
  article_link_clicked: 'top',
  directory_ready: 'mid',
  form_ready: 'mid',
  form_input_started: 'mid',
  form_attempt_status: 'mid',
  state_page_viewed: 'top',
  blog_search_submitted: 'top',
  blog_search_results: 'top',
  homepage_location_search_completed: 'top',
  bah_calculator_used: 'top',
  moving_bonus_calculated: 'top',
  calculator_cta_clicked: 'mid',
  cta_clicked: 'mid',
  form_started: 'mid',
  contact_agent_experiment_viewed: 'mid',
  contact_agent_experiment_form_started: 'mid',
  form_submit_attempted: 'mid',
  form_validation_failed: 'mid',
  form_submission_failed: 'mid',
  guide_download_requested: 'mid',
  guide_download_started: 'mid',
  concierge_opened: 'mid',
  concierge_message_sent: 'mid',
  concierge_tool_approval_responded: 'mid',
};

const startedForms = new Set<string>();

export function initializeClientAnalytics(): string {
  const visitorId = getOrCreateVisitorId();
  captureAttributionFromLocation();
  return visitorId;
}

export function captureAnalyticsEvent(
  event: AnalyticsEventName,
  properties: AnalyticsProperties = {},
): void {
  try {
    const context = getClientAnalyticsContext();
    const props = sanitizeAnalyticsProperties({
      analytics_schema_version: ANALYTICS_SCHEMA_VERSION,
      journey_stage: EVENT_STAGE[event],
      vpcs_visitor_id: context.vpcs_visitor_id,
      source_page_path: context.source_page_path,
      ...properties,
    });

    posthog.capture(event, props);
  } catch (error) {
    if (process.env.NODE_ENV === 'development') {
      console.warn('PostHog client capture failed', event, error);
    }
  }
}

export function formTrackingPayload(formId?: string): Record<string, unknown> {
  try {
    return { ...getClientAnalyticsContext(), ...customerJourney.payload(formId) };
  } catch {
    // Optional analytics must not stop a lead when browser storage is blocked.
    return {};
  }
}

export function trackFormStarted(formId: string, properties: AnalyticsProperties = {}): void {
  if (startedForms.has(formId)) return;
  startedForms.add(formId);
  captureAnalyticsEvent('form_started', { form_id: formId, ...properties });
}

export function trackFormSubmitAttempted(formId: string, properties: AnalyticsProperties = {}): void {
  try { incrementAnalyticsCounter('form_attempt_count_before_conversion'); } catch { /* Analytics is optional. */ }
  captureAnalyticsEvent('form_submit_attempted', { form_id: formId, ...properties });
}

export function trackFormValidationFailed(
  formId: string,
  errors: unknown,
  properties: AnalyticsProperties = {},
): void {
  captureAnalyticsEvent('form_validation_failed', {
    form_id: formId,
    failure_stage: 'client_validation',
    error_codes: errorCodesFromErrors(errors),
    ...properties,
  });
}

export function trackFormSubmissionFailed(
  formId: string,
  failureStage: string,
  errorCodes: string[] = ['submission_failed'],
  properties: AnalyticsProperties = {},
): void {
  captureAnalyticsEvent('form_submission_failed', {
    form_id: formId,
    failure_stage: failureStage,
    error_codes: errorCodes,
    ...properties,
  });
}

export function trackCtaClicked(properties: AnalyticsProperties): void {
  try { incrementAnalyticsCounter('cta_click_count_before_conversion'); } catch { /* Analytics is optional. */ }
  captureAnalyticsEvent('cta_clicked', properties);
}

export function trackPageviewCounter(): void {
  incrementAnalyticsCounter('pageview_count_before_conversion');
}

export { getOrCreateVisitorId };
