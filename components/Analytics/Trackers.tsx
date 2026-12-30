'use client';

import { useEffect, useLayoutEffect } from 'react';
import { bindGoogleNavigation } from '@/lib/analytics/google-navigation';
import { bindMaxwellRoute } from '@/lib/analytics/maxwell-gtm';
import { bindGoogleLinks } from '@/lib/analytics/google-interactions';
import { bindView, committedView } from '@/lib/analytics/measurement';
import { observeJourney } from '@/lib/analytics/observe-journey';
import { buyerMarketEnabled } from '@/lib/blog/market-release';
import { usePathname, useSearchParams } from 'next/navigation';
import {
  captureAnalyticsEvent,
  trackPageviewCounter,
} from '@/lib/analytics/client';
import {
  bucketCount,
  queryMetrics,
  resultBucket,
} from '@/lib/analytics/sanitizer';
import { captureAttributionFromLocation } from '@/lib/analytics/visitor';

// Track route boundaries in both production and the isolated analytics fixture.
// This component never loads a vendor script or generates a page view.
export function MaxwellRouteTracker() {
  const pathname = usePathname();
  useLayoutEffect(() => bindMaxwellRoute(pathname), [pathname]);
  return null;
}

export function PageviewTracker() {
  const pathname = usePathname();
  const searchParams = useSearchParams();

  // Update Google defaults before route components' passive effects can emit
  // events. Search parameters still belong to the existing attribution logic.
  useLayoutEffect(() => bindGoogleNavigation(pathname), [pathname]);
  useEffect(() => bindGoogleLinks(), []);

  useEffect(() => {
    committedView();
    captureAttributionFromLocation();
    trackPageviewCounter();
  }, [pathname, searchParams]);

  return null;
}

export function StatePageViewedTracker({
  stateCode,
  stateSlug,
}: {
  stateCode?: string;
  stateSlug: string;
}) {
  useEffect(() => {
    captureAnalyticsEvent('state_page_viewed', {
      state_code: stateCode,
      state_slug: stateSlug,
      source_content_type: 'state_page',
    });
  }, [stateCode, stateSlug]);

  useEffect(() => bindView(view => {
    if (view.path !== '/' + stateSlug) return;
    view.context = { state_slug: stateSlug, state_code: stateCode };
    // The header, both copies of site navigation and adjacent route transitions
    // are not directory offers. Keep the old measurement surface for controls.
    const scope = buyerMarketEnabled(stateSlug)
      ? document.querySelector('[data-directory-journey="' + stateSlug + '"]')
      : document;
    if (scope) return observeJourney(scope, view, stateSlug);
  }), [stateCode, stateSlug]);

  return null;
}

export function ContentViewedTracker({
  contentId,
  contentSlug,
  contentType,
  topicCluster,
  audience,
  pcsStage,
  articleId, releaseId, contentRevision, templateVersion, stateSlug, installationId, branch, intent, category,
}: {
  articleId?: string | null;
  releaseId?: string | null;
  contentRevision?: string | null;
  templateVersion?: string | null;
  stateSlug?: string | null;
  installationId?: string | null;
  branch?: string | null;
  intent?: string | null;
  category?: string | null;
  contentId?: string;
  contentSlug: string;
  contentType: string;
  topicCluster?: string;
  audience?: string;
  pcsStage?: string;
}) {
  useEffect(() => {
    captureAnalyticsEvent('content_viewed', {
      content_id: contentId,
      content_slug: contentSlug,
      content_type: contentType,
      topic_cluster: topicCluster,
      audience,
      pcs_stage: pcsStage,
      source_content_type: contentType,
    });
  }, [audience, contentId, contentSlug, contentType, pcsStage, topicCluster]);

  useEffect(() => bindView(view => {
    const root = document.querySelector('[data-steph-article]');
    if (!root || view.path !== '/blog/' + contentSlug) return;
    view.context = {
      article_id: articleId || contentId || 'blog:' + contentSlug, content_id: contentId,
      release_id: releaseId, content_revision: contentRevision, template_version: templateVersion,
      content_slug: contentSlug, content_type: contentType, topic_cluster: topicCluster,
      state_slug: stateSlug, installation_id: installationId, branch, intent, category,
    };
    return observeJourney(root, view);
  }), [articleId, contentId, releaseId, contentRevision, templateVersion, stateSlug,
    installationId, branch, intent, category, contentSlug, contentType, topicCluster]);

  return null;
}

// Pure property builders, exported for unit tests. result_count always means
// the TOTAL ranked result count, never the current page slice; `page` records
// which slice the visitor is viewing.
export function blogSearchSubmittedProperties(
  query: string,
  totalResultCount: number,
) {
  const metrics = queryMetrics(query);
  return {
    ...metrics,
    result_count: totalResultCount,
    result_bucket: resultBucket(totalResultCount),
    query_word_count_bucket: bucketCount(metrics.query_word_count),
  };
}

export function blogSearchResultsProperties(
  totalResultCount: number,
  page: number,
) {
  return {
    result_count: totalResultCount,
    result_bucket: resultBucket(totalResultCount),
    page,
  };
}

export function BlogSearchTracker({
  query,
  totalResultCount,
  page,
}: {
  query: string;
  totalResultCount: number;
  page: number;
}) {
  // Two effects on purpose: paging changes only `page`, and a page click is
  // not a new search, so blog_search_submitted must not depend on it.
  useEffect(() => {
    captureAnalyticsEvent(
      'blog_search_submitted',
      blogSearchSubmittedProperties(query, totalResultCount),
    );
  }, [query, totalResultCount]);
  useEffect(() => {
    captureAnalyticsEvent(
      'blog_search_results',
      blogSearchResultsProperties(totalResultCount, page),
    );
  }, [query, totalResultCount, page]);

  return null;
}
