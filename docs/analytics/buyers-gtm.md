# Verify buyer journeys in PostHog and GA4

PostHog project 480186 owns the primary journey. Google Analytics 4 property 289589120 independently counts browser actions through Google Tag Manager (GTM). Website code alone cannot prove tag publication, destination receipt, consent or coverage. The consent connection, GTM workspace changes and live verification below are pending until separately confirmed.

## Enable only approved markets

Use the same build setting as the site. An unset `NEXT_PUBLIC_BUYER_MARKETS` disables the additions. A comma-separated state list such as `alabama` covers state pages, guides with that subject state and forms with that state in the address. The `national` setting covers the finder, standalone calculators and routes with no state. Use `all` to rehearse the entire library locally. Protect existing pilot and comparison traffic when choosing markets. Record the site revision, active markets, container version, analytics switch, consent policy version and actual activation times. Keep date ranges separate when any of these changes.

**Consent owner.** Connect the site's approved consent manager directly to both providers. Set analytics storage to denied by default before tags run. On initialization before React hydration, expose `window.vpcsAnalyticsConsent` from the current analytics choice. Use only `'granted'` or `'denied'`. On a real change, update the value and dispatch `window.dispatchEvent(new Event('vpcs:analytics-consent'))`. Keep the SDK opt-out and Google's consent state synchronized independently. Never infer permission from SDK availability or set a blanket grant. Verify both providers stop on withdrawal, including automatic page views and existing legacy tags. Do not enable the release until that check passes.

Unknown consent excludes new buyer messages and return matching. A recorded PostHog opt-out also blocks the backup. If the PostHog API is missing or throws, an explicit existing grant can still support the GTM events. A blocked GTM request cannot prevent the primary event. Production host checks, storage checks and `NEXT_PUBLIC_VPCS_ANALYTICS_ENABLED=1` still apply. Protected Preview and the isolated development server do not include live GTM.

Nonparticipating states retain their existing collection behavior. Large rosters and both copies of footer navigation on those pages can exhaust PostHog's shared event budget. Mark the old directory readiness series and rapid journeys crossing from a legacy directory as potentially incomplete. Recheck matched samples in each release. Do not lift SDK limits or silently backfill missing events with GTM counts.

## Container handoff

1. Inventory the published Google tag, consent settings, page view triggers, automatic form events and existing conversion tags. Verify the destination property. Keep one page view per committed route, including browser history. Ignore hash jumps and tracking parameter changes. Exclude personal data, URL queries and fragments from page location and referrer at tag configuration level, including automatic events. Remove automatic form capture if it duplicates manual reporting. Verify these decisions in the outgoing requests.
2. Create a **Version 1** data layer variable for `buyer`. A new public object replaces the prior object on every event. Extract each allowed field from that object for the current event only. Omit missing values. Never merge with earlier data layer state. Check for stale state by navigating from a named contact to an unrelated article.
3. Add one Custom Event trigger using the anchored pattern below. Send one GA4 event to the verified Google tag with the built-in Event variable as its name. Require analytics consent and limit firing to the intended host. Do not create a broad wildcard trigger. Keep the two existing successful response events on their existing triggers.

```text
^vpcs_(article_view_ready|article_engagement|article_link_clicked|cta_rendered|cta_visible|cta_clicked|resource_visible|resource_action|map_visible|map_engaged|installation_selected|directory_ready|directory_section_visible|form_ready|form_input_started|form_submit_attempted|form_validation_failed|form_submission_failed|form_attempt_status|bah_calculator_used|moving_bonus_calculated|va_loan_calculated|calculator_cta_clicked)$
```

| Event group | Parameters and checks |
|---|---|
| All new events | Map measurement_version, source_page_path and state_slug when present. Use content_revision to verify the article version. Paths come from the approved public registry. |
| Reading | active_seconds, max_depth_percent and end_visible are cumulative. Use the largest value per view in PostHog. Never sum the periodic samples as reading time. |
| Decisions | Map target_type, destination_path, destination_state, partner_type, cta_position, placement and new_tab. Keep the source state separate from the property state. |
| Resources and installation choices | Map resource_type, surface, installation_id and action. The finder records filter type and public installation choice. Never collect search text, addresses, calculator values or selected financing terms. |
| Directory | results_available is a boolean represented as 0 or 1. Require the matching role and directory_section_visible to claim the heading was seen. Half the heading must be visible for one continuous foreground second. |
| Forms | Map partner_type, failure_stage and outcome. Deliberate input starts a form. Recovery reads are excluded. Successful browser responses use conversion_contact_agent or conversion_contact_lender with state and partner_type. Keep them separate from PostHog server receipts. |

Register low-cardinality event dimensions needed in GA4 reporting. Keep high-cardinality revision and full path fields for diagnostics. Test the actual reporting queries. Use the new calculator series independently of historical calculator tags. The VA calculator counts the first valid user adjustment after 500 ms of stability. Embedded calculator results use resource_action. The existing BAH success tag keeps its name and omits ZIP and pay grade. Contact success messages omit the professional ID. Audit dependencies on the removed parameters before launch.

## Independent acceptance evidence

In activated states only, the directory observer covers the directory itself. It excludes the site header and footer. A named card link or related guide counts as rendered when it first intersects the viewport or is activated, whichever comes first. Other directory controls count at mount. Use `directory_ready` for the availability denominator and `cta_visible` for actual exposure (at least half visible for one continuous second). Never compare raw render counts with legacy markets or infer that users saw every item in the roster.

- Run the analytics suite, BAH interaction tests and both customer form callback suites. Use local mock transports and intercept all provider requests before browser startup. Only a local harness may supply synthetic consent. Verify a denied visit, a grant, withdrawal, unavailable storage, provider failures in both directions, both providers blocked, retries, duplicate mounts and two tabs.
- Test Maxwell, a border market and an empty directory on phones and desktop. Trace agent and lender choices through visible section, generic or named contact, matching form, failed input, retry and accepted response. Inspect private identifiers only in controlled page state. Save redacted evidence. Never submit production test leads.
- In GTM Preview verify trigger counts, parameter values, consent and event order. Check GA4 DebugView and reporting independently of PostHog ingestion. Use a separate test destination for synthetic conversions. Reconcile actual production successes in aggregate once available. Mark each unverified outcome pending.
- Require `buyer_consent=true` on the earlier PostHog article activation and the matched dispatched form attempt. Join the existing server receipt by form, view, instance and attempt, and deduplicate by submission. Keep the raw receipt series and historical attribution. A client consent flag never decides routing or submission. Apply verified coverage and consent history to same-browser 30, 60 and 90 day windows. Leave these measures and server acceptance unavailable during GA4 fallback. Do not send browser, visitor, professional, attempt, submission or CRM identifiers to Google.
- If a release regresses, roll back the matching GTM version and disable affected markets by reviewed rebuild. Preserve historical observations and document the interruption.

## Release checks from the integrated review

- Check the legacy bonus calculator tags against the container before activation. The names stay stable. They omit the purchase amount, estimated bonus and charity amounts. The resources page now reports the same buyer calculator completion and agent link on the national rollout. Use one conversion owner per action.
- The state hero area dropdown records a selection under resource_action, placement state_hero. No area text is sent. The public installation ID muscatatuck and the failure stage server_submission must survive the parameter filter.
- Test a missing grant, an explicit denial, a grant after denial and a revocation. Custom buyer controls require a current grant. The existing SDK may still collect historical traffic under the previous rules when the site has no consent integration. The application does not substitute for consent management, stop all third-party tags, or revoke an SDK's stored consent. Verify these with the consent owner before any live activation.
