// Copy this script to the private operator directory and set all three inputs.
// Execute Seed during closed Pacific hours only. Leave the ordinary recovery jobs active,
// keep System Email Only and the capture overlay in place, and wait for the next real opening.
// Run Verify after recovery settles, then Cleanup to close only this run's 200 synthetic Leads.
// Retain queue receipts. A partial run requires reconciliation before another Seed.
String action = 'PREFLIGHT';
String runId = '';
Datetime expiresAt = null;

Organization org = [SELECT Id, IsSandbox FROM Organization LIMIT 1];
Assert.areEqual('00Djg000000EK8YEAW', String.valueOf(org.Id), 'Use the verified WebDev target.');
Assert.isTrue(org.IsSandbox, 'A sandbox is required.');
Assert.isTrue(new Set<String>{ 'PREFLIGHT', 'SEED', 'VERIFY', 'CLEANUP' }.contains(action));
Assert.isTrue(String.isNotBlank(runId) && Pattern.matches('[A-Za-z0-9_-]{8,24}', runId),
    'Supply the approved unique capture run ID.');
Assert.areEqual(runId, Label.VPCS_Webdev_Capture_Run_Id, 'Match the active WebDev capture run.');
Assert.areEqual(WebdevOutboundCapture.Mode.Capture, WebdevOutboundCapture.mode(), 'Outbound capture is required.');
Assert.isTrue(expiresAt != null && System.now() < expiresAt && expiresAt <= System.now().addHours(24),
    'Supply the approved test expiration within the next 24 hours.');
Assert.isTrue(VpcsReferralPolicy.enabled(), 'Activate only the approved WebDev working-hours candidate.');
Assert.isTrue(VpcsReferralPolicy.captureClockEnabled(), 'The WebDev simulated-clock setting is required.');
Assert.isTrue(VpcsRegionalDispatchControl.enabled(), 'The bounded recovery window is inactive.');
VpcsReferralHours.Calendar calendar = VpcsReferralHours.current();
Assert.isNotNull(calendar, 'The installed referral calendar is required.');

Integer sourceCount = 200;
Integer eventCount = 500;
String fixturePrefix = 'VPCS Hours Backlog ' + runId + ' ';
String fixtureFilter = fixturePrefix + '%';
String companyMarker = 'VPCS WebDev Backlog ' + runId;
String eventKind = 'WH_EMAIL_BACKLOG_' + runId;
Datetime now = VpcsReferralHours.now();
List<Lead> fixtures = [
    SELECT Id, LastName, Company, Status, IsConverted, WebToLead__c, Agent__c, Lender__c,
           Referral_Initial_Handoff_At__c, Referral_Clock_Due_At__c
    FROM Lead WHERE LastName LIKE :fixtureFilter AND Company = :companyMarker
    ORDER BY LastName
];
Set<String> sourceIds = new Set<String>();
for (Lead fixture : fixtures) {
    sourceIds.add(String.valueOf(fixture.Id));
}
List<Vpcs_Notification_Email__c> work = [
    SELECT Id, Status__c, Captured_At__c, Released_At__c, Claim_Job_Id__c, Notification_Event__c,
           Notification_Event__r.First_Released_At__c, Notification_Event__r.First_Captured_At__c,
           Notification_Event__r.Original_Due_At__c, Notification_Event__r.Source_Record_Id__c
    FROM Vpcs_Notification_Email__c
    WHERE Notification_Event__r.Kind__c = :eventKind
];

if (action == 'PREFLIGHT' || action == 'SEED') {
    Assert.isTrue(fixtures.isEmpty() && work.isEmpty(), 'Reconcile the existing run before any new submission.');
    Assert.areEqual(0, [
        SELECT COUNT() FROM Vpcs_Notification_Email__c WHERE Status__c IN ('Pending', 'Processing')
    ], 'Reconcile other queued email before the isolated run.');
    Assert.areEqual(0, [
        SELECT COUNT() FROM SMS_Message_Queue__c WHERE Status__c IN ('New', 'Retry', 'Processing')
    ], 'Reconcile unrelated SMS before the isolated run.');
    Assert.isFalse(calendar.isWithin(now), 'Seed only outside the working window to test scheduled pickup.');
    Datetime opening = calendar.nextOpening(now);
    Assert.isTrue(opening != null && opening < expiresAt, 'The next opening must occur inside the approved run.');
    System.debug(LoggingLevel.WARN, 'VPCS backlog preflight passed. Next opening UTC ' + opening);
}
if (action == 'SEED') {
    Id customerType = Lead.SObjectType.getDescribe().getRecordTypeInfosByDeveloperName()
        .get('Customer').getRecordTypeId();
    List<Lead> records = new List<Lead>();
    for (Integer index = 0; index < sourceCount; index++) {
        records.add(new Lead(
            RecordTypeId = customerType,
            LastName = fixturePrefix + index,
            Company = companyMarker,
            Status = 'Prospect',
            WebToLead__c = false,
            Destination_State__c = Math.mod(index, 2) == 0 ? 'CO' : 'FL'
        ));
    }
    insert records;
    for (Integer offset = 0; offset < eventCount; offset += sourceCount) {
        List<VpcsNotificationEmail.Request> requests = new List<VpcsNotificationEmail.Request>();
        Integer requestCount = Math.min(sourceCount, eventCount - offset);
        for (Integer index = 0; index < requestCount; index++) {
            VpcsNotificationEmail.Request request = new VpcsNotificationEmail.Request();
            request.recordId = String.valueOf(records[index].Id);
            request.actionName = 'Lead.New_Lead_Alert_Unassigned_Customer';
            request.purpose = eventKind;
            request.eventKey = eventKind + ':' + (offset + index);
            request.recipientRole = 'ADMIN';
            request.dueAt = now;
            requests.add(request);
        }
        Integer queries = Limits.getQueries();
        Integer statements = Limits.getDmlStatements();
        Integer jobs = Limits.getQueueableJobs();
        List<VpcsNotificationEmail.Result> enqueued = VpcsNotificationEmail.enqueueRequests(requests);
        Assert.areEqual(requestCount, enqueued.size(), 'Match every bulk input to an output.');
        for (VpcsNotificationEmail.Result result : enqueued) {
            Assert.isTrue(result.queued);
        }
        Assert.isTrue(Limits.getQueries() - queries < 15, 'Outbox enrollment must use bulk queries.');
        Assert.isTrue(Limits.getDmlStatements() - statements <= 3, 'Outbox enrollment must use bulk DML.');
        Assert.areEqual(jobs, Limits.getQueueableJobs(), 'Closed-hours enrollment must leave pickup to recovery.');
        System.debug(LoggingLevel.WARN, 'VPCS bulk producer rows ' + requestCount +
            ', query delta ' + (Limits.getQueries() - queries) +
            ', DML delta ' + (Limits.getDmlStatements() - statements));
    }
    Assert.areEqual(eventCount, [
        SELECT COUNT() FROM Vpcs_Notification_Email__c
        WHERE Status__c = 'Pending' AND Claim_Job_Id__c = null AND Notification_Event__r.Kind__c = :eventKind
    ]);
    System.debug(LoggingLevel.WARN, 'VPCS backlog committed. Wait for the ordinary WebDev recovery schedule.');
}
if (action == 'VERIFY' || action == 'CLEANUP') {
    Assert.areEqual(sourceCount, fixtures.size(), 'Only the exact synthetic fixtures are eligible.');
    Assert.areEqual(eventCount, work.size(), 'Reconcile the exact logical backlog.');
    Map<Id, Integer> rowsByClaim = new Map<Id, Integer>();
    Set<Id> eventIds = new Set<Id>();
    Datetime earliestDue;
    for (Vpcs_Notification_Email__c item : work) {
        Assert.isTrue(sourceIds.contains(item.Notification_Event__r.Source_Record_Id__c));
        Assert.areEqual('Captured', item.Status__c);
        Assert.isNotNull(item.Captured_At__c);
        Assert.isTrue(calendar.isWithin(item.Captured_At__c));
        Assert.isNull(item.Released_At__c);
        Assert.isNull(item.Notification_Event__r.First_Released_At__c);
        Assert.areEqual(item.Captured_At__c, item.Notification_Event__r.First_Captured_At__c);
        Assert.isNotNull(item.Claim_Job_Id__c);
        Id claimId = (Id)item.Claim_Job_Id__c;
        Integer rowsInJob = rowsByClaim.containsKey(claimId) ? rowsByClaim.get(claimId) + 1 : 1;
        Assert.isTrue(rowsInJob <= 8, 'Each native claim is bounded to eight email rows.');
        rowsByClaim.put(claimId, rowsInJob);
        eventIds.add(item.Notification_Event__c);
        Datetime due = item.Notification_Event__r.Original_Due_At__c;
        Assert.isNotNull(due);
        Assert.isTrue(item.Captured_At__c >= due && item.Captured_At__c < expiresAt);
        if (earliestDue == null || due < earliestDue) {
            earliestDue = due;
        }
    }
    Assert.areEqual(eventCount, eventIds.size());
    Set<Id> claimIds = rowsByClaim.keySet();
    // 500 rows require at least 63 Queueables at the production recovery scope of eight.
    Assert.isTrue(claimIds.size() >= 63, 'Exercise the real bounded Queueable scopes.');
    Assert.areEqual(claimIds.size(), [
        SELECT COUNT() FROM AsyncApexJob
        WHERE Id IN :claimIds AND ApexClass.Name = 'VpcsNotificationEmail' AND JobType = 'Queueable'
          AND Status = 'Completed' AND NumberOfErrors = 0
    ]);
    Assert.isTrue(0 < [
        SELECT COUNT() FROM AsyncApexJob
        WHERE ApexClass.Name = 'VpcsNotificationEmailRecovery' AND JobType = 'BatchApex'
          AND Status = 'Completed' AND NumberOfErrors = 0 AND CreatedDate >= :earliestDue
    ], 'Evidence must include the actual recovery Batch Apex job.');
    for (Lead fixture : fixtures) {
        Assert.isFalse(fixture.WebToLead__c || fixture.IsConverted);
        Assert.isNull(fixture.Agent__c);
        Assert.isNull(fixture.Lender__c);
        Assert.isNull(fixture.Referral_Initial_Handoff_At__c);
        Assert.isNull(fixture.Referral_Clock_Due_At__c);
        Assert.isTrue(fixture.Status == 'Prospect' || fixture.Status == 'Closed: Duplicate');
    }
    System.debug(LoggingLevel.WARN, 'VPCS backlog verified: 500 captured receipts via ' + claimIds.size() + ' completed Queueables.');
    if (action == 'CLEANUP') {
        List<Lead> close = new List<Lead>();
        for (Lead fixture : fixtures) {
            if (fixture.Status == 'Prospect') {
                close.add(new Lead(Id = fixture.Id, Status = 'Closed: Duplicate'));
            }
        }
        if (!close.isEmpty()) {
            update close;
        }
        System.debug(LoggingLevel.WARN, 'VPCS WebDev synthetic Leads closed: ' + close.size());
    }
}
