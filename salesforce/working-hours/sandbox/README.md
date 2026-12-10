# WebDev working-hours overlays

Build these packages from a verified WebDev identity receipt, an explicit fresh WebDev Metadata API retrieval, and the reviewed working-hours Production source. Keep the outputs and approval files private. Candidate generation is local. The release operator owns validation, activation, and restoration in Salesforce.

The anonymous rehearsal launchers use the WebDev operator's existing object, field and record access. The operator needs visibility into the marked Lead, partner, Tasks and Forms, both private queue objects and their Event links, SMS evidence, capture receipts and native job records. Writes are limited to the authorized synthetic Lead and matching Task cleanup. Verify the necessary access with ordinary SOQL under the same identity before using aggregate counts as evidence. The separate visibility permission covers the added evidence fields and retains record sharing. [Salesforce anonymous Apex](https://developer.salesforce.com/docs/platform/apex-dev/references/apex-dev/apex-anonymous-block.html)

## Default capture

Run the generator with a fresh private output path.

```sh
python3 salesforce/working-hours/sandbox/prepare.py \
  --webdev-identity "$WEBDEV_IDENTITY_RECEIPT" --webdev-baseline "$WEBDEV_BASELINE" \
  capture --production-source salesforce/working-hours/metadata --output "$CAPTURE_SOURCE"
```

The candidate keeps the existing legacy reminder capture adapter, sets the Custom Metadata `Capture_Clock__c` value, and fails closed at the governed email boundary outside WebDev. Producer Flows and Workflow alerts use the WebDev baseline. An immediate customer email whose source alert had only the Tech CC keeps that source alert. The existing native-email containment still applies to those immediate actions during a controlled delivery window.

## Verify Quo access before CAPTCHA submissions

Before asking the operator to complete any website forms, run a GET-only credential check in the verified WebDev org. Keep System email only, ordinary capture mode, and both permit policies inactive throughout. Save the original OpenPhone metadata and arrange independent restoration of its binding and the exact temporary principal assignment.

1. Verify that the dedicated `VPCS_Webdev_Quo_Test.ControlledTest` principal has the `QuoWebdevRoutingApiKey` parameter and its `Authorization` custom header references that parameter. The Quo header uses the raw API key. Keep the encrypted value in Salesforce. [Quo authentication](https://www.quo.com/docs/mdx/api-reference/authentication)
2. Prepare the scoped WebDev `OpenPhone` binding with `allowMergeFieldsInHeader=true`, `generateAuthorizationHeader=false`, and the existing `https://api.openphone.com` endpoint. Validate its exact restoration package. Record the new Tech-only provider assignment ID with the independent recovery operator before applying the temporary binding. [Salesforce custom API-key headers](https://developer.salesforce.com/docs/platform/sf-connect-amazon-rds/guide/setup-SF.html)
3. Run `sf apex run --target-org vpcs-webdev --file salesforce/working-hours/sandbox/verify-provider-senders.apex`. Require HTTP 200 and a unique provider line ID for each regional sender. The script performs one phone-number lookup, logs only fixed error categories, and leaves transport and record state unchanged.
4. Restore the original binding and revoke the exact temporary grant independently. Read back both inactive permits, capture mode, ordinary Deliverability, the original binding and absence of the grant. Proceed with CAPTCHA submissions after the read-only sender proof and restoration both succeed. An HTTP 401 requires repair of the controlled WebDev authentication and a fresh successful GET.

On December 10, 2026, the controlled credential returned HTTP 401 with header formulas disabled. Enabling header formulas on the same WebDev binding returned HTTP 200 and both regional sender IDs with the existing encrypted key. Both live permit policies were inactive during that confirmation.

## Controlled transport packages

Omit `--approval` for an inactive package. Generate an active package only from the exact private slot manifest for the reviewed run. The SMS approval keeps the [routing slot format](../../outbound-capture/controlled-delivery/README.md). The email approval uses the same exact org, run marker, and UTC window. Each of its four distinct slots supplies `deliveryId`, `eventId`, `leadId`, `partnerId`, `actionName`, `eventKey`, `scenario`, `lastName`, and `submissionId` from the verified outbox and synthetic Lead. Use one slot per approved Lead and scenario. No package can authorize a live attempt outside the 30-minute window or the referral working hours.

```sh
python3 salesforce/working-hours/sandbox/prepare.py \
  --webdev-identity "$WEBDEV_IDENTITY_RECEIPT" --webdev-baseline "$WEBDEV_BASELINE" \
  sms --capture-source "$CAPTURE_SOURCE" --output "$SMS_OVERLAY" --restore "$SMS_RESTORE"

python3 salesforce/working-hours/sandbox/prepare-email.py \
  --webdev-identity "$WEBDEV_IDENTITY_RECEIPT" --webdev-baseline "$WEBDEV_BASELINE" \
  --capture-source "$CAPTURE_SOURCE" --output "$EMAIL_OVERLAY" --restore "$EMAIL_RESTORE"
```

SMS retains the committed reservation per queue row and performs approved provider calls before ordinary capture audit writes. The email overlay supports the initial Agent and Lender alerts and the two deferred admin copies for assigned Customer alerts. Each clone carries forward its WebDev template and the sole literal Tech address. The Flow requires a one-use in-transaction permit before any branch can send. Provider acceptance, inbox arrival, and sandbox capture are distinct results. Restore the corresponding capture package and verify the saved source and runtime containment after the run.

Run the offline generator tests with `python3 salesforce/working-hours/sandbox/test_prepare.py`.

## Native SMS recovery rehearsal

Use `rehearse-sms-backlog.apex` separately from the 500-email backlog. Deploy the temporary `WebdevWorkingHoursSmsBacklog` helper only to verified WebDev and remove it after reviewing the receipts. Confirm default outbound capture, System Email Only, and that both controlled-delivery policies are inactive. Use a fresh `wh-sms-…` capture label and a UTC expiration less than 24 hours away that allows recovery after the next 9 a.m. Pacific opening. The helper checks the exact WebDev identity, existing synthetic Agent and reserved fiction number. A failed check leaves the Account as found.

Run `PREFLIGHT` and `SEED` while the Pacific calendar is closed. Save the successful native SEED receipt and the exact producer job ID it returns. The producer enqueues its sole child before enrolling 11 SMS through the real status producer. The child must run at native stack depth two and verify the 11 linked unclaimed rows before opening.

Before opening, export the complete native job census for the exact sandbox closed window, using the prior 5 p.m. and next 9 a.m. Pacific times converted to UTC for that date. Use the explicit `vpcs-webdev` target with this SOQL after supplying the real UTC boundaries.

```sql
SELECT Id, ParentJobId, CreatedById, ApexClassId, ApexClass.Name, JobType, Status,
       NumberOfErrors, CreatedDate, CompletedDate
FROM AsyncApexJob
WHERE ApexClass.Name = 'WebdevWorkingHoursSmsBacklog' AND JobType = 'Queueable'
AND CreatedDate >= <prior-close-UTC> AND CreatedDate < <next-opening-UTC>
ORDER BY CreatedDate, Id
```

The complete census must contain exactly two successful jobs under the Tech operator. Use the original SEED ID for `producerId` and the separately observed sole companion for `childId`. When native Apex logging is available, save the producer's `VPCS_SMS_OCCUPIED_CHILD` line and reconcile both job IDs to the same census. In the November 29 WebDev run, both Queueable `ParentJobId` values were null. The seed receipt, complete job census, unchanged private one-child code path and completion of its native depth-two checks establish the correlation. The saved native job records supply no direct parent link. Any populated native relationship must agree with the seed. Preserve any difference or extra job and reconcile before proceeding. [Salesforce AsyncApexJob field reference](https://developer.salesforce.com/docs/platform/object-reference/references/standard-objects/object-asyncapexjob.html) · [Salesforce Queueable Apex](https://developer.salesforce.com/docs/platform/apex-dev/references/apex-dev/apex-queueing-jobs.html)

Let the existing schedule recover the rows at the next real opening. `VERIFY` checks 11 linked captured receipts, both regional senders, completed native worker claims of at most 10 rows, and a completed recovery batch. Run `CLEANUP` with the same exact job IDs and scope within that approved window to close only the 11 verified synthetic Leads and keep the receipts. Reconcile any partial run before starting another.

## Native overnight reminder clock rehearsal

Copy `rehearse-reminder-clock.apex` to the private operator directory. Use a fresh `wh-clock-…` capture label and a UTC expiration less than 24 hours away that extends past 11:30 a.m. Pacific the next morning. Confirm the deployed default capture source, both live-delivery permits inactive, System Email Only, and the ordinary email and SMS recovery schedules enabled. Set `verifiedCaptureSnapshot` only after checking those conditions. The identified WebDev Tech operator runs the script for setup, evidence, and cleanup. Use the rendered Lead notification control from the existing Colorado owner session for hold and release. Use the existing marked Agent account with its reserved fictional phone number and the exact Tech email. Both the Agent account and the synthetic Lead’s assigned email must match so the email channel is captured. If the owner session, control, or fixture is unavailable, leave the native hold rehearsal pending and preserve the existing access configuration.

| Checkpoint | Pacific time and expected evidence |
| --- | --- |
| `PREFLIGHT` | Before the seed. Verify the installed 16:30 → 09:30 arithmetic and existing reminder jobs. |
| `SEED` | 16:30–16:32. Insert two marked Colorado Leads through the existing trigger and Flow. Save the Lead IDs and confirm linked SMS queues exist with empty clocks before commit. |
| `HOLD` | At 16:53–16:55, once both initial receipts settle, hold the held fixture from the owner's Lead page with reason `WebDev clock rehearsal <runId>`. Run the checkpoint as Tech and record `frozenMsFromHold`. |
| `CLOSED` | After 17:00 and before 09:00. Confirm zero reminders enrolled, both counts zero, and the held clock’s recorded remainder. |
| `OPEN` | After 09:00 and before the original due. Confirm the control is active, the held fixture is paused, and neither reminder has enrolled. |
| `HELD_DUE` | As soon as the control's first reminder settles. Confirm the held fixture had no reminder after its original due. Check that the estimated resumed due leaves at least 16 minutes before the control's second due. |
| `RELEASE` | Immediately after `HELD_DUE`, resume the held fixture from the owner's Lead page. Run the checkpoint as Tech with `frozenMsFromHold` and record the returned UTC due in `resumedDueFromRelease`. |
| `VERIFY` | After the held fixture's first reminder settles. Require both events to match the recorded deadlines and preserve one count each. Review the exact reminder batch, linked worker job IDs and capture receipts. |
| `CLEANUP` | Run with the same values after verification and before a second reminder becomes due. Close only the two marked Leads and their matching intake tasks. Verify their terminal state, preserved receipts, and absence of pending fixture work. |

Use the observed first capture timestamp when comparing the next morning’s due. For example, 16:30:20 becomes 09:30:20. Existing reminder jobs run at quarter-hour boundaries, so the next native pickup in that example may follow the 09:45 job. Record the due time, event enrollment time, and capture time separately. An enqueue or capture delay does not alter the original due. Keep the run isolated and leave the normal jobs in charge of pickup. Capture advances the WebDev simulation clock without an actual provider handoff. Reconcile marked partial work before retrying. Do not arm a live permit for this rehearsal.

## Existing Agent Portal and internal hold verification

The earlier working-hours rehearsal excluded `agentLeadCard` and `agentNewLeads` from its Production package and restored WebDev to the retrieved baseline. The [referral delivery release](../../../docs/referral-delivery-release.md) includes both bundles to bind each response to its assigned Agent, referral and offer revision.

Use a marked fixture in the protected WebDev Agent Portal. Check the baseline New Leads card and payload for the assigned Agent. Verify that a missing or wrong-type Agent ID returns no Leads. Check that the card still redacts contact details before acceptance. Accept the marked referral while held or outside working hours and verify the persisted Lead Update Form, stage change and queued admin notice. Check the authorized regional owner's separate Lead page for notification status and eligibility time. Exercise hold and release there, including denial for a different regional owner.
