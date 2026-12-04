// Copy into the private operator directory and set the approved inputs. See sandbox/README.md.
String action = 'PREFLIGHT';
String runId = '';
Datetime expiresAt = null;
Boolean verifiedCaptureSnapshot = false;
Long frozenMsFromHold = null;
Datetime resumedDueFromRelease = null;

Id tech = '0054x000008x6NqAAI';
Id agentId = '001jg000000V70UAAS';
String zone = 'America/Los_Angeles';
String markedCompany = '[VPCS WEBDEV TEST] ' + runId;
String controlName = runId + '-control';
String heldName = runId + '-held';
String holdReason = 'WebDev clock rehearsal ' + runId;
String openStatus = 'New:_Not_Contacted';

Organization org = [SELECT Id, IsSandbox FROM Organization LIMIT 1];
Assert.isTrue(org.Id == (Id)'00Djg000000EK8YEAW' && org.IsSandbox, 'Only the verified WebDev sandbox may run this rehearsal.');
Assert.isTrue(new Set<String>{'PREFLIGHT', 'SEED', 'HOLD', 'CLOSED', 'OPEN', 'HELD_DUE', 'RELEASE', 'VERIFY', 'CLEANUP'}.contains(action));
Assert.isTrue(runId != null && Pattern.matches('wh-clock-[A-Za-z0-9-]{4,16}', runId));
Assert.areEqual(runId, Label.VPCS_Webdev_Capture_Run_Id, 'Match the active capture marker.');
Assert.isTrue(verifiedCaptureSnapshot, 'Verify default capture source, both inactive permits and System Email Only first.');
Assert.areEqual(WebdevOutboundCapture.Mode.Capture, WebdevOutboundCapture.mode());
Assert.areEqual(WebdevOutboundCapture.Mode.Capture, WebdevOutboundCapture.messagingMode());
Datetime now = System.now();
Assert.isTrue(expiresAt != null && expiresAt > now && expiresAt <= now.addHours(24));
WebdevControlledSms.DeliveryWindow permit = WebdevControlledSmsPolicy.window();
Assert.isTrue(permit == null || (permit.expiresAt != null && permit.expiresAt <= now), 'Remove active and upcoming SMS permits.');
Assert.isTrue(VpcsReferralPolicy.enabled() && VpcsReferralPolicy.captureClockEnabled() && VpcsRegionalDispatchControl.enabled());
Datetime dispatcherNow = VpcsReferralHours.now();
Assert.isTrue(dispatcherNow >= now && dispatcherNow <= now.addSeconds(1), 'Use the real clock.');
VpcsReferralHours.Calendar calendar = VpcsReferralHours.current();
Assert.isNotNull(calendar, 'The installed referral calendar is required.');

VpcsCustomerRouting.Route route = VpcsCustomerRouting.forLead(new Lead(Destination_State__c = 'CO'));
Assert.isTrue(route.known && route.binding != null && route.binding.notificationEmail == 'tech@veteranpcs.com' &&
    route.portalLink(agentId) != null && route.sender() != null, 'Verify the Colorado sandbox binding.');
Id regionalOwner = route.binding.ownerId;
Assert.areEqual(tech, UserInfo.getUserId(), 'Use the identified WebDev Tech operator for these evidence checks.');
Account agent = [SELECT Name, IsPersonAccount, RecordType.DeveloperName, PersonMobilePhone, Phone, PersonEmail
    FROM Account WHERE Id = :agentId];
Assert.isTrue(agent.IsPersonAccount && agent.RecordType.DeveloperName == 'PersonAccountAgent' &&
    agent.Name.startsWith('[VPCS WEBDEV TEST] webdev-initial-20261125'));
String fictionPhone = VpcsRegionalSms.phone(agent.PersonMobilePhone, agent.Phone);
Assert.isTrue(fictionPhone != null && Pattern.matches('^\\+1[2-9][0-9]{2}55501[0-9]{2}$', fictionPhone));
Assert.areEqual('tech@veteranpcs.com', agent.PersonEmail, 'This rehearsal expects the assigned Agent email to capture.');

Set<String> exactNames = new Set<String>{controlName, heldName};
List<Lead> leads = [
    SELECT Id, RecordTypeId, IsConverted, OwnerId, Agent__c, Lender__c, Status, WebToLead__c,
           Destination_State__c, LastName, Email, Phone, MobilePhone, Agent_Email__c,
           LastModifiedDate, LastModifiedById,
           Referral_Initial_Handoff_At__c, Referral_Clock_Adopted_At__c, Referral_Clock_Due_At__c,
           Referral_Held__c, Referral_Held_At__c, Referral_Hold_Reason__c, Referral_Clock_Issue__c,
           Referral_Clock_Remaining_Ms__c, Last_Speed_To_Lead_Reminder__c, Speed_To_Lead_Reminder_Count__c
    FROM Lead WHERE Company = :markedCompany AND LastName IN :exactNames LIMIT 3
];
Id customerType = Lead.SObjectType.getDescribe().getRecordTypeInfosByDeveloperName().get('Customer').getRecordTypeId();

if (action == 'PREFLIGHT' || action == 'SEED') {
    Assert.isTrue(leads.isEmpty(), 'Reconcile the existing run before creating fixtures.');
    Assert.areEqual(0, [SELECT COUNT() FROM Webdev_Outbound_Capture__c WHERE Run_Id__c = :runId]);
    Assert.areEqual(0, [SELECT COUNT() FROM SMS_Message_Queue__c WHERE Status__c IN ('New', 'Retry', 'Processing')]);
    Assert.areEqual(0, [SELECT COUNT() FROM Vpcs_Notification_Email__c WHERE Status__c IN ('Pending', 'Processing')]);
    Date pacificToday = Date.valueOf(now.format('yyyy-MM-dd', zone));
    Datetime beforeOpening = Datetime.newInstanceGmt(pacificToday, Time.newInstance(12, 0, 0, 0));
    Datetime exampleStart = calendar.nextOpening(beforeOpening).addHours(7).addMinutes(30);
    Assert.areEqual('16:30:00', exampleStart.format('HH:mm:ss', zone));
    Datetime exampleDue = calendar.addWorking(exampleStart, 3600000L);
    Assert.areEqual('09:30:00', exampleDue.format('HH:mm:ss', zone));
    Assert.isTrue(exampleDue.addHours(2) < expiresAt, 'Allow time the next morning for both ordinary scheduler pickups.');
    Assert.areEqual(4, [SELECT COUNT() FROM CronTrigger WHERE CronJobDetail.Name IN (
        'Speed-to-Lead Reminder 0 (AgentPortalReminderScheduler)', 'Speed-to-Lead Reminder 15 (AgentPortalReminderScheduler)',
        'Speed-to-Lead Reminder 30 (AgentPortalReminderScheduler)', 'Speed-to-Lead Reminder 45 (AgentPortalReminderScheduler)'
    ) AND State IN ('WAITING', 'ACQUIRED')], 'Verify the existing quarter-hour reminder schedules.');
    if (action == 'SEED') {
        Assert.isTrue(now >= exampleStart && now < exampleStart.addMinutes(2), 'Seed at 16:30 Pacific.');
        for (String lastName : exactNames) {
            leads.add(new Lead(RecordTypeId = customerType, FirstName = 'Synthetic', LastName = lastName,
                Company = markedCompany, Email = 'tech@veteranpcs.com', Agent_Email__c = 'tech@veteranpcs.com',
                Status = openStatus, WebToLead__c = true,
                Destination_State__c = 'CO', Agent__c = agentId));
        }
        insert leads;
        Set<Id> newIds = new Map<Id, Lead>(leads).keySet();
        Assert.areEqual(2, [SELECT COUNT() FROM Lead WHERE Id IN :newIds AND OwnerId = :regionalOwner
            AND Agent__c = :agentId AND Agent_Email__c = 'tech@veteranpcs.com'
            AND Referral_Initial_Handoff_At__c = null AND Referral_Clock_Due_At__c = null]);
        Assert.areEqual(2, [SELECT COUNT() FROM SMS_Message_Queue__c WHERE Related_Lead__c IN :newIds AND
            Notification_Event__r.Kind__c = 'INITIAL_AGENT' AND Status__c IN ('New', 'Processing')]);
        for (Lead row : leads) {
            System.debug(LoggingLevel.WARN, 'VPCS clock fixture ' + row.LastName + ' Lead ID ' + row.Id);
        }
    }
} else {
    Assert.areEqual(2, leads.size(), 'Exactly two distinct marked fixtures are required.');
    Assert.areEqual(2, new Map<Id, Lead>(leads).size());
    Map<String, Lead> byName = new Map<String, Lead>();
    Set<String> sourceIds = new Set<String>();
    for (Lead row : leads) {
        Assert.isFalse(byName.containsKey(row.LastName));
        Assert.isTrue(row.RecordTypeId == customerType && !row.IsConverted && row.WebToLead__c &&
            row.OwnerId == regionalOwner && row.Agent__c == agentId && row.Lender__c == null &&
            row.Status == openStatus && row.Destination_State__c == 'CO' && row.Email == 'tech@veteranpcs.com' &&
            String.isBlank(row.Phone) && String.isBlank(row.MobilePhone) &&
            row.Agent_Email__c == 'tech@veteranpcs.com');
        Assert.isNull(row.Referral_Clock_Adopted_At__c);
        Assert.isTrue(String.isBlank(row.Referral_Clock_Issue__c));
        byName.put(row.LastName, row);
        sourceIds.add(String.valueOf(row.Id));
    }
    Map<Id, Vpcs_Notification_Event__c> initialByLead = new Map<Id, Vpcs_Notification_Event__c>();
    Map<Id, Vpcs_Notification_Event__c> reminderByLead = new Map<Id, Vpcs_Notification_Event__c>();
    Set<Id> eventIds = new Set<Id>();
    for (Vpcs_Notification_Event__c event : [
        SELECT Id, CreatedDate, Event_Key__c, Source_Record_Id__c, Partner_Record_Id__c, Kind__c, Original_Due_At__c,
               First_Captured_At__c, First_Released_At__c, Simulated__c, Reconciliation_Required__c
        FROM Vpcs_Notification_Event__c WHERE Source_Record_Id__c IN :sourceIds
        AND Kind__c IN ('INITIAL_AGENT', 'PORTAL_REMINDER') LIMIT 5
    ]) {
        Id sourceId = (Id)event.Source_Record_Id__c;
        Assert.areEqual(String.valueOf(agentId), event.Partner_Record_Id__c);
        Assert.isNull(event.First_Released_At__c);
        Assert.isTrue(event.Simulated__c && !event.Reconciliation_Required__c && event.First_Captured_At__c != null &&
            calendar.isWithin(event.First_Captured_At__c), 'Require settled capture evidence for each observed clock event.');
        Map<Id, Vpcs_Notification_Event__c> target = event.Kind__c == 'INITIAL_AGENT' ? initialByLead : reminderByLead;
        Assert.isFalse(target.containsKey(sourceId), 'No duplicate logical referral or reminder is allowed.');
        target.put(sourceId, event);
        eventIds.add(event.Id);
    }
    Set<Id> capturedSmsEvents = new Set<Id>();
    Set<Id> claimIds = new Set<Id>();
    for (SMS_Message_Queue__c sms : [
        SELECT Notification_Event__c, Related_Lead__c, Related_Partner__c, From_Phone_Number__c, To_Phone_Number__c,
               Status__c, Message_Id__c, Sent_At__c, Success__c, Claim_Job_Id__c, Provider_Status__c
        FROM SMS_Message_Queue__c WHERE Notification_Event__c IN :eventIds LIMIT 5
    ]) {
        Assert.isTrue(capturedSmsEvents.add(sms.Notification_Event__c));
        Assert.isTrue(sms.Related_Partner__c == agentId && sms.From_Phone_Number__c == route.sender() &&
            sms.To_Phone_Number__c == fictionPhone && sms.Status__c == 'Captured' && !sms.Success__c &&
            sms.Sent_At__c == null && String.isBlank(sms.Message_Id__c) && String.isBlank(sms.Provider_Status__c) &&
            sms.Claim_Job_Id__c != null);
        claimIds.add((Id)sms.Claim_Job_Id__c);
    }
    Assert.areEqual(eventIds, capturedSmsEvents);
    Set<Id> capturedEmailEvents = new Set<Id>();
    for (Vpcs_Notification_Email__c email : [
        SELECT Notification_Event__c, Status__c, Captured_At__c, Released_At__c FROM Vpcs_Notification_Email__c
        WHERE Notification_Event__c IN :eventIds
    ]) {
        Assert.isTrue(capturedEmailEvents.add(email.Notification_Event__c));
        Assert.isTrue(email.Status__c == 'Captured' && email.Captured_At__c != null &&
            calendar.isWithin(email.Captured_At__c) && email.Released_At__c == null);
    }
    Assert.areEqual(eventIds, capturedEmailEvents, 'Require one captured Agent email per logical event.');
    Assert.areEqual(claimIds.size(), [SELECT COUNT() FROM AsyncApexJob WHERE Id IN :claimIds AND
        ApexClass.Name = 'VpcsRegionalSmsWorker' AND Status = 'Completed' AND NumberOfErrors = 0]);

    Lead control = byName.get(controlName);
    Lead held = byName.get(heldName);
    Map<Id, Datetime> initialDues = new Map<Id, Datetime>();
    for (Lead row : leads) {
        Assert.isNotNull(initialByLead.get(row.Id));
        Datetime handoff = initialByLead.get(row.Id).First_Captured_At__c;
        String initialTime = handoff.format('HH:mm:ss', zone);
        Assert.isTrue(initialTime.compareTo('16:30:00') >= 0 && initialTime.compareTo('16:35:00') < 0,
            'Reconcile a seed whose first native capture missed the bounded 16:30 rehearsal window.');
        Assert.areEqual(handoff, row.Referral_Initial_Handoff_At__c);
        Datetime due = calendar.addWorking(handoff, 3600000L);
        Assert.areEqual('09:' + initialTime.substring(3), due.format('HH:mm:ss', zone));
        initialDues.put(row.Id, due);
        Vpcs_Notification_Event__c next = reminderByLead.get(row.Id);
        Assert.areEqual(next == null ? 0 : 1, VpcsReferralClock.reminderCount(row));
        Assert.areEqual(next == null ? handoff : next.First_Captured_At__c, row.Last_Speed_To_Lead_Reminder__c);
        if (next != null) {
            Assert.areEqual(1, VpcsNotificationEvent.reminderAttempt(next));
            Assert.isTrue(next.CreatedDate >= next.Original_Due_At__c && next.First_Captured_At__c >= next.CreatedDate);
            Assert.areEqual(calendar.addWorking(next.First_Captured_At__c, 3600000L), row.Referral_Clock_Due_At__c);
            System.debug(LoggingLevel.WARN, 'VPCS clock ' + row.LastName + ' due/enrolled/captured UTC ' +
                next.Original_Due_At__c + ' / ' + next.CreatedDate + ' / ' + next.First_Captured_At__c);
        }
    }
    Datetime controlDue = initialDues.get(control.Id);
    Datetime unfrozenDue = initialDues.get(held.Id);
    Assert.isFalse(control.Referral_Held__c);
    if (!reminderByLead.containsKey(control.Id)) Assert.areEqual(controlDue, control.Referral_Clock_Due_At__c);
    System.debug(LoggingLevel.WARN, 'VPCS first capture and normal due UTC ' + control.Referral_Initial_Handoff_At__c + ' / ' + controlDue);

    if (action == 'HOLD' || action == 'CLOSED' || action == 'OPEN' || action == 'HELD_DUE') {
        Assert.isTrue(held.Referral_Held__c && held.Referral_Hold_Reason__c == holdReason);
        Assert.areEqual(regionalOwner, held.LastModifiedById, 'Require evidence of the prior owner UI action.');
        Assert.isNull(held.Referral_Clock_Due_At__c);
        Assert.isFalse(reminderByLead.containsKey(held.Id));
        Long frozen = held.Referral_Clock_Remaining_Ms__c?.longValue();
        Assert.isTrue(frozen != null && frozen > 0L && frozen < 3600000L);
        Long expectedFrozen = calendar.workingBetween(held.Referral_Held_At__c, unfrozenDue);
        Assert.isTrue(Math.abs(expectedFrozen - frozen) < 1000L, 'The hold must freeze the remaining working time.');
        Assert.areEqual('Paused', VpcsReferralPortalStatus.forLead(held, calendar, now, null, true).status);
        System.debug(LoggingLevel.WARN, 'VPCS held Lead ' + held.Id + ' held at UTC ' + held.Referral_Held_At__c +
            ', frozen working milliseconds ' + frozen);
        if (action == 'HOLD') {
            Datetime heldAt = held.Referral_Held_At__c;
            String heldLocalTime = heldAt.format('HH:mm:ss', zone);
            Assert.isTrue(heldAt.format('yyyy-MM-dd', zone) == held.Referral_Initial_Handoff_At__c.format('yyyy-MM-dd', zone) &&
                heldLocalTime.compareTo('16:53:00') >= 0 && heldLocalTime.compareTo('16:55:00') < 0 && reminderByLead.isEmpty());
        } else if (action == 'CLOSED') {
            Assert.isTrue(!calendar.isWithin(now) && now < controlDue && reminderByLead.isEmpty());
        } else if (action == 'OPEN') {
            Assert.isTrue(calendar.isWithin(now) && now < controlDue && reminderByLead.isEmpty());
            Assert.areEqual('Active', VpcsReferralPortalStatus.forLead(control, calendar, now, null, true).status);
        } else {
            Assert.isTrue(calendar.isWithin(now) && now >= unfrozenDue && reminderByLead.containsKey(control.Id));
            Assert.areEqual(controlDue, reminderByLead.get(control.Id).Original_Due_At__c);
            Datetime estimatedDue = calendar.addWorking(now, frozen);
            Assert.isTrue(estimatedDue.addMinutes(16) < control.Referral_Clock_Due_At__c && estimatedDue.addMinutes(25) < expiresAt,
                'Leave an ordinary scheduler tick before the control becomes due again.');
            System.debug(LoggingLevel.WARN, 'VPCS estimated resumed due if released now UTC ' + estimatedDue);
        }
    }
    if (action == 'RELEASE') {
        Assert.areEqual(regionalOwner, held.LastModifiedById, 'Require evidence of the prior owner UI action.');
        Assert.isFalse(held.Referral_Held__c);
        Assert.isNull(held.Referral_Clock_Remaining_Ms__c);
        Assert.isNull(held.Referral_Held_At__c);
        Assert.isTrue(String.isBlank(held.Referral_Hold_Reason__c));
        Assert.isTrue(frozenMsFromHold != null && frozenMsFromHold > 0L && frozenMsFromHold < 3600000L);
        Assert.isTrue(reminderByLead.containsKey(control.Id) && !reminderByLead.containsKey(held.Id));
        Datetime releasedAt = held.LastModifiedDate;
        Assert.isTrue(calendar.isWithin(releasedAt) && releasedAt >= unfrozenDue);
        Datetime resumedDue = held.Referral_Clock_Due_At__c;
        Assert.isNotNull(resumedDue);
        Long dueDifference = resumedDue.getTime() - calendar.addWorking(releasedAt, frozenMsFromHold).getTime();
        Assert.isTrue(Math.abs(dueDifference) <= 2000L, 'Release must resume only the frozen working time.');
        Assert.isTrue(resumedDue.addMinutes(16) < control.Referral_Clock_Due_At__c && resumedDue.addMinutes(25) < expiresAt,
            'Record that this run lost the available scheduler window and reconcile the marked fixtures.');
        System.debug(LoggingLevel.WARN, 'VPCS resumed due UTC ' + resumedDue);
    }
    if (action == 'VERIFY' || action == 'CLEANUP') {
        Assert.isFalse(held.Referral_Held__c);
        Assert.areEqual(2, reminderByLead.size());
        Assert.areEqual(controlDue, reminderByLead.get(control.Id).Original_Due_At__c);
        Assert.isTrue(resumedDueFromRelease != null && resumedDueFromRelease > unfrozenDue);
        Assert.areEqual(resumedDueFromRelease, reminderByLead.get(held.Id).Original_Due_At__c);
        Assert.isTrue(0 < [SELECT COUNT() FROM AsyncApexJob WHERE ApexClass.Name = 'AgentPortalReminderBatch' AND
            JobType = 'BatchApex' AND Status = 'Completed' AND NumberOfErrors = 0 AND CreatedDate >= :controlDue]);
        if (action == 'CLEANUP') {
            List<Lead> closing = new List<Lead>();
            for (Lead row : leads) closing.add(new Lead(Id = row.Id, Status = 'Closed: Duplicate'));
            Set<Id> closeIds = new Map<Id, Lead>(closing).keySet();
            List<Task> tasks = [SELECT Id, Status FROM Task WHERE WhoId IN :closeIds AND IsClosed = false
                AND Subject = 'Reach out to new Lead' AND OwnerId = :regionalOwner LIMIT 3];
            Assert.isTrue(tasks.size() <= 2, 'Reconcile unexpected fixture tasks before cleanup.');
            for (Task task : tasks) task.Status = 'Completed';
            if (!tasks.isEmpty()) update tasks;
            update closing;
        }
    }
}
System.debug(LoggingLevel.WARN, 'VPCS capture-only native clock checkpoint passed: ' + action);
