# Referral queue evidence

`VPCS_Referral_Hours_Visibility` is a separate additive permission set for the authorized audit operator. It adds read access to the private Event and Email objects, and read-only field access to evidence on those objects and the new Lead and SMS fields. Standard object access, existing field access, and record sharing still apply. The package grants no Apex access or permissions to edit or bypass sharing. Universally required fields follow Salesforce's object permissions. [Salesforce PermissionSet metadata](https://developer.salesforce.com/docs/platform/api-metadata/references/meta-types/metadata-permissionset.html)

The operator needs existing API read access to the CRM source facts, Business Hours, two regional dispatch bindings, queue job records, and reminder schedules. Keep the visibility package separate from the validated working-hours runtime snapshot. Confirm the read with ordinary REST SOQL under the intended operator, including `Lead.Referral_Held__c`, then verify that `Vpcs_Notification_Email__c.Payload__c` remains inaccessible to a principal with this permission set and no supplementary field grant. Report possible sharing restrictions if a known canary row is invisible. Any assignment or change to existing sharing requires the corresponding operator authorization.

Use an existing approved Salesforce CLI alias with the expected Organization ID and environment on every run. Create a mode-0700 directory outside the repository. The CLI writes one new mode-0600 JSON file and omits record data from the terminal. Set `--since` to the real start of the verification window in UTC within the past seven days. The scan includes all visible active linked rows and the visible recent linked results, up to 2,000 rows per channel. An incomplete or over-limit Salesforce result stops the audit.

```sh
node salesforce/working-hours/operator-visibility/audit-queue.mjs \
  --target-org "$VERIFIED_SF_ALIAS" --org-id "$VERIFIED_ORG_ID" --environment webdev \
  --since "$VERIFICATION_STARTED_UTC" --output "$PRIVATE_OPERATOR_DIR/queue-evidence.json"
```

The report separates queued time, effective eligibility, worker enqueue time confirmed by the native job receipt, last attempt, and provider or native acknowledgement. It keeps logical first capture separate from recipient delivery. It uses the stricter stored eligibility across the event and channel, with Pacific working time elapsed and a strict ten-minute threshold. A hold, stale source, closed hours, paused dispatch, terminal or uncertain state, or unavailable context is recorded under its own category. Related Form, Task, assignment, and partner details are checked in memory. The file excludes the queue payload, SMS body, phone numbers, addresses, and source notes. Attachment-dependent work appears as unverified because the native worker checks that evidence from its private payload. Calendar shape readback covers the saved weekday hours and zone. Keep the existing metadata verification of holiday assignments in the release record.

The separate reminder deadline section reads the persisted working-hours clock even when no reminder row is visible. It reports the configured producer cadence from the four existing schedule entries when they match the reviewed 15-minute pattern. Use those timestamps to distinguish a missed clock deadline from late queue pickup. This utility runs on demand. Exit `2` records overdue queue work or reminder deadlines after saving the evidence. Exit `1` records an audit error.

```sh
node --test salesforce/working-hours/operator-visibility/audit-queue.test.mjs
```
