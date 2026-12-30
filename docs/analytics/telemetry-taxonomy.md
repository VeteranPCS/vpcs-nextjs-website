# VeteranPCS Telemetry Taxonomy

Last updated December 30, 2026

This is the durable reference for VeteranPCS web telemetry. Use it when changing analytics code, troubleshooting PostHog, comparing against Google Analytics, or planning Salesforce closed-loop reporting.

## Systems

PostHog is the source of truth for new web funnel telemetry and Salesforce attribution joins. Google Analytics / GTM remains a comparator for web-funnel behavior during dual-run; it is not the source of truth for Salesforce stages, revenue, or accepted lead conversion.

Salesforce remains the business source of truth for Leads, Customer Opportunities, stages, and revenue fields.

## Implementation Files

| Surface | Files |
|---|---|
| Client analytics wrapper | `lib/analytics/client.ts` |
| Server analytics wrapper | `lib/analytics/server.ts` |
| Visitor id and attribution state | `lib/analytics/visitor.ts` |
| Property sanitizer | `lib/analytics/sanitizer.ts` |
| Reusable CTA tracking | `lib/analytics/cta.ts`, `components/common/TrackedCtaLink.tsx`, `components/common/AgentCtaLink.tsx`, `components/common/LenderCtaLink.tsx` |
| PostHog browser SDK config | `instrumentation-client.ts` |
| Page/content/search trackers | `components/Analytics/Trackers.tsx` |
| Salesforce Web-to-Lead attribution fields | `services/salesforceLeadParams.ts`, `services/salesForcePostFormsService.tsx` |
| Server-side PostHog delivery | `lib/posthog-server.ts` |
| Experiments (PostHog feature flags) | `lib/experiments/desktop-contact-agent.ts`, `components/ContactAgents/useDesktopContactAgentVariant.ts` |

## Identity And Join Keys

`vpcs_visitor_id` is the first-party anonymous visitor key and the default PostHog identity for funnel telemetry. It is generated client-side, stored in localStorage and a first-party cookie, and sent through form submissions as analytics context.

`submission_id` is the server-minted form submission id. It is the stable join key between an accepted Salesforce Lead and a future Salesforce Opportunity.

Email, name, phone, free text, raw search text, full URL query strings, full ZIP codes, and Salesforce payloads must never be used as PostHog distinct IDs or event properties.

## Article journeys and customer forms, measurement version 2

This additive series starts with a verified release. Keep the SDK pageview, historical guide sessions, focus starts, raw server receipts and GA4 comparators separate. The rollout does not activate optional customer session attribution or create CRM fields. See `lib/analytics/measurement.ts`, `exposure.ts`, `observe-journey.ts`, `form-measurement.ts` and `__tests__/measurement.test.ts`.

**Eligibility and keys.** Respect the host, public analytics switch, storage availability and SDK opt-out at emission. Use existing browser identity and session controls. Generate no new persistent client identifiers. A page activation uses a fresh in-memory `view_id` on canonical path change or browser cache restoration. Hash, query and component rerenders share the activation. Attach it to the existing SDK pageview where the sanitized path matches. A blocked or unmatched view is a coverage gap. New events include `measurement_version=2`, `event_id`, `view_id` and `source_page_path`. Use the SDK timestamp and event UUID for pageviews. Refresh the literal public journey-path registry for new posts. Fail closed on unknown paths. Deduplicate retries and exclude registered QA sessions, flagged bots, preview traffic and zero-duration Direct sessions in reporting.

| Event | Unit and use |
|---|---|
| `article_view_ready` | One hydrated StephArticle activation. Compare to eligible article pageviews. Use `article_id` (legacy Sanity ID or `blog:<slug>`), `content_slug`, `release_id`, MDX blob `content_revision`, `template_version` and supplied topic, audience, intent and geography. Preserve unknown dimensions. |
| `article_engagement` | Take maxima per view of cumulative `active_seconds`, `max_depth_percent` and `end_visible`. Sample foreground input with a 30-second idle timeout. Flush changes every 15 seconds and on hide or teardown. Report median seconds and quartiles or end reached among observed views. A fast exit can lose the final sample. |
| `cta_rendered`, `cta_visible`, `cta_clicked`, `article_link_clicked` | Deduplicate by `view_id` and `cta_instance_id` (logical control, placement and target). Existing controls enrich one click. Untracked editorial links and middle clicks use capture delegation. Source stays on the current article. Match by canonical `destination_path`, role and `target_type`. Use `target_slug` for article alias resolution when the stable target ID is unavailable. The state bridge placement is `after_testimonial`. |
| `resource_visible`, `resource_action` | Exposed `resource_instance_id` with subsequent deliberate action divided by exposed instances. Types cover TOC, anchors, interactive table buttons, official .gov and .mil links and supported embedded calculators. Count successful calculation, never input. Use `placement`, `action` and `destination_category`. No external URLs. Keep historical calculator events. |
| `map_visible`, `map_engaged`, `installation_selected` | Match exposed views by map ID, dataset version and surface. Count one deliberate interaction and one or more installation choices per exposed view. Keep map and accessible list distinct. Choices carry installation ID. Only local article links qualify for matching onward arrivals. |
| `directory_ready` | One state directory view per role with `results_available`. Divide selecting views by role-ready views offering a named contact. Count empty directories separately. Require `named_contact` and a view-local opaque `professional_key`. Generic contacts are excluded. |
| `form_ready`, `form_input_started` | Customer agent or lender form activation. Each step reads the current validated link. `destination_state` is the canonical state slug when present. `target_type` is `named_contact` for a selected professional and `contact` otherwise. These categories establish the requested type, never the individual’s identity. Exclude invalid links and separate missing context from a verified general choice. Divide distinct deliberate changes or intentional submissions by ready instances. Keep the same `form_instance_id` over retries. Focus-only `form_started` remains historical. |
| `form_submit_attempted`, `form_validation_failed`, `form_submission_failed`, `form_attempt_status` | Count distinct non-recovery attempts by `attempt_id` and affected starts separately. Use validation stage and safe categories. Separate challenge, dispatch, client error and accepted response. A recovery readback cannot create another start or acceptance. |
| `lead_conversion_created` | Sole accepted receipt. Match validated customer form, instance, attempt and view keys on the existing server event. Submission ID deduplicates receipts. Never use measurement keys to decide submission eligibility, dispatch, CRM association or professional qualification. |

**Exposure and navigation.** At least 50% intersection for one uninterrupted foreground second qualifies. Reset on loss of visibility. Center-point hit testing approximates occlusion. Missing IntersectionObserver support or overlapping elements can suppress exposure. Visibility divides exposed controls by rendered controls. Visible CTR divides exposed controls with later clicks by exposed controls. Repeats do not increase CTR. Report early and unpaired clicks separately. Match a navigation only to the next committed same-session destination and requested role, excluding new tabs. Count article progression per eligible source view and directory arrivals per source view offering that route. Also report successful clicked instances over clicked instances. Investigate delivery loss before changing copy.

**Acceptance and checks.** Classify starts after 24 hours. Keep accepted, known delivery failure, unresolved, unobservable and abandonment distinct. A client response alone cannot prove server acceptance. Preserve delayed receipts and diagnostic gaps. Report completion and abandonment over observable classified mature starts, alongside unknown coverage. No backfill for new units. Verify controlled thresholds, duplicate mounts, tab hiding, navigation, blocked consent, strict UUID validation, retries and server receipts using mocks. Reconcile role and device coverage after rollout before acting on conversion declines. Do not submit live tests or publish identifiers.

**Directory measurement change with PR 278.** From deployment, all states exclude site navigation from directory availability, renders and visibility. Header and footer clicks still count. Named contacts and related guides register a render on first intersection or activation. Keep older render ratios separate. Older PostHog readiness, form and pageview counts following fast directory visits may also be incomplete because of the prior navigation burst. This measurement change applies even when the buyer layout is off.

**Article measurement change with PR 278.** Across all markets, article links to other guides, named contacts and tracked resources register a render on first intersection or activation. Directory and generic contact offers still register at mount. Split render and exposure ratios at deployment. Pre-deployment PostHog counts after rapid guide navigation may be incomplete. The visibility threshold is unchanged. Ordinary table of contents links and section jumps now use resource_action with type toc or anchor. Older article_link_clicked totals can include jumps within the same guide.

**Server receipt timing.** The website waits for the PostHog SDK’s immediate send, with a three-second request timeout and no analytics retries. A provider failure is logged separately and leaves the CRM outcome unchanged. Reconcile missing analytics against existing confirmations. Never resubmit a customer lead to recover an analytics event. An interrupted response can be confirmed later without a fresh form attempt. Keep such receipts separate from directly matched attempts.

## Optional Customer Session Attribution (version 1; not activated)

`NEXT_PUBLIC_CUSTOMER_JOURNEY_ATTRIBUTION_ENABLED` defaults off. Client and server both check it. Enabling or disabling requires an approved rebuild/deployment; this change does not enable it. Only `contact_agent` and `contact_lender` form payloads receive these optional properties:

- `posthog_session_id`: validated UUID from the initialized SDK, mapped to `$session_id` on the existing accepted-lead event.
- `session_entry_path`: SDK-provided session-entry URL/pathname, stripped of query/fragment and restricted to known public routes. Never the current page as a fallback.
- `journey_attribution_version: 1`: behavior marker, not the global event schema version.

The [PostHog session model](https://posthog.com/docs/data/sessions) can span tabs within one browser/device. The [supported SDK APIs](https://posthog.com/docs/references/posthog-js) supply session changes and identity. In-memory entry context clears on rotation/reset; reloads and new tabs require SDK-provided entry properties again. No new cookies, storage keys, retention changes, replay, or consent changes are introduced.

Raw session-entry URL/referrer/pathname properties are removed by the outgoing sanitizer, including when the new flag is off. The allowlist in `content/_registry/journey-paths.json` deliberately omits unknown/private/free-text paths; refresh it with `node scripts/build-journey-paths.mjs` when public routes or the blog registry change. Invalid UUIDs, malformed/oversized/external URLs, and unlisted or encoded paths are omitted. Query strings and fragments never enter this new attribution. The path may be absent even when the session ID is valid.

Unavailable SDK, opt-out, storage read failures, missing entry properties and older payloads are expected missing-link cases, not lead failures. Missing attribution is not zero traffic or proof of a direct visit. Client attribution is untrusted analytics metadata only: never routing, authorization, Salesforce field mapping, or lead qualification. Existing visitor/submission IDs and first/last-touch snapshots remain separate.

Release ledger: implementation prepared 2026-09-29; **no deployment or activation timestamp yet**. Record separate approved deployment timestamps for route/content, accessibility, and attribution, and record flag state/build SHA. Do not combine their measurement windows with PR #195. After approval/deployment, inspect operational continuity at 24–48 hours, matured customer cohorts at 7/14/28 days, and article search results after recrawl and at eight weeks. Monitor missing-link coverage, duplicate submission IDs, failures, mobile agent conversion and lender/desktop guardrails; modest changes at low volume remain inconclusive. No monitoring automation is created.

Rollback: revert the affected change set; for attribution disable the flag and rebuild/deploy with approval. Historical missing entry paths cannot be reconstructed by substituting the current page.

## Salesforce Attribution Fields

Use the generated Web-to-Lead field IDs for Lead payloads, not API names.

| Object | API Name | Web-to-Lead Field ID | Purpose |
|---|---|---|---|
| Lead | `VPCS_Visitor_ID__c` | `00NRg00000PjSD3MAN` | PostHog visitor/person join id |
| Lead | `VPCS_Submission_ID__c` | `00NRg00000PjSEfMAN` | Accepted lead / opportunity join id |
| Opportunity | `VPCS_Visitor_ID__c` | n/a | Copied from Lead conversion mapping |
| Opportunity | `VPCS_Submission_ID__c` | n/a | Copied from Lead conversion mapping |

Known Salesforce mapping:

- `Lead.VPCS_Visitor_ID__c -> Opportunity.VPCS_Visitor_ID__c`
- `Lead.VPCS_Submission_ID__c -> Opportunity.VPCS_Submission_ID__c`

Record-level Opportunity propagation is only verifiable after an attributed Customer Lead is converted.

## Common PostHog Properties

Every custom PostHog event should include:

| Property | Notes |
|---|---|
| `analytics_schema_version` | Current value: `1` |
| `journey_stage` | `top`, `mid`, `bottom`, or later `outcome` |
| `vpcs_visitor_id` | Present when browser analytics context exists |
| `source_page_path` | Path only, no query string |

Common optional properties:

| Property | Use |
|---|---|
| `submission_id` | Accepted lead joins |
| `form_id` | Form lifecycle and conversion reporting |
| `lead_source` | Salesforce LeadSource-compatible value |
| `guide_id` | `va_loan_guide`, `first_time_homebuyer_guide` |
| `state_code`, `state_slug` | State pages, partner CTAs, lead intent |
| `partner_type` | `agent` or `lender` |
| `partner_salesforce_id` | Salesforce Account/partner id, not a person name |
| `cta_id`, `cta_intent`, `cta_position`, `cta_component`, `cta_location`, `cta_label` | Click reporting dimensions |
| `destination_path` | Path only, no query string |
| `page_type` | Route/content surface grouping for CTA coverage |
| `content_slug`, `content_type` | Content-navigation CTA context |
| `calculator_id`, `calculator_name` | Calculator-specific CTA context |
| `input_origin`, `concierge_topic` | Concierge open/message context; controlled enums only |
| `has_email`, `has_phone` | Boolean contact coverage flags only |
| `first_touch_attribution`, `last_touch_attribution` | Snapshotted onto `lead_conversion_created` |
| `pageview_count_before_conversion` | Safe pre-conversion counter |
| `cta_click_count_before_conversion` | Safe pre-conversion counter |
| `form_attempt_count_before_conversion` | Safe pre-conversion counter |

## Canonical PostHog Events

### Top Funnel

| Event | Emitted By | Key Properties |
|---|---|---|
| `$pageview` | PostHog SDK, on the initial load and on every client-side path change (`capture_pageview: 'history_change'`) | `$pathname`, `$prev_pageview_pathname` and `navigation_type` on in-site navigations, `vpcs_visitor_id` when initialized after telemetry deploy |
| `$pageleave` | PostHog SDK, once when the tab unloads | `$pathname`, `$prev_pageview_pathname`, `$prev_pageview_duration` |
| `content_viewed` | Blog posts | `content_id`, `content_slug`, `content_type`, `topic_cluster` |
| `state_page_viewed` | State landing pages | `state_code`, `state_slug`, `source_content_type` |
| `blog_search_submitted` | Blog search results pages | `query_length`, `query_word_count`, `query_word_count_bucket`, `result_count`, `result_bucket` |
| `blog_search_results` | Blog search results pages | `result_count`, `result_bucket`, `page` |
| `homepage_location_search_completed` | Homepage location search | `outcome` is `resolved`, `needs_state`, `not_found`, or `error`. Canceled searches and search text are omitted. |
| `bah_calculator_used` | BAH calculator success | `zip_prefix`, `paygrade`, `dependents`, `year`, `mha` |
| `moving_bonus_calculated` | Moving bonus calculator | `home_value_bucket`, `bonus_amount`, `charity_amount` |

Pageview rules to know before building a funnel:

- **In-site navigations were not recorded before the `history_change` fix.** Until it deployed, `instrumentation-client.ts` set `capture_pageview: true`, which sends a `$pageview` on full page loads only. Any `$pageview` funnel that spans that deploy date undercounts the earlier period.
- **Query-string-only and hash-only changes do not send a `$pageview`.** The SDK compares `location.pathname`. `/contact-agent` to `/contact-agent?form=agent` is one pageview.
- **Page and referral fields.** The outgoing filter converts current and initial URLs on SDK events and person updates to registered public paths only. Internal referring paths use the same registry. External referrals retain a domain without a path. Use `$prev_pageview_pathname` for a previous in-site view when available. Unknown paths receive no homepage or campaign credit. The three reviewed guide PDFs are valid download destinations only. Their filenames are excluded from GA4 link counts.
- **`$pageleave` is one per tab, not one per page.** On an in-site navigation the SDK attaches the leave data for the previous page to the next `$pageview` as `$prev_pageview_pathname` and `$prev_pageview_duration`. Expect far fewer `$pageleave` than `$pageview` events.
- **Headless and automated browsers send nothing.** The SDK drops all events when `navigator.webdriver` is true or the user agent is a known bot.

### Scoped replay and heatmap pilot

`NEXT_PUBLIC_POSTHOG_REPLAY_PILOT_START` is an ISO timestamp controlling a 14-day window.
The pilot is off when unset or expired. A stable 20% sample of eligible SDK sessions can
record on the clean `/blog/category/va-loan-help` URL. Only browsers with the Navigation
API and CSS selector support are eligible. The app stops recording before navigation
and blocks forms, search fields, overlays, iframes, and the surrounding site shell.
Heatmaps use clicks within the permitted content. Console recording and network
payload capture are disabled. Roll back by removing the production setting and rebuilding.
Verify via intercepted local telemetry before activating.

### Mid Funnel

| Event | Emitted By | Key Properties |
|---|---|---|
| `cta_clicked` | Shared tracked CTA links, state CTAs, partner cards, blog CTAs, popup CTAs | `cta_id`, `cta_intent`, `cta_position`, `cta_component`, `cta_location`, `cta_label`, `page_type`, `destination_path`, optional partner/state/content fields |
| `calculator_cta_clicked` | VA loan calculator, moving bonus calculator, BAH result CTA, PCS calculator cards | `calculator_id`, `calculator_name`, `cta_id`, `cta_intent`, `destination_path`, calculator-specific buckets |
| `form_started` | Customer forms | `form_id`, optional `guide_id` |
| `form_submit_attempted` | Customer forms before client validation | `form_id`, `has_email`, `has_phone`, optional `guide_id`, state fields |
| `form_validation_failed` | Customer forms | `form_id`, `failure_stage`, safe field-level `error_codes` |
| `form_submission_failed` | Customer forms | `form_id`, `failure_stage`, `error_codes` |
| `guide_download_requested` | Guide forms and direct-download CTAs | `guide_id`, optional `form_id`, `has_email`, and state fields |
| `guide_download_started` | Guide forms after accepted server response and direct-download CTAs | `guide_id`, optional `form_id`, state fields |
| `concierge_opened` | Concierge provider open paths | `source_page_path`, optional `input_origin`, `concierge_topic` |
| `concierge_message_sent` | Concierge widget manual sends, seeded messages, agent-card selections | `query_length`, `query_word_count`, optional `input_origin`, no raw text |
| `concierge_tool_approval_responded` | Concierge approval UI | `tool_name`, `approved` |
| `concierge_tool_submitted` | Server-side concierge lead tools | `tool_name`, `form_id`, `lead_source`, optional state/guide fields |
| `concierge_tool_completed` | Server-side concierge lead tools | same as submitted plus optional `submission_id` |
| `concierge_tool_failed` | Server-side concierge lead tools | same as submitted plus `failure_stage`, `error_codes` |
| `concierge_chat_completed` | Chat route finish | `tokens_used`, `source_page_path` |

### Redesign resource downloads

The Resources hub reuses two existing downloadable assets. It does not create downloadable versions of the checklist or duty-station articles.

| Asset | Stable `guide_id` | File path |
| --- | --- | --- |
| VA Loan Guide | `va_loan_guide` | `/downloads/VA-Loan-Guide.pdf` |
| First-Time Homebuyer Guide | `first_time_homebuyer_guide` | `/downloads/first-time-home-buyer-guide.pdf` |

The shared `LeadCaptureDialog` emits `cta_clicked` when its trigger opens, with `cta_intent=download_guide`. Download events also include `guide_id`, `form_id`, path-only `destination_path`, `cta_component=lead_capture_dialog`, and the original placement. Resources supplies `page_type=pcs_resources` and one of:

- `cta_location=featured_resources`, `cta_position=card`: featured VA guide card.
- `cta_location=resource_library`, `cta_position=card`: either guide in search, category, or all-resource results.
- `cta_location=resources_guide_strip`, `cta_position=inline`: either guide in the free-guides strip.

A valid form submission emits `guide_download_requested` with `download_trigger=form_submission`. Only an accepted response initiates the PDF download and emits `guide_download_started`. A pending duplicate submission is suppressed; failures emit no started event. Opening, dismissing, and native-invalid submissions emit no download events.

The success-state **Download guide** link emits another requested/started pair with `download_trigger=manual_link`, without submitting another lead. This measures each explicit download initiation; it does **not** prove the user saved or opened the file. Count accepted leads with the existing server-owned `lead_conversion_created` event, not download counts.

The shared dialog also emits the GTM comparator `conversion_download` once after an accepted form response, with `content=VA Loan Guide` or `content=First Time Home Buyer Guide`. Opening, validation failures, submission failures, and manual re-downloads do not emit this conversion. Optional analytics failures never undo an accepted submission or prevent access to the manual download link.

The shared sanitizer excludes raw contact fields and query strings. The SDK `before_send` privacy pass also covers top-level `$set` and `$set_once` person updates; SDK-added current/initial URLs become path-only fields. Browser verification enables local SDK capture explicitly, intercepts ingestion before navigation, and uses `LEAD_DRY_RUN=1`; test events and leads must not reach production. Instrumentation follows [PostHog custom-event capture](https://posthog.com/docs/libraries/js/usage#custom-event-capture).

### Colorado relocation guide

Tyler Parker's V7 guide appears in its own section below the lending-support banner on `/colorado` and is captured through the shared dialog. Its identity is separate from the previous ungated Colorado PCS guide:

| Property | Value |
| --- | --- |
| `guide_id`, `form_id` | `colorado_relocation_guide` |
| `destination_path` | `/downloads/colorado-relocation-guide-tyler-parker-v7.pdf` |
| `source_page_path` | `/colorado` |
| `state_code`, `state_slug` | `CO`, `colorado` |
| `page_type` | `state_page` |
| `cta_location`, `cta_position` | `state_guide_section`, `inline` |
| `cta_component` | `lead_capture_dialog` |
| GTM event / `content` | `conversion_download` / `Colorado Relocation Guide` |

Opening **Download Now** emits `cta_clicked` and the existing deduplicated `form_started`. A valid first-name, last-name, and email submission emits `form_submit_attempted` and `guide_download_requested`. An accepted response initiates the PDF, emits `guide_download_started`, and sends the single GTM conversion. Manual **Download again** clicks emit another requested/started pair only; they never submit another Salesforce lead. Download initiation is not proof the visitor saved or read the PDF.

The server supplies the fixed Colorado page/state attribution and emits `lead_conversion_created` after accepted Web-to-Lead intake, excluding dry-run and spam-quarantined submissions. It carries the guide/form ID, anonymous visitor ID, and server-minted submission ID. The submission ID joins to Salesforce `VPCS_Submission_ID__c`; HTTP acceptance alone does not prove that the expected CRM record exists. Guide events do not extend the agent/lender-only session journey attribution feature.

**Contact Tyler** is a separate `cta_clicked` with `cta_intent=contact_agent`, `partner_type=agent`, Tyler's public Salesforce partner ID, and `cta_location=state_guide_section` or `guide_download_success`. Downloading does not select Tyler, submit a contact request, or route the lead to him. Only an explicit success-card Contact Tyler click places the accepted name/email in a 15-minute, same-tab sessionStorage hand-off for that agent. The contact form consumes and removes it once, fills only empty fields, and still requires its own submission. These contact details never enter the URL or analytics; a promo Contact Tyler click has no details to prefill.

The old `/downloads/colorado-pcs-guide.pdf` remains available for existing links. Historical `guide_id=colorado_pcs_guide` and GTM `content=Colorado PCS Guide` refer to that older ungated promotion; do not combine them with the new guide when measuring accepted captures.

Verification uses the local dry-run server with explicitly enabled, intercepted PostHog SDK capture and blocked Google ingestion. The browser suite validates the downloaded V7 PDF against SHA-256 `b816103bade949338238a93ec77ad930f95a65a04128fbb04d95aa4bf95227e1`, event order and safe properties, GA dataLayer entries, invalid fields, failed requests, retry, pending duplicates, and manual downloads without a second lead. Vercel preview hosts intentionally do not initialize client PostHog, and `LEAD_DRY_RUN` is inactive in production builds; neither a preview page nor a local dry-run proves live CRM/analytics ingestion. Follow the [Colorado guide acceptance runbook](../colorado-relocation-guide.md) for the controlled user-run submission and read-only verification.

### Bottom Funnel

| Event | Emitted By | Key Properties |
|---|---|---|
| `lead_conversion_created` | Server after Salesforce Web-to-Lead acceptance | `form_id`, `lead_source`, `submission_id`, `vpcs_visitor_id`, contact flags, attribution snapshots, pre-conversion counters |

This is the canonical accepted-lead event. It must fire exactly once after Salesforce accepts a Customer Web-to-Lead submission. It must not fire for validation failures, abandoned forms, network errors before acceptance, or spam-quarantined leads.

### Outcome Funnel (Planned)

These are not implemented yet. They belong to the later Salesforce Opportunity webhook phase.

- `lead_stage_changed`
- `lead_under_contract`
- `lead_transaction_closed`
- `lead_closed_won`
- `lead_cashback_paid`
- `lead_closed_lost`
- `lead_revenue_finalized`

## Click Taxonomy Decision

Use `cta_clicked` as the canonical event for partner cards, state CTAs, blog CTAs, popup CTAs, and generic contact links. Distinguish the click with properties instead of separate event names:

- `cta_id`
- `cta_intent`
- `cta_position`
- `cta_component`
- `cta_location`
- `cta_label`
- `page_type`
- `partner_type`
- `partner_salesforce_id`
- `state_code`
- `state_slug`
- `content_slug`
- `content_type`
- `destination_path`

Do not add dedicated events like `agent_card_clicked`, `lender_card_clicked`, or `contact_click` unless a future reporting requirement cannot be handled with `cta_clicked` properties.

Use `calculator_cta_clicked` only for calculator-specific CTAs where calculator context is central to analysis.

### Blog Discovery Surface CTA Registry (2026-07 refactor)

All blog discovery modules consolidate onto `cta_clicked`. `result_count` on `blog_search_results` always means the TOTAL ranked count, never the page slice; `page` records which results page fired the event. Numbered pagination links (`PaginationNav`) are deliberately untracked navigation chrome; pageviews capture them.

Post template (`page_type: blog_post`):

| cta_id | cta_position | cta_intent |
|---|---|---|
| `blog_breadcrumb_category` | `blog_post_breadcrumb` | `content_navigation` |
| `blog_details_find_agent` / `blog_details_find_lender` (kept; carry `state_slug`; single-intent rationalization now renders exactly one block per post, chosen by the post's category `partnerIntent` in `content/_data/blog-components.json`; payload now also carries `content_slug` and `content_type: 'blog_post'`) | `blog_details_cta_band` | `contact_agent` / `contact_lender` |
| `blog_next_guide` | `blog_post_after_body` | `content_navigation` |
| `blog_related_card` / `blog_related_card_view_all` (`blog_related_card_view_all` is documented, not yet wired in code; see PR #169) | `blog_post_related_rail` | `content_navigation` |
| `blog_find_agent_in_state` (kept; built via `buildCtaProperties`; renders only on agent-intent, state-matched posts; position `top` only, `bottom` retired) | `top` | `state_agent_search` |
| `blog_state_hub_cta` (new 2026-11; links to the state hub page; rendered only for the variant of the `blog-state-hub-cta` PostHog flag; fires on agent-intent and lender-intent posts; see "Blog State Hub CTA Experiment" below) | `inline_after_intro` / `article_end` | `state_agent_search` |
| `blog_mobile_sticky_agent` (fixed mobile footer on agent-intent posts; added to correct prior documentation drift, the id already fires in code) | `mobile_sticky_footer` | `contact_agent` |
| `blog_mobile_sticky_lender` (fixed mobile footer on lender-intent posts; new) | `mobile_sticky_footer` | `contact_lender` |
| `blog_mdx_contact_agent` / `blog_mdx_contact_lender` (ordinary Markdown links to customer contact routes; added 2026-09-28, effective after deployment) | `mdx_body` | `contact_agent` / `contact_lender` |

Ordinary first-party Markdown contact links now carry `content_slug`, `content_type: blog_post`,
`page_type: blog_post`, and the actual destination's `partner_type`. State context is included when
present in the link. Query strings and link text are not included in these events. Absolute links
to VeteranPCS resolve to same-tab internal navigation. These links were previously untracked:
increased measured CTA coverage after deployment is not by itself conversion improvement.
The category-selected CTA band and mobile footer keep their existing single-intent behavior.

Blog landing (`page_type: blog_landing`):

| cta_id | cta_position | cta_intent |
|---|---|---|
| `blog_landing_category_nav` | `blog_landing_nav_strip` | `content_navigation` |
| `blog_landing_start_here` | `blog_landing_start_here` | `content_navigation` |
| `blog_landing_rail_card` / `blog_landing_rail_view_all` | `blog_landing_category_rail` | `content_navigation` |
| `blog_landing_agent_cta` / `blog_landing_lender_cta` (ids kept; intent changed from `state_map`, destination now `/contact-agent` and `/contact-lender`) | `blog_landing_cta_band` | `contact_agent` / `contact_lender` |
| `blog_landing_state_link` (+ `state_slug`; the "All states" chip fires it without `state_slug`) | `blog_landing_state_rail` | `state_agent_search` |
| `blog_landing_latest_card` | `blog_landing_latest` | `content_navigation` |

Archive `/blog/page/N` (`page_type: blog_archive`):

| cta_id | cta_position | cta_intent |
|---|---|---|
| `blog_archive_card` | `blog_archive_grid` | `content_navigation` |
| `blog_archive_find_agent` / `blog_archive_find_lender` | `blog_archive_cta_band` | `contact_agent` / `contact_lender` |

Category hubs (`page_type: blog_category`):

| cta_id | cta_position | cta_intent |
|---|---|---|
| `blog_category_card` (replaces `blog_article_card`; position kept for distribution continuity) | `blog_article_grid` | `content_navigation` |
| `blog_category_pillar` | `blog_category_pillar` | `content_navigation` |
| `blog_category_find_agent` / `blog_category_find_lender` | `blog_category_header`, `blog_category_cta_band` | `contact_agent` / `contact_lender` |

Search results (`page_type: blog_search`):

| cta_id | cta_position | cta_intent |
|---|---|---|
| `blog_search_result_card` (replaces `blog_search_result_image` + `blog_search_result_title`) | `blog_search_results` | `content_navigation` |
| `blog_search_results_all_guides`, `blog_search_no_results_all_guides`, `blog_search_no_results_category` (unchanged) | `blog_search_results_header` / `blog_search_no_results` | `content_navigation` |

Retired ids (stop appearing after the refactor deploy): `blog_article_card` (hub grid), `blog_search_result_image`, `blog_search_result_title`. `pcs_resources_blog_card` no longer fires on post pages (the related rail now emits `blog_related_card`) but still fires on `/va-loan-help`, `/pcs-resources`, and `/thank-you`.

The single-intent CTA rationalization change (branch `feat/blog-post-cta-rationalization`, pending deploy as of 2026-07-12) retires `blog_find_agent_in_state` position `bottom`. Only position `top` continues to fire, and only on agent-intent, state-matched posts. This does not retire the `blog_find_agent_in_state` id itself, only the `bottom` position value.

### Blog State Hub CTA Experiment (2026-11)

`blog_state_hub_cta` sends blog readers to the matching state hub page (`/texas`, `/north-carolina`). It is the first PostHog feature flag in the codebase.

- **Flag:** `blog-state-hub-cta`, read in the browser by `lib/analytics/useFeatureFlagVariant.ts`. Variant `test` (or boolean `true`) shows the block. `control`, any other value, and flags that never load show the current page. Bucketing is by `vpcs_visitor_id`, because that is the PostHog distinct id.
- **Exposure:** `$feature_flag_called` for this key. The flag is only read on blog post pages, so exposure means "viewed a blog post".
- **Where it renders:** `components/BlogDetails/StephArticle/StateHubCta.tsx`, once after the intro and first section (`placement: inline`) and once after the article body (`placement: end`). The mobile sticky footer is unchanged and still goes to the contact form.
- **Which state:** `resolveBlogSubjectState` in `lib/blog/state.ts`. It uses the post's own state (frontmatter, `content/_data/blog-state-map.json`, `content/_data/blog-subject-state-map.json`, slug rules) and never the author's state. Posts with no state show a state picker instead.

Properties in addition to the standard CTA set:

| Property | Values | Meaning |
|---|---|---|
| `placement` | `inline`, `end` | Which block was clicked. `cta_position` carries the same fact as `inline_after_intro` / `article_end`. |
| `state_source` | `post`, `picker` | `post`: the state came from the post. `picker`: the reader chose it; `state_slug` is the chosen state. |

`partner_type` still carries the post's category intent, so the agent-intent and lender-intent denominators in the next section apply. The GTM event `blog_to_state_cta_click` also fires, with `position` set to the placement, for the GA comparator.

The primary metric is the share of exposed blog visitors who reach a state hub in their first eligible session during the experiment, reported separately for `control` and `test`. An eligible session contains a blog `content_viewed` event (`content_type = blog_post`) and a `$feature_flag_called` event for `blog-state-hub-cta` with a `control` or `test` response. Use `vpcs_visitor_id` to select one session per visitor and use that session’s flag response as the assignment. Count a visitor as converted when `state_page_viewed` occurs after both events with the same `$session_id`. Apply the same outcome to both arms. Using the first eligible session matches visitor-level assignment and avoids treating repeat visits as independent exposures.

Use `cta_clicked` with `cta_id = blog_state_hub_cta` to compare `placement` and `state_source` within the test arm. Monitor the existing mobile sticky CTA and agent form starts as guardrails. Report agent leads as a directional secondary outcome.

### Blog Post CTA Comparability (2026-07 single-intent rationalization)

Before this change, `blog_details_find_agent` and `blog_details_find_lender` both rendered on every blog post, so a click-through rate could be computed against total blog post views. As of this change, the `blog_details_cta_band` renders exactly one block per post, chosen by the post's category `partnerIntent`. Treat the two ids as separate populations with separate denominators, not two variants sharing one pool:

- `blog_details_find_agent`, `blog_mobile_sticky_agent`, and `blog_find_agent_in_state` (position `top`): denominator is agent-intent posts only, 247 posts as of 2026-07-12 (`pcs-help`, `us-military-bases`, `military-transition-help`, `things-to-do-near-you`, and `real-estate-insights` categories).
- `blog_details_find_lender` and `blog_mobile_sticky_lender`: denominator is lender-intent posts only, 95 posts as of 2026-07-12 (`va-loan-help` and `financial-guidance` categories).

Build the denominator from `content_viewed` (carries `content_slug` and `topic_cluster`) sequenced or joined with `cta_clicked` per `cta_id`, and segment both sides by category intent by mapping `topic_cluster` to `partnerIntent` in `content/_data/blog-components.json`. Do not divide clicks on one id by pageviews of the whole blog post population; that overstates the denominator for both intents now that only one CTA block renders per post.

Pre/post comparison windows must start no earlier than 2026-06-27, when `cta_clicked` with `page_type: blog_post` first fired in PostHog. Blog `$pageview` capture started earlier, on 2026-06-22, but that is a pageview-only signal and understates the CTA baseline if used as the instrumentation start date. Exclude a QA burst on 2026-07-12 between 23:40 and 23:43 UTC: a single test session produced roughly 30 `cta_clicked` events in that window while validating the PR #169 blog discovery surfaces (`blog_category` and `blog_archive` page types). Verified against the PostHog `events` table on 2026-07-12.

Dashboard disposition: any saved PostHog insight or dashboard tile that filters `cta_id = 'blog_mobile_sticky_agent'` alone now undercounts total mobile sticky footer engagement, because lender-intent posts fire `blog_mobile_sticky_lender` instead. File a follow-up to add `blog_mobile_sticky_lender` to those filters. The same applies to any saved insight built around `blog_find_agent_in_state` that does not segment out the retired `bottom` position.

These ctaId changes are ticketed by the Blog Post CTA Rationalization plan (PR #170, branch `feat/blog-post-cta-rationalization`); this keeps them consistent with the ctaId-stability rule recorded for the homepage cycle in `docs/superpowers/plans/2026-07-08-homepage-followups.md:16`, which requires a ticket for any ctaId change.

### State Contact CTA Payload (2026-09-28)

`buildStateContactCtaProperties` is the shared payload builder for:
`state_agent_card_contact`, `state_lender_card_contact`, `state_page_agent_cta`,
`state_page_lender_cta`, and `state_page_find_agent_fallback`. Each includes
`page_type: state_page`, normalized `state_code` / `state_slug`, `partner_type`,
`cta_id`, `cta_intent`, existing `cta_position` / `cta_component`, `cta_location`,
and a query-free `destination_path`. Partner-card events also include
`partner_salesforce_id`. Established IDs and positions are unchanged.

Before this fix, all five sources omitted `page_type`, and only the fallback carried `state_code`.
For historical comparisons, use the stable CTA IDs and `state_slug`; do not require the new
properties before deployment. The hero CTA already carried this context. State hero, band, and
fallback links now preserve the selected state in their contact-form destination.

Customer agent/lender forms use their shared schema for validation (`noValidate` disables the
browser's competing validation UI). Thus malformed emails now reach `form_submit_attempted` and
`form_validation_failed`, instead of being stopped before analytics. Phone formatting is normalized
before submission, and invalid phone lengths are rejected client-side. Expect a coverage change in
attempt/error counts after deployment; accepted-lead semantics are unchanged.

### Agent Contact Page Same-Page Links (2026-11)

On `/contact-agent`, generic header, menu, and footer links that point back at the page without naming an agent or state keep the current address. An explicit link to an agent or state navigates and updates the form. The lead is submitted with the query string in the address bar, so navigating would drop the selected agent `id`. `components/common/TrackedCtaLink.tsx` leaves the address alone and returns to the top of the page. The `cta_clicked` event for the clicked link is unchanged.

| `cta_id` | Fired by | Notes |
|---|---|---|
| `contact_agent_header_scroll` | `components/ContactAgents/useDesktopContactAgentVariant.ts` | Test variant of `desktop-contact-agent-v2` only, desktop only. Sent in addition to the header link's own `cta_clicked` (`header_desktop_find_agent`, `header_mobile_find_agent` or `header_match_with_an_agent`), so repeat header clicks stay comparable between arms. `cta_position` is `contact_agent_form`, `cta_component` is `contact_agent_page`. It does not increment `cta_click_count_before_conversion`. |

## Experiments (PostHog Feature Flags)

### `desktop-contact-agent-v2` (2026-11)

Test whether the two-column desktop contact-agent layout increases first form interaction. The running experiment uses a 50/50 visitor-level PostHog split between `control` and `test`, launched November 21, 2026, with a target of 113 visitors per arm. Tracking repairs must not change its assignment, exposure criteria, metric, or settings.

- Eligible entries are in-site navigations to `/contact-agent` on a device matching `(min-width: 1024px) and (hover: hover) and (pointer: fine)` with a confirmed `control` or `test` assignment before the contact page paints.
- Hard loads, mobile and touch-only devices, and visits with missing, blocked or failed flag evaluation see control without exposure. A later eligible in-site entry can enroll the visitor.
- A rendered exposure sends `contact_agent_experiment_viewed` through the same analytics path as form starts, with `form_id = 'contact_agent'`, `$feature_flag = 'desktop-contact-agent-v2'`, `$feature_flag_response`, `$feature/desktop-contact-agent-v2`, and `contact_agent_experiment_view_id`. It also keeps the existing `$feature_flag_called` event for the running PostHog experiment. Both arms record the view before any form interaction. Changes to the agent or viewport within that visit do not create another exposure; leaving and returning creates a new view ID.
- The primary outcome is the share of unique exposed visitors who move focus into the contact form on their first exposed view, by arm. Use `contact_agent_experiment_form_started` with the same `contact_agent_experiment_view_id`. Both variants use the same event. The ordinary `form_started` event keeps its document-level deduplication.
- Monitor accepted agent leads as a separate directional guardrail, joined to exposed visitors by `vpcs_visitor_id`. The test-only header-scroll click is diagnostic. Its focus target is outside the form.
- Apply the bot and automation exclusions in `docs/analytics-context.md` to both arms. Record the start and end times before analyzing results. Estimate the required exposed sample from the current eligible traffic and contact-start baseline before launch. Unexposed direct loads and mobile visits are outside the population measured by this experiment.

The December 8 audit found four return-view starts with no matching flag-call exposure. Real-SDK local production-mode navigation emitted repeated flag calls, so the precise historical loss mechanism is unconfirmed. The explicit rendered-view event removes visit-level monitoring's dependence on that reserved event stream. It does not reset the experiment or reconstruct missing historical events. Record the deployment time before evaluating post-fix coverage. The native 30-minute PostHog funnel remains a monitoring view; the first-exposed-view query below remains the decision metric.

Use this query with the experiment's real start and end parameters and the documented bot/automation exclusions. Deduplicate all exposure sources by visitor and view before choosing each visitor's first view. Preserve historical exposure records so a returning visitor cannot be promoted to a new first-view conversion.

```sql
WITH rendered_views AS (
  SELECT
    properties.vpcs_visitor_id AS visitor_id,
    argMin(properties.$feature_flag_response, timestamp) AS variant,
    properties.contact_agent_experiment_view_id AS view_id,
    min(timestamp) AS exposed_at
  FROM events
  WHERE event IN ('contact_agent_experiment_viewed', '$feature_flag_called', '$experiment_exposure')
    AND properties.$feature_flag = 'desktop-contact-agent-v2'
    AND properties.$feature_flag_response IN ('control', 'test')
    AND notEmpty(properties.vpcs_visitor_id)
    AND notEmpty(properties.contact_agent_experiment_view_id)
    AND timestamp >= {start}
    AND timestamp < {end}
  GROUP BY visitor_id, view_id
), first_exposure AS (
  SELECT visitor_id,
    argMin(variant, exposed_at) AS variant,
    argMin(view_id, exposed_at) AS view_id,
    min(exposed_at) AS exposed_at
  FROM rendered_views
  GROUP BY visitor_id
), starts AS (
  SELECT
    properties.vpcs_visitor_id AS visitor_id,
    properties.contact_agent_experiment_view_id AS view_id,
    min(timestamp) AS started_at
  FROM events
  WHERE event = 'contact_agent_experiment_form_started'
    AND properties.form_id = 'contact_agent'
    AND timestamp >= {start}
    AND timestamp < {end}
  GROUP BY visitor_id, view_id
)
SELECT exposure.variant, count() AS visitors,
       countIf(notEmpty(starts.view_id) AND starts.started_at >= exposure.exposed_at) AS visitors_who_started
FROM first_exposure AS exposure
LEFT JOIN starts ON starts.visitor_id = exposure.visitor_id AND starts.view_id = exposure.view_id
GROUP BY exposure.variant
```

## Customer Form IDs

Closed-loop Customer lead telemetry covers:

| `form_id` | Salesforce Lead Source | Notes |
|---|---|---|
| `contact_agent` | `Contact Agent` | Agent/contact-agent form and concierge agent tool |
| `contact_lender` | `Contact Lender` | Lender/contact-lender form and concierge lender tool |
| `keep_in_touch` | `Keep in Touch` | Homepage keep-in-touch form |
| `contact_form` | `Contact Form` | General contact form and concierge general inquiry |
| `va_loan_guide` | `VA Loan Guide` | VA loan guide forms and concierge VA guide tool |
| `first_time_homebuyer_guide` | `First Time Home Buyer Guide` | Homebuyer guide forms |

Partner listing, recruiting, and internship flows are outside the Customer closed-loop taxonomy unless separately planned.

## Attribution Snapshots

First-touch and last-touch attribution are stored client-side and snapshotted onto `lead_conversion_created`.

The snapshot accepts these fields only.

- `utm_source`
- `utm_medium`
- `utm_campaign`
- `utm_content`
- `utm_term`
- `utm_id`
- `referrer_domain`
- `landing_page_path`
- `captured_at`

The [campaign registry](../../lib/analytics/campaign.ts) validates each field separately. It accepts public content slugs and reviewed marketing codes for campaign names and IDs. A keyword must be an approved topic. Never add contact information, a per-person identifier, a search phrase supplied by a visitor, a click ID or an arbitrary tracking token. Repeated keys lose that dimension even when they differ only by case or URL encoding.

First touch is the initial eligible landing. A new external referral or approved campaign can replace last touch on another document. Internal links, untagged direct returns and query edits leave it intact. The server and chat adapter validate the stored snapshots again. This has no effect on lead routing or payment.

PostHog event and `$session_entry_utm_*` fields use the original session acquisition. A second external campaign in that session can change the last touch without changing the session source. A new untagged session clears all six event fields. Keep the SDK's automatic campaign and referrer persistence off. On SDK upgrades, recheck the `$client_session_props` cache, cookies, flag requests, session rotation, grant and withdrawal. Session entry for form joins still uses a registered path. The site sends only the origin in same-origin referrer headers, so full-document internal referrals may lose path detail. Client-side navigation still has an in-memory previous path.

## Privacy Guardrails

The sanitizer blocks contact and free-text keys and drops values that look like email addresses, phone numbers, full ZIP codes, or unsafe URLs with query strings.

Allowed substitutes:

| Sensitive Data | Use Instead |
|---|---|
| Email present | `has_email: true` |
| Phone present | `has_phone: true` |
| Raw search query | `query_length`, `query_word_count`, buckets |
| Concierge message | `query_length`, `query_word_count` |
| ZIP code | `zip_prefix`, MHA, state, or controlled bucket |
| Full URL | `source_page_path`, `destination_path` |
| Partner name | `partner_salesforce_id`, `partner_type` |
| Validation error message/value | safe field-level `error_codes` only |

## Google Analytics / GTM Comparator Events

GTM events still exist for continuity and web-funnel comparison. Treat these as comparator signals, not authoritative accepted conversions.

Known GTM events in the current app:

| GTM Event | Current Use |
|---|---|
| `conversion_contact_agent` | Contact-agent page submission path |
| `conversion_contact_lender` | Contact-lender page submission path |
| `conversion_contact_form` | General contact form |
| `conversion_keep_in_touch` | Keep-in-touch form |
| `conversion_download` | Guide downloads; shared-dialog captures fire after acceptance with `content` identifying the guide (`Colorado Relocation Guide` for `colorado_relocation_guide`). Historical `Colorado PCS Guide` identifies the previous ungated Colorado asset. |
| `moving_bonus_calculator_interaction` | Moving bonus calculator interaction |
| `moving_bonus_calculator_cta_click` | Moving bonus calculator CTA |
| `bah_calculator_use` | BAH calculator success |
| `agentfinder_popup_*` | Agent finder popup lifecycle and submit actions |
| `state_map_interaction` | Homepage state map interaction |
| `get_listed_agent_submitted` | Agent listing request |
| `get_listed_lender_submitted` | Lender listing request |
| `blog_to_state_cta_click` | `FindAgentInState` blog post CTA (`blog_find_agent_in_state`), position `top`, agent-intent posts only; comparator alongside the PostHog `cta_clicked` event |

If a GTM conversion fires before a confirmed Salesforce acceptance, use the PostHog `lead_conversion_created` event for accepted-lead reporting.

Read-only verification of the [published GTM container](https://www.googletagmanager.com/gtm.js?id=GTM-TNWKSN77) on November 21, 2026 found resource version `17`, GA4 event tag `40`, measurement ID `G-G98TNDRRM0`, and an exact `conversion_download` trigger. That tag forwards the dataLayer `content` variable; it does not map new guide/state/source custom parameters automatically. This static configuration verifies forwarding intent, not ingestion. Confirm actual delivery in Tag Assistant / GA4 DebugView during the controlled acceptance check, and verify PostHog independently. No GTM configuration change is required for the existing event plus the new guide's distinct `content` value.


## Troubleshooting In PostHog

Use the project timezone when reporting by day. As of this writing, the PostHog project timezone is UTC. If the business question means a local VeteranPCS day, convert America/Chicago to UTC before querying.

### Check New Event Counts

```sql
SELECT event, count() AS events, uniqExact(distinct_id) AS distinct_ids, min(timestamp) AS first_seen, max(timestamp) AS last_seen
FROM events
WHERE timestamp >= toDateTime('YYYY-MM-DD HH:MM:SS')
  AND timestamp < toDateTime('YYYY-MM-DD HH:MM:SS')
  AND event IN (
    '$pageview',
    'content_viewed',
    'state_page_viewed',
    'blog_search_submitted',
    'blog_search_results',
    'bah_calculator_used',
    'moving_bonus_calculated',
    'calculator_cta_clicked',
    'cta_clicked',
    'form_started',
    'form_submit_attempted',
    'form_validation_failed',
    'form_submission_failed',
    'guide_download_requested',
    'guide_download_started',
    'concierge_opened',
    'concierge_message_sent',
    'concierge_tool_approval_responded',
    'concierge_tool_submitted',
    'concierge_tool_completed',
    'concierge_tool_failed',
    'concierge_chat_completed',
    'lead_conversion_created'
  )
GROUP BY event
ORDER BY events DESC
LIMIT 100
```

### Check In-Site Pageview Coverage

In-site navigations carry `navigation_type` (`pushState`, `replaceState` or `popstate`) and `$prev_pageview_pathname`. If `in_site_pageviews` is 0, client-side navigations are not being recorded.

```sql
SELECT
  toDate(timestamp) AS day,
  count() AS pageviews,
  countIf(properties.navigation_type IS NOT NULL) AS in_site_pageviews,
  round(count() / uniq(properties.$session_id), 2) AS pageviews_per_session
FROM events
WHERE event = '$pageview'
  AND timestamp >= now() - INTERVAL 14 DAY
GROUP BY day
ORDER BY day DESC
```

### Check CTA Coverage By Surface

```sql
SELECT properties.cta_location AS cta_location,
       properties.page_type AS page_type,
       properties.destination_path AS destination_path,
       count() AS clicks,
       uniqExact(distinct_id) AS distinct_ids
FROM events
WHERE timestamp >= toDateTime('YYYY-MM-DD HH:MM:SS')
  AND timestamp < toDateTime('YYYY-MM-DD HH:MM:SS')
  AND event = 'cta_clicked'
GROUP BY cta_location, page_type, destination_path
ORDER BY clicks DESC
LIMIT 200
```

### Check CTA Required Properties

```sql
SELECT count() AS clicks,
       countIf(properties.cta_id IS NOT NULL) AS with_cta_id,
       countIf(properties.cta_intent IS NOT NULL) AS with_cta_intent,
       countIf(properties.cta_location IS NOT NULL OR properties.cta_component IS NOT NULL) AS with_location,
       countIf(properties.destination_path IS NOT NULL) AS with_destination_path,
       countIf(position(toString(properties.destination_path), '?') > 0) AS rows_with_query_strings
FROM events
WHERE timestamp >= toDateTime('YYYY-MM-DD HH:MM:SS')
  AND timestamp < toDateTime('YYYY-MM-DD HH:MM:SS')
  AND event = 'cta_clicked'
```

### Check Required Property Coverage

```sql
SELECT event,
       count() AS events,
       countIf(properties.analytics_schema_version IS NOT NULL) AS with_schema_version,
       countIf(properties.vpcs_visitor_id IS NOT NULL) AS with_visitor_id,
       countIf(properties.journey_stage IS NOT NULL) AS with_journey_stage,
       countIf(properties.source_page_path IS NOT NULL OR properties.$pathname IS NOT NULL) AS with_path
FROM events
WHERE timestamp >= toDateTime('YYYY-MM-DD HH:MM:SS')
  AND timestamp < toDateTime('YYYY-MM-DD HH:MM:SS')
  AND event != '$pageview'
GROUP BY event
ORDER BY events DESC
LIMIT 100
```

### Check For Blocked PII Properties

```sql
SELECT event,
       count() AS events,
       countIf(
         properties.email IS NOT NULL
         OR properties.phone IS NOT NULL
         OR properties.name IS NOT NULL
         OR properties.first_name IS NOT NULL
         OR properties.last_name IS NOT NULL
         OR properties['firstName'] IS NOT NULL
         OR properties['lastName'] IS NOT NULL
         OR properties.message IS NOT NULL
         OR properties.query IS NOT NULL
         OR properties.search_query IS NOT NULL
         OR properties.raw_text IS NOT NULL
         OR properties.zip_code IS NOT NULL
         OR properties.zipCode IS NOT NULL
         OR properties.bah_zip_code IS NOT NULL
         OR position(toString(properties.source_page_path), '?') > 0
         OR position(toString(properties.destination_path), '?') > 0
       ) AS rows_with_blocked_properties
FROM events
WHERE timestamp >= toDateTime('YYYY-MM-DD HH:MM:SS')
  AND timestamp < toDateTime('YYYY-MM-DD HH:MM:SS')
GROUP BY event
ORDER BY rows_with_blocked_properties DESC, events DESC
LIMIT 100
```

### Check Lead Join Properties

```sql
SELECT event,
       properties.form_id AS form_id,
       count() AS events,
       countIf(properties.submission_id IS NOT NULL) AS with_submission_id,
       countIf(properties.vpcs_visitor_id IS NOT NULL) AS with_visitor_id
FROM events
WHERE timestamp >= toDateTime('YYYY-MM-DD HH:MM:SS')
  AND timestamp < toDateTime('YYYY-MM-DD HH:MM:SS')
  AND event IN ('lead_conversion_created', 'concierge_tool_completed')
GROUP BY event, form_id
ORDER BY event ASC, form_id ASC
LIMIT 100
```

### Check Accepted Lead Conversions

```sql
SELECT properties.form_id AS form_id,
       properties.lead_source AS lead_source,
       count() AS conversions,
       uniqExact(distinct_id) AS distinct_ids,
       min(timestamp) AS first_seen,
       max(timestamp) AS last_seen
FROM events
WHERE timestamp >= toDateTime('YYYY-MM-DD HH:MM:SS')
  AND timestamp < toDateTime('YYYY-MM-DD HH:MM:SS')
  AND event = 'lead_conversion_created'
GROUP BY form_id, lead_source
ORDER BY conversions DESC
LIMIT 100
```

### Check Form Lifecycle

```sql
SELECT event,
       properties.form_id AS form_id,
       count() AS events,
       uniqExact(distinct_id) AS distinct_ids,
       min(timestamp) AS first_seen,
       max(timestamp) AS last_seen
FROM events
WHERE timestamp >= toDateTime('YYYY-MM-DD HH:MM:SS')
  AND timestamp < toDateTime('YYYY-MM-DD HH:MM:SS')
  AND event IN (
    'form_started',
    'form_submit_attempted',
    'form_validation_failed',
    'form_submission_failed',
    'lead_conversion_created'
  )
GROUP BY event, form_id
ORDER BY form_id ASC, event ASC
LIMIT 100
```

## Troubleshooting In Salesforce

For same-day Customer lead checks, query Leads created in the business-day window and inspect:

- `LeadSource`
- `RecordType.Name`
- `IsConverted`
- `ConvertedOpportunityId`
- `VPCS_Visitor_ID__c`
- `VPCS_Submission_ID__c`

For Opportunity propagation, query Opportunities by `VPCS_Submission_ID__c` from the matching Lead. A successful conversion should show:

- `Lead.VPCS_Visitor_ID__c = Opportunity.VPCS_Visitor_ID__c`
- `Lead.VPCS_Submission_ID__c = Opportunity.VPCS_Submission_ID__c`

If no attributed Lead has converted, Opportunity propagation cannot be record-verified yet even if the Salesforce field mapping exists.

## Customer delivery repair release (deployment pending)

- `lead_conversion_created` is attempted once after Web-to-Lead acceptance, independently of
  routing, Slack, SMS, and their payload construction. Existing event names, submission/visitor
  identifiers, dry-run suppression, spam exclusions, and attribution gates are unchanged.
- Earlier email-only leads could be accepted by Salesforce but miss both notification dispatch
  and accepted capture. A rise in recorded conversions after this release can be repaired capture,
  not increased actual lead volume. Record the approved deployment timestamp before comparing cohorts.
- `lead_notification_failed` retains `channel` and `failure_detail`; `failure_stage` distinguishes
  `construction`, `configuration`, and `delivery`. No provider response, customer input, or webhook
  URL is added. Failure telemetry is best effort and cannot reverse acceptance.
- Customer `form_submission_failed` uses safe `not_sent` or `unconfirmed` codes. `not_sent` means a
  known pre-send failure; `unconfirmed` means delivery may have occurred. Server-side website field
  failures use `form_validation_failed` with `failure_stage=server_validation`. GTM comparator
  conversion events retain their existing pre-acceptance timing and are not accepted-lead counts.
- Submission status `UNCONFIRMED` is a diagnostic log category, not a durable record. The tracker
  cannot reconcile delivery or deduplicate retries. Warned retries are deliberate new submissions;
  do not automatically replay failures. Browser in-flight locking is not cross-tab idempotency.

## Change Checklist

Before changing telemetry:

1. Add or update the event in `lib/analytics/client.ts` or `lib/analytics/server.ts`.
2. Confirm the event belongs to one journey stage.
3. Prefer adding properties to `cta_clicked` over creating a new click event.
4. Add sanitizer tests for any new property carrying user input or location data.
5. Add a source-level privacy regression test if a flow touches forms, concierge messages, ZIPs, or search queries.
6. Update this document.
7. Run `npm run type-check`, `npm run lint`, `npm test`, and `npm run build` for code changes.

### Generated anonymous identifiers

Anonymous `distinct_id`, device/window IDs, and `vpcs_visitor_id` retain their validated UUID or generated visitor-ID formats even when they contain ten consecutive digits. The generic phone-number filter must not remove these IDs: PostHog rejects events missing `distinct_id`. Contact fields and phone/email values remain filtered. The regression suite includes the digit-heavy UUID discovered during the October 10, 2026 production download verification.

### Blog guide handoffs

On the blog landing page, select `cta_clicked` with `cta_id=blog_landing_start_here` and the article’s destination path. Confirm the next article pageview and its `content_viewed` event in the same session. For these two articles, continue with:

| Article body click ID | Next pageview | Next visitor action |
|---|---|---|
| `blog_va_expert_matching` | `/va-loan-help` | `va_eligibility` opens `/contact-lender`; measure the form arrival separately from a form start or accepted lead. |
| `blog_relocation_grant_terms` | `/how-it-works` | The terms section is the destination. This click records interest, not a grant application. |

The body event carries the originating article’s `content_slug`. The CTA ID identifies the section. Destination paths omit fragments and query strings. The eligibility button retains its historical ID. For weekly funnel reporting, count distinct visitor sessions with ordered click/destination-pageview pairs; exclude QA sessions.
