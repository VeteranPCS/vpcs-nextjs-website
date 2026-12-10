@IsTest
private class VpcsReferralProducersTest {
    private static final Datetime OPENS = Datetime.newInstanceGmt(2026, 11, 28, 17, 0, 0);
    private static final Datetime HANDOFF = OPENS.addHours(2);
    private static final String PREFIX = 'Hours Producer ';
    private static final String BOTH_PARTNER = PREFIX + 'Both Agent';
    private static final String PERSON_EMAIL = 'working-hours-agent@example.test';
    private static final String STORED_LEAD_EMAIL = 'retained-lead-email@example.test';
    private static final Id CLAIM = '707000000000001AAA';

    @TestSetup
    static void createReminderScope() {
        VpcsReferralPolicy.testEnabled = false;
        Id agentType = Account.SObjectType.getDescribe().getRecordTypeInfosByDeveloperName()
            .get('PersonAccountAgent').getRecordTypeId();
        Account both = new Account(RecordTypeId=agentType, FirstName='Synthetic', LastName=BOTH_PARTNER,
            PersonEmail=PERSON_EMAIL, PersonMobilePhone='+17195550100', Active_on_Website__pc=true);
        Account emailOnly = new Account(RecordTypeId=agentType, FirstName='Synthetic', LastName=PREFIX+'Email Agent', Active_on_Website__pc=true,
            PersonEmail='working-hours-email-only@example.test');
        Account smsOnly = new Account(RecordTypeId=agentType, FirstName='Synthetic', LastName=PREFIX+'SMS Agent', Active_on_Website__pc=true,
            PersonMobilePhone='+17195550101');
        insert as system new List<Account>{both, emailOnly, smsOnly};
        Id customerType = Lead.SObjectType.getDescribe().getRecordTypeInfosByDeveloperName().get('Customer').getRecordTypeId();
        List<Lead> leads = new List<Lead>();
        for (Integer index = 0; index < 198; index++) {
            leads.add(fixture(customerType, both, 'Both ' + index, OPENS.addHours(1), false));
        }
        leads.add(fixture(customerType, emailOnly, 'Email Only', OPENS.addHours(1), false));
        leads.add(fixture(customerType, smsOnly, 'SMS Only', OPENS.addHours(1), false));
        leads.add(fixture(customerType, both, 'Held', OPENS.addHours(1), true));
        leads.add(fixture(customerType, both, 'Future', OPENS.addHours(3), false));
        insert as system leads;
    }

    @IsTest
    static void nativeReminderBatchQueuesTwoHundredWithOneOrBothChannels() {
        useClock(HANDOFF);
        Lead example = named('Both 0');
        Lead emailOnly = named('Email Only');
        Lead smsOnly = named('SMS Only');
        String smsOnlySource = String.valueOf(smsOnly.Id);
        Lead held = named('Held');
        Lead future = named('Future');
        AgentPortalReminderBatch batch = new AgentPortalReminderBatch();
        List<Lead> scope = readScope(batch);

        Test.startTest();
        batch.execute(null, scope);
        Assert.isTrue(Limits.getQueries() < 45, 'A full reminder scope must use bulk queries.');
        Assert.isTrue(Limits.getDmlStatements() < 20, 'A full reminder scope must use bulk DML.');
        Assert.areEqual(0, Limits.getEmailInvocations());
        Assert.areEqual(0, Limits.getCallouts());
        Assert.areEqual(200, [SELECT COUNT() FROM Vpcs_Notification_Event__c WHERE Kind__c='PORTAL_REMINDER' WITH SYSTEM_MODE]);
        Assert.areEqual(199, [SELECT COUNT() FROM Vpcs_Notification_Email__c WHERE Action_Name__c='PORTAL_REMINDER' WITH SYSTEM_MODE]);
        Assert.areEqual(199, [SELECT COUNT() FROM SMS_Message_Queue__c WHERE Event_Key__c LIKE '%:PORTAL_REMINDER:%' WITH SYSTEM_MODE]);

        Set<String> suppressed = new Set<String>{String.valueOf(held.Id), String.valueOf(future.Id)};
        Assert.areEqual(0, [SELECT COUNT() FROM Vpcs_Notification_Event__c
            WHERE Kind__c='PORTAL_REMINDER' AND Source_Record_Id__c IN :suppressed WITH SYSTEM_MODE]);
        Assert.areEqual(0, [SELECT COUNT() FROM SMS_Message_Queue__c WHERE Related_Lead__c=:emailOnly.Id WITH SYSTEM_MODE]);
        Assert.areEqual(0, [SELECT COUNT() FROM Vpcs_Notification_Email__c
            WHERE Action_Record_Id__c=:smsOnlySource AND Action_Name__c='PORTAL_REMINDER' WITH SYSTEM_MODE]);
        SMS_Message_Queue__c originalSms = sms(example.Id);
        Vpcs_Notification_Email__c originalEmail = reminderEmail(example.Id);
        Assert.areEqual(originalEmail.Notification_Event__c, originalSms.Notification_Event__c);
        Assert.areEqual('New', originalSms.Status__c);
        Assert.areEqual('Pending', originalEmail.Status__c);
        Assert.areEqual(OPENS.addHours(1), originalSms.Original_Due_At__c, 'Keep the actual deadline when producer pickup is delayed.');
        Assert.areEqual(OPENS.addHours(1), originalEmail.Original_Due_At__c);
        for (Lead lead : [SELECT Status, Last_Speed_To_Lead_Reminder__c, Speed_To_Lead_Reminder_Count__c FROM Lead WITH SYSTEM_MODE]) {
            Assert.areEqual('New:_Not_Contacted', lead.Status);
            Assert.areEqual(OPENS, lead.Last_Speed_To_Lead_Reminder__c);
            Assert.areEqual(0, VpcsReferralClock.reminderCount(lead));
        }

        VpcsReferralHours.testNow = HANDOFF.addMinutes(15);
        batch.execute(null, scope);
        Assert.areEqual(200, [SELECT COUNT() FROM Vpcs_Notification_Event__c WHERE Kind__c='PORTAL_REMINDER' WITH SYSTEM_MODE]);
        Assert.areEqual(199, [SELECT COUNT() FROM Vpcs_Notification_Email__c WHERE Action_Name__c='PORTAL_REMINDER' WITH SYSTEM_MODE]);
        Assert.areEqual(199, [SELECT COUNT() FROM SMS_Message_Queue__c WHERE Event_Key__c LIKE '%:PORTAL_REMINDER:%' WITH SYSTEM_MODE]);
        Assert.areEqual(originalSms.Id, sms(example.Id).Id);
        Assert.areEqual(OPENS.addHours(1), sms(example.Id).Original_Due_At__c);
        Assert.areEqual(originalEmail.Id, reminderEmail(example.Id).Id);
        Assert.areEqual(OPENS.addHours(1), reminderEmail(example.Id).Original_Due_At__c);
        Test.stopTest();
    }

    @IsTest
    static void overdueReminderEmailIsDueWhileTextWaitsForOpening() {
        useClock(OPENS.addHours(8));
        AgentPortalReminderBatch batch = new AgentPortalReminderBatch();
        List<Lead> scope = readScope(batch);
        Assert.areEqual(201, scope.size(), 'The later fixture deadline has also passed.');
        List<Lead> one = new List<Lead>();
        Id exampleId = named('Both 0').Id;
        for (Lead lead : scope) if (lead.Id == exampleId) one.add(lead);
        Test.startTest();
        batch.execute(null, one);
        Test.stopTest();
        Vpcs_Notification_Email__c email = reminderEmail(named('Both 0').Id);
        Assert.areEqual(OPENS.addHours(1), email.Original_Due_At__c);
        Assert.isTrue(email.Next_Eligible_At__c <= VpcsReferralHours.now());
    }

    @IsTest
    static void sandboxCaptureAdvancesOnlyAfterTheChannelHandoff() {
        if (![SELECT IsSandbox FROM Organization WITH SYSTEM_MODE LIMIT 1].IsSandbox) {
            return;
        }
        useClock(HANDOFF);
        VpcsReferralPolicy.testCaptureClock = true;
        Lead contact = named('Email Only');
        AgentPortalReminderBatch batch = new AgentPortalReminderBatch();
        for (Lead candidate : readScope(batch)) {
            if (candidate.Id == contact.Id) {
                batch.execute(null, new List<Lead>{candidate});
                break;
            }
        }
        Assert.areEqual(0, VpcsReferralClock.reminderCount(named('Email Only')));
        Vpcs_Notification_Email__c queued = reminderEmail(contact.Id);
        update as system new Vpcs_Notification_Email__c(Id=queued.Id, Status__c='Processing',
            Claim_Job_Id__c=String.valueOf(CLAIM), Last_Attempt_At__c=HANDOFF);
        Test.startTest();
        VpcsNotificationEmail.settle(CLAIM, new Set<Id>{queued.Id});
        Assert.areEqual(0, Limits.getEmailInvocations());
        Test.stopTest();
        queued = reminderEmail(contact.Id);
        Assert.areEqual('Captured', queued.Status__c);
        Assert.areEqual(HANDOFF, queued.Notification_Event__r.First_Captured_At__c);
        Assert.isNull(queued.Notification_Event__r.First_Released_At__c);
        Assert.areEqual(1, VpcsReferralClock.reminderCount(named('Email Only')));
        Assert.areEqual(HANDOFF.addHours(1), named('Email Only').Referral_Clock_Due_At__c);
    }

    @IsTest
    static void dailyLeadAndOpportunityEnrollmentUsesPostUpdateSnapshotsAndExistingSmsKeys() {
        useClock(OPENS.addHours(8));
        Id agentId = [SELECT Id FROM Account WHERE LastName=:BOTH_PARTNER WITH SYSTEM_MODE LIMIT 1].Id;
        Id oppType = Opportunity.SObjectType.getDescribe().getRecordTypeInfosByDeveloperName().get('Customer').getRecordTypeId();
        Date previousContact = Date.today();
        Date nextContact = previousContact.addDays(2);
        List<Lead> requestedLeads = [SELECT Id FROM Lead WHERE LastName LIKE 'Hours Producer Both %' WITH SYSTEM_MODE LIMIT 100];
        List<Lead> leadUpdates = new List<Lead>();
        List<Opportunity> opportunities = new List<Opportunity>();
        for (Integer index = 0; index < requestedLeads.size(); index++) {
            leadUpdates.add(new Lead(Id=requestedLeads[index].Id, Next_Contact_Date__c=nextContact,
                Agent_Email__c=STORED_LEAD_EMAIL));
            opportunities.add(new Opportunity(RecordTypeId=oppType, Name=PREFIX+'Status '+index,
                StageName='Tracking 3-6', CloseDate=Date.today().addDays(30), Destination_State__c='CO', Agent__c=agentId,
                Next_Contact_Date__c=previousContact));
        }
        insert as system opportunities;
        List<Opportunity> oppUpdates = new List<Opportunity>();
        for (Opportunity item : opportunities) {
            oppUpdates.add(new Opportunity(Id=item.Id, Next_Contact_Date__c=nextContact));
        }
        // The scheduler writes the new contact dates first. The supplied records deliberately retain stale fields.
        update as system leadUpdates;
        update as system oppUpdates;
        VpcsRegionalDailyStatusQueue.Request leadRequest = new VpcsRegionalDailyStatusQueue.Request();
        leadRequest.leads = requestedLeads;
        VpcsRegionalDailyStatusQueue.Request oppRequest = new VpcsRegionalDailyStatusQueue.Request();
        oppRequest.opportunities = opportunities;
        Test.startTest();
        VpcsRegionalDailyStatusQueue.run(new List<VpcsRegionalDailyStatusQueue.Request>{leadRequest, oppRequest});
        Assert.isTrue(Limits.getQueries() < 45, 'Daily enqueue must not render or query per row.');
        Assert.isTrue(Limits.getDmlStatements() < 20, 'Daily enqueue must use bulk DML.');
        Assert.areEqual(0, Limits.getEmailInvocations());
        Assert.areEqual(0, Limits.getCallouts());
        Test.stopTest();

        Assert.areEqual(100, [SELECT COUNT() FROM SMS_Message_Queue__c WHERE Related_Lead__c != null WITH SYSTEM_MODE]);
        Assert.areEqual(100, [SELECT COUNT() FROM SMS_Message_Queue__c WHERE Related_Opportunity__c != null WITH SYSTEM_MODE]);
        Map<Id, SMS_Message_Queue__c> byEvent = new Map<Id, SMS_Message_Queue__c>();
        for (SMS_Message_Queue__c row : [
            SELECT Event_Key__c, Notification_Event__c, Eligible_At__c, Expected_Next_Contact__c, Message__c,
                Related_Lead__c, Related_Opportunity__c, Related_Lead__r.Routing_Status_Sequence__c,
                Related_Opportunity__r.Routing_Status_Sequence__c FROM SMS_Message_Queue__c WITH SYSTEM_MODE
        ]) {
            byEvent.put(row.Notification_Event__c, row);
            Id source = row.Related_Lead__c == null ? row.Related_Opportunity__c : row.Related_Lead__c;
            Decimal sequence = row.Related_Lead__c == null ? row.Related_Opportunity__r.Routing_Status_Sequence__c
                : row.Related_Lead__r.Routing_Status_Sequence__c;
            Assert.areEqual(source+':'+VpcsRegionalStatusSequence.eventKey(sequence, Date.today())+':'+agentId, row.Event_Key__c);
            Assert.areEqual(String.valueOf(nextContact), row.Expected_Next_Contact__c);
            Assert.areEqual(OPENS.addDays(1), row.Eligible_At__c);
            Assert.areEqual(VpcsRegionalStatusMessages.DEFERRED_BODY, row.Message__c);
        }
        List<Vpcs_Notification_Email__c> emails = [
            SELECT Notification_Event__c, Notification_Event__r.Event_Key__c, Notification_Event__r.Expected_Next_Contact__c,
                Payload__c, Status__c, Next_Eligible_At__c FROM Vpcs_Notification_Email__c
            WHERE Action_Name__c='DAILY_STATUS' WITH SYSTEM_MODE
        ];
        Assert.areEqual(200, emails.size());
        for (Vpcs_Notification_Email__c queued : emails) {
            Assert.areEqual(byEvent.get(queued.Notification_Event__c).Event_Key__c, queued.Notification_Event__r.Event_Key__c);
            Assert.areEqual(String.valueOf(nextContact), queued.Notification_Event__r.Expected_Next_Contact__c);
            Assert.areEqual('Pending', queued.Status__c);
            Assert.areEqual(OPENS.addHours(8), queued.Next_Eligible_At__c);
            Map<String, Object> message = (Map<String, Object>)JSON.deserializeUntyped(queued.Payload__c);
            Assert.areEqual(PERSON_EMAIL, message.get('emailAddresses'));
        }
    }

    private static Lead fixture(Id recordType, Account agent, String marker, Datetime due, Boolean held) {
        return new Lead(RecordTypeId=recordType, LastName=PREFIX+marker, Company='Synthetic', Destination_State__c='CO',
            Status='New:_Not_Contacted', Agent__c=agent.Id, Agent_Email__c=agent.PersonEmail, WebToLead__c=false,
            Referral_Initial_Handoff_At__c=OPENS, Last_Speed_To_Lead_Reminder__c=OPENS,
            Referral_Clock_Due_At__c=due, Referral_Held__c=held);
    }

    @IsTest
    static void hourEndingAtLocalCloseEnrollsEmailAndDefersOnlyTheSms() {
        Datetime closing = Datetime.valueOfGmt('2026-11-29 03:00:00'); // 20:00 in Colorado
        useClock(closing);
        VpcsReferralHours.useTestCalendar = false;
        Id leadId = named('Both 0').Id;
        VpcsReferralHours.Calendar calendar = VpcsReferralHours.forDestination('CO');
        Datetime due = calendar.addWorking(closing.addHours(-1), VpcsReferralClock.REMINDER_INTERVAL_MS);
        update as system new Lead(Id=leadId, Referral_Initial_Handoff_At__c=closing.addHours(-1),
            Referral_Clock_Due_At__c=due);
        AgentPortalReminderBatch batch = new AgentPortalReminderBatch();
        List<Lead> scope = new List<Lead>();
        for (Lead candidate : readScope(batch)) if (candidate.Id == leadId) scope.add(candidate);
        Assert.areEqual(1, scope.size(), 'The 20:00 producer includes this exact elapsed hour.');
        Test.startTest();
        batch.execute(null, scope);
        Vpcs_Notification_Email__c email = reminderEmail(leadId);
        Assert.areEqual(closing, email.Original_Due_At__c);
        Assert.areEqual(closing, email.Next_Eligible_At__c);
        SMS_Message_Queue__c text = [SELECT Eligible_At__c FROM SMS_Message_Queue__c
            WHERE Related_Lead__c=:leadId AND Event_Key__c LIKE '%:PORTAL_REMINDER:%' WITH SYSTEM_MODE LIMIT 1];
        Assert.areEqual(closing.addHours(10), text.Eligible_At__c);
        Test.stopTest();
    }

    @IsTest
    static void emailHandoffIsIndependentOfClosingDuringRendering() {
        useClock(HANDOFF);
        VpcsReferralHours.testCalendar = new ClosesDuringRendering();
        VpcsReferralPolicy.testCaptureClock = true;
        Lead source = VpcsNotificationEvent.loadLeads(new Set<Id>{named('Email Only').Id}, false).values()[0];
        Test.startTest();
        Assert.areEqual('Captured', VpcsReferralProducers.dispatchEmail('PORTAL_REMINDER', source, null, '{}'));
        Assert.areEqual(0, Limits.getEmailInvocations());
        Test.stopTest();
        Assert.areEqual(0, VpcsReferralClock.reminderCount(named('Email Only')));
    }

    private class ClosesDuringRendering implements VpcsReferralHours.Calendar {
        private Integer checks = 0;
        public Boolean isWithin(Datetime at) { checks++; return checks == 1; }
        public Datetime nextOpening(Datetime at) { return OPENS.addDays(1); }
        public Datetime addWorking(Datetime at, Long milliseconds) { return OPENS.addDays(1).addHours(1); }
        public Long workingBetween(Datetime first, Datetime last) { return 0L; }
    }

    @IsTest
    static void changedPartnerEmailHoldsBothApexAgentActionsBeforeHandoff() {
        useClock(HANDOFF);
        VpcsReferralPolicy.testCaptureClock = true;
        Lead source = VpcsNotificationEvent.loadLeads(new Set<Id>{named('Email Only').Id}, false).values()[0];
        Test.startTest();
        Assert.areEqual('Captured', VpcsReferralProducers.dispatchEmail('PORTAL_REMINDER', source, null, '{}'));
        Assert.areEqual('Captured', VpcsReferralProducers.dispatchEmail('DAILY_STATUS', source, null, '{}'));
        update as system new Account(Id=source.Agent__c, PersonEmail='changed-agent@example.test');
        Assert.areEqual('Held', VpcsReferralProducers.dispatchEmail('PORTAL_REMINDER', source, null, '{}'));
        Assert.areEqual('Held', VpcsReferralProducers.dispatchEmail('DAILY_STATUS', source, null, '{}'));
        Assert.areEqual(0, Limits.getEmailInvocations(), 'Neither the captured control nor a stale recipient may send.');
        VpcsReferralPolicy.testEnabled = false;
        Assert.areEqual('Deferred', VpcsReferralProducers.dispatchEmail('PORTAL_REMINDER', source, null, '{}'));
        Test.stopTest();
    }

    private static List<Lead> readScope(AgentPortalReminderBatch batch) {
        List<Lead> records = new List<Lead>();
        Database.QueryLocatorIterator iterator = batch.start(null).iterator();
        while (iterator.hasNext()) {
            records.add((Lead)iterator.next());
        }
        return records;
    }

    private static Lead named(String marker) {
        String name = PREFIX+marker;
        return [SELECT Id, Speed_To_Lead_Reminder_Count__c, Referral_Clock_Due_At__c FROM Lead
            WHERE LastName=:name WITH SYSTEM_MODE LIMIT 1];
    }

    private static Vpcs_Notification_Email__c reminderEmail(Id id) {
        String source = String.valueOf(id);
        return [SELECT Id, Notification_Event__c, Status__c, Original_Due_At__c, Next_Eligible_At__c,
            Notification_Event__r.First_Captured_At__c, Notification_Event__r.First_Released_At__c
            FROM Vpcs_Notification_Email__c WHERE Action_Record_Id__c=:source AND Action_Name__c='PORTAL_REMINDER'
            WITH SYSTEM_MODE LIMIT 1];
    }

    private static SMS_Message_Queue__c sms(Id id) {
        return [SELECT Id, Notification_Event__c, Status__c, Original_Due_At__c FROM SMS_Message_Queue__c
            WHERE Related_Lead__c=:id AND Event_Key__c LIKE '%:PORTAL_REMINDER:%' WITH SYSTEM_MODE LIMIT 1];
    }

    private static void useClock(Datetime at) {
        VpcsReferralPolicy.testEnabled = true;
        VpcsReferralPolicy.testCaptureClock = false;
        VpcsReferralHours.useTestCalendar = true;
        VpcsReferralHours.testCalendar = new TestCalendar();
        VpcsReferralHours.testNow = at;
        VpcsNotificationEmail.suppressWake = true;
        VpcsRegionalDispatchControl.testBindings = new Map<String, Boolean>{'BETH'=>true, 'STEPHANIE'=>true};
    }

    private class TestCalendar implements VpcsReferralHours.Calendar {
        public Boolean isWithin(Datetime at) {
            return (at >= OPENS && at < OPENS.addHours(8)) ||
                (at >= OPENS.addDays(1) && at < OPENS.addDays(1).addHours(8));
        }
        public Datetime nextOpening(Datetime at) {
            return isWithin(at) ? at : (at < OPENS ? OPENS : OPENS.addDays(1));
        }
        public Datetime addWorking(Datetime at, Long durationMs) {
            return Datetime.newInstance(at.getTime() + durationMs);
        }
        public Long workingBetween(Datetime startAt, Datetime endAt) {
            return endAt.getTime() - startAt.getTime();
        }
    }
}
