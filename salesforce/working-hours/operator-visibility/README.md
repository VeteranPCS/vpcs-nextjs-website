# Referral queue evidence

`VPCS_Referral_Hours_Visibility` is a separate additive permission set for the authorized audit operator. It adds read access to the private Event and Email objects, and read-only field access to evidence on those objects and the new Lead and SMS fields. Standard object access, existing field access, and record sharing still apply. The package grants no Apex access or permissions to edit or bypass sharing. Universally required fields follow Salesforce's object permissions. [Salesforce PermissionSet metadata](https://developer.salesforce.com/docs/platform/api-metadata/references/meta-types/metadata-permissionset.html)

The operator needs existing API read access to the CRM source facts, Business Hours, two regional dispatch bindings, queue job records, and reminder schedules. Keep the visibility package separate from the validated working-hours runtime snapshot. Confirm the read with ordinary REST SOQL under the intended operator, including `Lead.Referral_Held__c`, then verify that `Vpcs_Notification_Email__c.Payload__c` remains inaccessible to a principal with this permission set and no supplementary field grant. Report possible sharing restrictions if a known canary row is invisible. Any assignment or change to existing sharing requires the corresponding operator authorization.

Use an existing approved Salesforce CLI alias with the expected Organization ID and environment on every run. Create a mode-0700 directory outside the repository. The CLI writes one new mode-0600 JSON file and omits record data from the terminal. Set `--since` to the real start of the verification window in UTC within the past seven days. The scan includes all visible active linked rows and the visible recent linked results, up to 2,000 rows per channel. An incomplete or over-limit Salesforce result stops the audit.

```sh
node salesforce/working-hours/operator-visibility/audit-queue.mjs \
  --target-org "$VERIFIED_SF_ALIAS" --org-id "$VERIFIED_ORG_ID" --environment webdev \
  --since "$VERIFICATION_STARTED_UTC" --output "$PRIVATE_OPERATOR_DIR/queue-evidence.json"
```

The audit starts from unanswered Customer assignments, due Lead and Opportunity status requests, and persisted acceptance deadlines. It compares each expected channel to its exact event key, assignment generation, partner, source and action. An exact-key lookup includes older terminal rows outside the recent observation window. The channel report separately identifies missing contacts, missing rows, superseded snapshots, duplicates, manual holds, cancellations, uncertain outcomes and confirmed failures. Each entry identifies the regional owner. Only records visible to the operator can contribute evidence.

Email queue pickup uses elapsed time around the clock. SMS pickup uses the destination state's daily 06:00–20:00 window. The report flags sendable work more than ten minutes past eligibility and reports the next quarter-hour reminder producer separately. A provider receipt, a Salesforce email acceptance and an actual recipient arrival are separate evidence. The assignment adoption inventory records the exact source ID, owner, assignment, destination, status and version for each open assigned Customer record. An active account is a candidate for a proof-only update. A matching existing proof is preserved. An inactive agent without matching proof goes to regional owner review. Use the separately permitted, dispatch-paused `VpcsReferralHoursAdoption.adoptAssignments` action in batches of at most 20 expected snapshots after activation. Reconcile any changed record individually. The action leaves timers and notification receipts intact. An original missing-Lender routing Task at insert distinguishes a later lender selection from a missing intake introduction.

Each SMS row includes the last receipt-check time and a bounded readback result. A blank check time means no readback is recorded. Unrecognized result text is redacted.

The private file excludes addresses, phone numbers, source notes and message bodies.

For the pre-deployment comparison, pass `--legacy-schema`. This omits the new assignment, Opportunity hold and Quo receipt fields and reports candidate eligibility alongside the stored Pacific-calendar eligibility. Older records cannot identify a historical A → B → A assignment without an assignment-generation ledger. For normal post-deployment monitoring, omit that option.

For a daily status run, take a pre-run snapshot with `--daily-cycle YYYY-MM-DD` and `--daily-fire-at <verified UTC instant>`, then pass the saved report to the follow-up audit with `--baseline <private snapshot path>` and the same cycle and fire time. The pre-run snapshot retains the expected events when the Flow advances Next Contact before it creates the messages. A single post-run read cannot establish which future-dated records were due before that update. By default the audit reads the two named active native CronTriggers and derives the cycle in their recorded time zone. It compares each object against its own previous or next fire. For an older cycle, use the saved native fire evidence. Reconcile any interrupted, held, uncertain or failed attempt against its original record and receipt before considering recovery.

Exit `2` saves the private evidence and flags a missing, duplicate, unverified or superseded expected row, late sendable work, or a missed reminder producer tick. Exit `1` reports an audit error.

```sh
node --test salesforce/working-hours/operator-visibility/audit-queue.test.mjs
```

The assignment inventory includes `nativeAlertRecipient` for each open assigned record. It compares the native alert's stored recipient with the current agent Account. Only the comparison result is retained. Review missing or different values against the original assignment and receipts before making a record-specific correction.
