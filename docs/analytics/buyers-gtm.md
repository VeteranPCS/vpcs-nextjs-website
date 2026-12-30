# Verify buyer journeys in PostHog and GA4

PostHog project 480186 owns the primary journey. Google Analytics 4 property 289589120 independently counts browser actions through Google Tag Manager (GTM). Website code alone cannot prove tag publication, destination receipt, consent or coverage. The consent connection, GTM workspace changes and live verification below are pending until separately confirmed.

## Enable only approved markets

Keep three decisions separate.

1. `NEXT_PUBLIC_BUYER_MARKETS` controls visible buyer routes. A list such as `alabama` covers that state. A shared guide requires both markets. The `national` setting covers the finder, standalone calculators and routes with no state. Use `all` only for a full rehearsal. Merged article copy and shared fixes can ship independently of the switch. Preserve the pilot and its comparisons.
2. New measurement also requires `NEXT_PUBLIC_VPCS_ANALYTICS_ENABLED=1`, `NEXT_PUBLIC_BUYER_MEASUREMENT_ENABLED=1`, a nonempty market setting and `NEXT_PUBLIC_BUYER_IDENTITY_ROLLOUT=sitewide`. Leave both new measurement switches unset outside isolated tests. The identity change affects the whole site, including pages outside the active list. Obtain approval for that scope separately and preserve the comparison period. Direct forms use a valid address-bar state first and the current selection otherwise. The two historical response events retain sitewide coverage subject to the permission check.
3. Require an explicit current grant for the new measurement. A valid browser ID, matching cookie and timestamp renew on eligible foreground visits. At 90 days of inactivity, on withdrawal or if proof is missing, the old identity cannot be reused. Only qualifying organic reads before dispatch and within the preceding 90 days of acceptance can receive return credit. The Google cookie duration does not establish PostHog identity or limit data retention.

Record the site revision, active markets, container version, analytics switches, consent policy version and activation times. Keep date ranges separate when any of these change. For significant public finder and directory changes, supply `VPCS_BUYER_ACTIVATIONS` at build time as a JSON map from exact public paths to verified UTC activation timestamps including milliseconds. Do not supply planned dates. Missing evidence omits that active HTML date. Article and Markdown dates remain tied to their actual sources.

**Consent owner.** Connect the site's approved consent manager directly to both providers. Set analytics storage to denied by default before tags run. On initialization before React hydration, expose `window.vpcsAnalyticsConsent` from the current analytics choice. Use only `'granted'` or `'denied'`. On a real change, update the value and dispatch `window.dispatchEvent(new Event('vpcs:analytics-consent'))`. Keep the SDK opt-out and Google's consent state synchronized independently. Never infer permission from SDK availability or set a blanket grant. Verify both providers stop on withdrawal, including automatic page views and existing legacy tags. Leave expanded buyer measurement and rolling identity disabled until that check passes.

Unknown consent excludes new buyer messages and return matching. During the expanded rollout, a recorded PostHog opt-out also blocks the backup. Under the existing policy a stored SDK veto by itself can still allow configuration requests, the legacy form visitor field and legacy Google actions. Explicit site denial prevents new app actions. If the PostHog API is missing or throws, an explicit existing grant can still support the GTM events. A blocked GTM request cannot prevent the primary event. Production host checks, storage checks and `NEXT_PUBLIC_VPCS_ANALYTICS_ENABLED=1` still apply. Protected Preview and the isolated development server do not include live GTM.

Before the PR 278 directory correction, loading both copies of footer navigation plus a roster could exhaust PostHog's event budget even with one agent and one lender. Mark historical directory readiness, form events and rapid journeys across a legacy directory as potentially incomplete. Record the website deployment time as a measurement change for all states, including states awaiting buyer activation. Check matched samples for ingestion warnings. Do not raise SDK limits or backfill missing events with GTM counts.

## Isolated test destinations

The separate test container `GTM-MLHWPVFS` version 2 targets GA4 property 571940804, stream 16651530331, measurement ID `G-7QMLBLG2LT`. Enhanced measurement is off. The exact origin is `https://127.0.0.1:3443`. Never install these identifiers on production or routine Preview. The test container requires a synthetic permission signal and analytics storage consent. It contains no PostHog project, ad tags or real intake.

- Run `node scripts/qa/buyer-delivery.mjs` for a network-blocked synthetic run with the application senders. Use `--inspect-qa` to load the published QA scripts and intercept collection locally. Only the explicit `--send-qa` option forwards matched synthetic events to the test stream. Do not combine counts across runs.
- Start with a fresh, isolated Chromium context. Set `send_page_view: false` **before loading GTM** as well as on the Google tag. Without the early default the test guard caught an extra non-debug page view. Never count both an automatic and a manual view. The fixture tests a single committed view and 25 actions. Changing the path to check each payload does not exercise a full navigation lifecycle. Verify actual hard loads, client navigation, history and withdrawal separately before live activation.
- The fixture runs the application event senders, replays only sanitized messages, checks each event's exact path and fields after decoding Google batches, and rejects non-debug events and duplicate deliveries. It uses a synthetic consent grant, a missing PostHog SDK and no forms. Playwright buyer tests separately exercise the rendered app with mock intake and intercepted providers. Require DebugView and processed reports in addition to transport results.
- Rebuild an import only for the QA container with `node scripts/qa/buyer-container.mjs /path/to/qa.json`. Never import this file into the live container. Production needs its own reviewed hostname checks, consent binding, single route owner, clean locations and referrers, and removal of test signals and debug mode.
- A separate PostHog QA project is required for provider tests. Until capacity is available, keep all PostHog browser and server tests intercepted. Do not substitute the production project. Treat chat analytics, legacy tags and operational server receipts as separate consent review items. Never claim sitewide withdrawal coverage from buyer tests alone.

## Maxwell and regional same-session checks

The regular browser suite omits this matrix unless the fixture is selected. Configure both shells identically for each case. Start the mock with `npm run test:e2e:server` in one shell and run `node_modules/.bin/playwright test e2e/maxwell-referrals.spec.ts --project=desktop --project=phone --workers=3` in the other. Restart the mock after changing switches.

```sh
export E2E_BASE_URL=http://127.0.0.1:3212 E2E_LEAD_DRY_RUN=1 E2E_POSTHOG_LOCAL_CAPTURE=1
export E2E_BUYER_MARKETS=0 E2E_MAXWELL_ROSTER=1
```

Use `0` for the current reader, `alabama` for the directory panel under current rules and `1` for all markets with a synthetic test grant. Set `E2E_MAXWELL_ROSTER=0` to check an empty directory. The tests intercept both providers, never submit a form and attach category-level event traces with synthetic identifiers scoped to one test. Test denial separately from an unavailable provider. No environment setting here belongs in a hosted deployment.

To exercise standard measurement on all six markets, replace the `E2E_BUYER_MARKETS` value in both shells with `alabama,florida,georgia,indiana,louisiana,nebraska`. Keep `E2E_BUYER_MEASUREMENT=0`. For every article, state, role and choice, use the full roster and run this against the mock server.

```sh
E2E_REFERRAL_EXHAUSTIVE=1 node_modules/.bin/playwright test e2e/maxwell-referrals.spec.ts --project=desktop --workers=2 -g Regional
```

The sparse fixture keeps a Florida lender and no Florida agent. Browser tests inspect intercepted PostHog payloads and the data layer. CI also runs each state's representative journey on Chromium, Firefox and WebKit at three widths. Verify provider receipts separately after release.

Match the next article, directory and form activations by session, browser tab, canonical path and view. Confirm one deliberate choice and match the role, `destination_state` and `target_type` against `form_ready`. This establishes a category match, not the identity of a professional. Separate missing clicks, direct links and role switches. The two `directory_ready` events describe roster availability. Only `directory_section_visible` demonstrates a visible heading. Under standard eligibility only observed v2 clicks with matching article, route, role, placement and destination qualify on the six markets. Panel impressions and section visibility retain the separate grant requirement. Navigation works even when analytics is unavailable.

## Container handoff

1. Inventory the published Google tag, consent settings, page view triggers, automatic form events and existing conversion tags. Verify the destination property. Keep one page view per committed route, including browser history. Ignore hash jumps and tracking parameter changes. Exclude personal data, URL queries and fragments from page location and referrer at tag configuration level, including automatic events. Remove automatic form capture if it duplicates manual reporting. Verify these decisions in the outgoing requests.
2. Use native **Version 2** data layer variables for the 21 allowed `buyer.<field>` paths. Each buyer push includes `_clear: true` to replace the previous nested values. Check a named contact followed by an unrelated article for stale parameters. Require measurement version 2 and the native JavaScript variable `vpcsAnalyticsConsent` equal to `granted` in addition to the Google analytics storage check. The local QA generator uses the same native field mappings with its own test permission gate. The already published QA version 2 uses older Custom JavaScript extractors and cannot establish compatibility with production CSP.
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
| Forms | Map partner_type, failure_stage and outcome. At readiness and first input, use the existing destination_state and target_type parameters for validated link context. Deliberate input starts a form. Recovery reads are excluded. Successful browser responses use conversion_contact_agent or conversion_contact_lender with state and partner_type. Keep them separate from PostHog server receipts. |

Register low-cardinality event dimensions needed in GA4 reporting. Keep high-cardinality revision and full path fields for diagnostics. Test the actual reporting queries. Use the new calculator series independently of historical calculator tags. The VA calculator counts the first valid user adjustment after 500 ms of stability. Embedded calculator results use resource_action. The existing BAH success tag keeps its name and omits ZIP and pay grade. Contact success messages omit the professional ID. Audit dependencies on the removed parameters before launch.

## Independent acceptance evidence

In all states the directory observer excludes header and footer links from availability, renders and exposures. Navigation clicks still use their existing handlers. A named card link or related guide counts as rendered when it first intersects the viewport or is activated, whichever comes first. Other directory controls count at mount. Use `directory_ready` for the availability denominator and `cta_visible` for actual exposure (at least half visible for one continuous second). Compare like layouts and split raw render and exposure rates at deployment. The directory change does not enable expanded buyer tracking or identity.

On articles, links to other articles, named contacts and tracked resources also count as rendered at first intersection or activation. Directory and generic contact offers still count at mount. Split article render and exposure rates at deployment across all markets. Earlier rapid sequences of guide visits may have exhausted the PostHog event budget before the second form.

- Run the analytics suite, BAH interaction tests and both customer form callback suites. Use local mock transports and intercept all provider requests before browser startup. Only a local harness may supply synthetic consent. Verify a denied visit, a grant, withdrawal, unavailable storage, provider failures in both directions, both providers blocked, retries, duplicate mounts and two tabs.
- Test Maxwell, a border market and an empty directory on phones and desktop. Trace agent and lender choices through visible section, generic or named contact, matching form, failed input, retry and accepted response. Inspect private identifiers only in controlled page state. Save redacted evidence. Never submit production test leads.
- In GTM Preview verify trigger counts, parameter values, consent and event order. Check GA4 DebugView and reporting independently of PostHog ingestion. Use a separate test destination for synthetic conversions. Reconcile actual production successes in aggregate once available. Mark each unverified outcome pending.
- Require `buyer_consent=true` on the earlier PostHog article activation and the matched dispatched form attempt. Join the existing server receipt by browser, form, view, instance and attempt within 24 hours, and deduplicate by submission. Keep the raw receipt series and historical attribution. A client consent flag never decides routing or submission. Apply verified coverage and consent history to same-browser 30, 60 and 90 day windows. Leave these measures and server acceptance unavailable during GA4 fallback. Do not send browser, visitor, professional, attempt, submission or CRM identifiers to Google.
- If a release regresses, roll back the matching GTM version and disable affected markets by reviewed rebuild. Preserve historical observations and document the interruption.

## Release checks from the integrated review

- The review draft removes the monetary fields on bonus tags 59 and 61. Check both with stale home and bonus amounts in the data layer before activation. The names stay stable. They omit the purchase amount, estimated bonus and charity amounts. The resources page now reports the same buyer calculator completion and agent link on the national rollout. Use one conversion owner per action.
- The state hero area dropdown records a selection under resource_action, placement state_hero. No area text is sent. The public installation ID muscatatuck and the failure stage server_submission must survive the parameter filter.
- Test a missing grant, an explicit denial, a grant after denial and a revocation. Custom buyer controls require a current grant. The existing SDK may still collect historical traffic under the previous rules when the site has no consent integration. The application does not substitute for consent management, stop all third-party tags, or revoke an SDK's stored consent. Verify these with the consent owner before any live activation.

## Google measurement changes reviewed December 29, 2026

**Account changes already active.** The GA4 web stream now redacts email and 30 named query parameters. Automatic site search, outbound link and file tracking are off. The previous GA4 rule generated `bah_calculator_use` from ordinary page views. It now requires the unused `vpcs_retired_bah_source` event. Never emit that name. The calculator's own success event is still the source of the count. Treat earlier BAH totals as unreliable. No historical data was rewritten.

**Tracking boundaries.** The browser loads GTM only on the two production origins when current policy permits it. The site retains legacy behavior when no signal is available and the new identity is off. Expanded measurement requires a current grant. An explicit SDK veto during rollout blocks Google events including BAH. Withdrawal suppresses new app events and sets the GA4 opt-out flag. Check automatic events already in the vendor queue and any separate advertising or other tags independently. Avoid interpreting withdrawal as a guarantee that previously queued requests were cancelled.

**Contact attribution.** Use `conversion_contact_agent` and `conversion_contact_lender` for accepted browser responses. Do not add older `submit_agent_contact_form`, `submit_lender_contact_form`, generic contact events or server receipts to these totals. Reject ambiguous routing parameters before generating a buyer attempt. The CRM form URL carries the normalized state, optional verified partner ID and server submission marker. Reviewed campaign labels travel separately.

**Market rehearsal.** Run the isolated fixture with `E2E_BUYER_MARKETS=0` and again with `E2E_BUYER_MARKETS=alabama` for `e2e/buyer-release.spec.ts`. The nine revised guides and the temporary housing link change on website deployment. The two narrow-screen table fixes work with the default reader. Activating Alabama changes 14 article readers and one directory. Keep paired-state guides, national controls and identity on their separate gates. Record actual exposure timestamps for each scope.

**Release order matters.** The existing Google container remains on version 17. Workspace 19 is a review draft. Keep the new buyer identity and measurement flags off. These website changes affect the existing Google stream independently of those flags.

1. After separate website approval, deploy the site sender first. Verify the deployed revision and a clean committed-view message on a fresh visit via both hostnames before changing GTM or GA4. If either host serves stale website code, hold the Google changes. An old bundle loaded with the draft and history off produced zero of seven expected views. It queues clean defaults and `send_page_view: false` before GTM. With version 17 the existing explicit page-load tag and GA4 history listener still operate. This interim state can count query changes and expose URL details. Keep it brief.
2. Rehearse the exact saved container with a controlled browser and blocked external collection before the release window. Repeat if the workspace or website sender changes. Confirm the production CSP, hostname and permission checks, including missing permission, withdrawal and regrant. In particular check that the native JavaScript variable reads the current grant. Never weaken CSP to support Custom JavaScript variables. Preview deployments omit production tags.
3. Coordinate the approved publication of the draft with turning off **Page changes based on browser history events** in GA4. Check propagation of both changes. Disable history only at this handoff. With version 17 alone that switch loses client navigations. With both sources active the same route can count twice. Avoid comparing traffic over this transition.
4. Verify one view for a new document, public route changes, back, forward and a restored document. Require zero extra views on a query, fragment, remount or redirect hop. Google tag 4 disables automatic load views. Tag 5 listens only for `vpcs_google_view` on the production hosts. It reads three flat Version 1 variables for the clean location, referrer and title. The browser keeps the real URL for navigation. Only registered public paths count. The initial external referrer is limited to its origin. Verify referrers and page titles on both contact paths, including separate Google conversion requests.
5. Check zero BAH events on page load, edits, invalid input and failed requests. Require one per successful calculation. Tag 46 has no event settings variable. Count `vpcs_outbound_click` and `vpcs_file_download` separately from the earlier automatic series. The replacement reports anchor activations without destination, text or filename. An external PDF qualifies for both counts. Neither establishes download completion or a new lead. These series have a gap until cutover. The accepted guide request still has its own event.
6. Verify the manual campaign fields below on the first eligible view. Confirm GA4 session attribution after reporting lag, including short pages where an automatic scroll may precede hydration. Google Ads can independently extract a click identifier. Check those tags separately.
7. Verify provider receipts, event parameters and reporting with the release times recorded. In isolated replay a seven-view sequence generated nine views under the old setup, eight with the website alone, fourteen with both history and the new trigger, and seven with the coordinated changes. Those tests cannot establish historical duplicate rates or live ingestion.

Already-open tabs can retain the previous tracking behavior until their next full navigation. Check fresh and existing sessions separately and exclude mixed-version intervals from performance comparisons. For a full rollback restore version 17 and its matching history setting together before removing the site sender. Keep GA4 redaction and the retired BAH and thank-you rules. A full rollback restores the prior duplicate counts and URL exposure risk. For content-only problems, keep the coordinated tracking settings together. Check initial and client views again, and record the time and limitations of the fallback.

## Campaign links

For a new campaign, use a public page slug or add the reviewed label to the [registry](../../lib/analytics/campaign.ts) before distributing links. Use short, stable lowercase labels shared across recipients. Add a positive fixture and a rejected value to the [campaign tests](../../lib/analytics/__tests__/campaign.test.ts). No GTM query variable, new event or custom dimension is required.

| Landing key | [Google field](https://developers.google.com/analytics/devguides/collection/ga4/reference/config#campaign_source) | Example |
|---|---|---|
| `utm_source` | `campaign_source` | google |
| `utm_medium` | `campaign_medium` | cpc |
| `utm_campaign` | `campaign_name` | pcs-guide |
| `utm_id` | `campaign_id` | pcs-2026 |
| `utm_content` | `campaign_content` | hero |
| `utm_term` | `campaign_term` | va-loan |

The sender snapshots eligible labels on a new landing with an external or absent referrer. It queues a [Google set command](https://developers.google.com/tag-platform/gtagjs/reference#set) immediately before the first matching committed view and clears those fields immediately afterward. The real URL stays available to routing and forms. Page locations, titles and referrers stay free of query strings. Never reconstruct the URL or parse it in a second tag. Omit unknown and repeated values independently. Verify that later events, history changes, restored tabs and internal links do not restate the campaign.

For PostHog and lead attribution see [Attribution Snapshots](telemetry-taxonomy.md#attribution-snapshots). Verify these separately from the Google transport. Version 17 alone lacks the committed-view trigger and can still collect URL parameters through browser history.

## Regional referrals using the existing Maxwell tag

With expanded buyer measurement off, the four original Maxwell articles and [reviewed articles](../../lib/blog/referral-markets.json) in enabled markets can emit `vpcs_maxwell_referral` on the same eligibility rules as their existing client actions. Both the website Google check and client measurement must pass, with cookies available. An unset site signal can qualify under the current standard rules. This does not create a grant. Site denial, Google opt-out, SDK opt-out or unavailable client measurement suppress the messages. The independent GTM tag requires analytics storage and checks the site veto again. Never change consent defaults or activate the identity rollout for this report.

The native GA4 event tag maps `maxwell.action` to five existing names with a `vpcs_` prefix. Use `blog_slug` to group guides, `cta_position` for placement, `partner_type` for agent or lender and `target_type` for directory, general contact or named contact. Count a directory visit once per session or view. Each roster emits its own `directory_ready`. Distinguish the first click from the directory choice using the source path. Match the selected role and target to `form_ready` and `form_input_started`. Keep direct shortcuts, role switches and new-tab clicks separate. The legacy footer click overlaps and must never be added to the referral click count. A first input is not a submission.

Only approved routes and categories leave the browser. The referral lasts within one document and expires after 30 minutes without a matching action. A reset, page hide, departure from the expected route or withdrawal clears it. No referral identifiers, raw URLs or form data are sent. Google uses its existing native sessions. Use aggregate reporting only. PostHog remains authoritative for strict session, tab and form-instance matching. When expanded measurement is enabled its grant-gated sender owns delivery exclusively.

### Six-market activation and rollback

1. The protected `codex/buyers-six-markets` webdev Preview exercises all six markets with hosted analytics off. Keep the production consent rules, identity, expanded measurement and national navigation settings unchanged.
2. For a coordinated release, `node scripts/qa/referral-filters.mjs` generates only the three case-sensitive filter replacements for existing trigger 108. Version 19 only accepts the original four guides. Before enabling the markets, confirm the saved filter values round-trip exactly, test the saved container against valid and denied examples and publish only with authorization. Keep the existing tag, actions, schema, allowlisted parameters and GA4 definitions. No new event, variable or dimension per market is needed.
3. Use `NEXT_PUBLIC_BUYER_MARKETS=alabama,florida,georgia,indiana,louisiana,nebraska` for the production build when approved. The three shared Fort Benning guides require both states. Their subject starts as Georgia. A referral follows the chosen property state. PostHog uses the existing `destination_state` and GA4 uses `state_slug` from the click onward. Verify both choices, both roles, named and general contacts, legacy Maxwell, out-of-scope routes and opt-outs. Confirm receipts in both providers separately. Do not submit a lead.
4. To roll back this expansion, restore the prior market list and rebuild. Restore only the three prior trigger conditions, verify original Maxwell and check both providers. Revert the corresponding article changes separately if needed.

For a complete referral shutdown pause only the Maxwell tag or revert the website change. Verify the baseline page view and legacy footer event separately. Keep the Google Analytics disclosure in the footer while the site uses GA4.
