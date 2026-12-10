# Referral delivery admission

Install the reviewed referral-delivery package before using either switch. The single custom metadata record `Vpcs_Referral_Policy.Rollback_Admission` controls the policy assigned to new work. It has no regional dispatch, receipt enablement, permit, capture, named credential or scheduler settings.

| Selection | New partner work |
|---|---|
| Forward | SMS and reminder clocks use 06:00–20:00 in the referral destination. Email can hand off when due. |
| Rollback | SMS, email and reminder clocks use the existing daily 09:00–17:00 Pacific Salesforce Business Hours calendar. |

Both selections issue one introduction for a newly assigned agent, retain the assignment revision in portal links, serialize outstanding transport claims, and keep provider receipts and existing holds. A Lead or Opportunity keeps its first partner policy across switches. Old partner work uses the destination policy. An internal admin notification keeps its own recorded policy, independently of a later first partner assignment. A previously unassigned Lead carries an empty policy through conversion until its Opportunity acquires work. Credit an already accepted or reserved handoff to its original event throughout a transition.

Build the requested artifact in a new private file. The output contains one custom metadata member.

```sh
python3 salesforce/working-hours/rollback-admission/build.py rollback /private/tmp/referral-admit-pacific.zip
python3 salesforce/working-hours/rollback-admission/build.py forward /private/tmp/referral-admit-destination.zip
```

For a WebDev rehearsal, verify org ID and sandbox flag. Capture current dispatch, permits, time window and mailbox restrictions. The rehearsal owner fences dispatch, then installs the single chosen ZIP via Metadata API with `--single-package`. Read back the admission value and both independently managed dispatch flags before resuming. Restore the forward record through the other ZIP and reconcile both generations against the original queue, claim and receipt IDs. A failed calendar check must leave Pacific handoffs pending. Keep the compatible implementation installed through drainage of existing links, clocks and receipts.

This switch does not revert the hosted website. Its callback route and Salesforce receipt principal have an independent lifetime.
