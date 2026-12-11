@IsTest
private class VpcsReferralHoursAdoptionTest {
    private static final Datetime OPENS = Datetime.newInstanceGmt(2026, 11, 25, 17, 0, 0);
    private static final Datetime ACTIVATES = OPENS.addHours(8);
    private static final Datetime NEXT_OPEN = OPENS.addDays(1);
    private static final String OPERATOR = 'whadopt';
    private static final String DENIED = 'whdeny';
    private static final String AWAITING_AGENT = 'New:_Not_Contacted';

    @TestSetup
    static void assignScopedOperatorPermission() {
        User operator = userFixture(OPERATOR);
        insert as system new List<User>{operator, userFixture(DENIED)};
        Id permissionId = [SELECT Id FROM PermissionSet WHERE Name='VPCS_Referral_Hours_Adoption' WITH SYSTEM_MODE LIMIT 1].Id;
        insert as system new PermissionSetAssignment(AssigneeId=operator.Id, PermissionSetId=permissionId);
    }

    @IsTest
    static void requiresAssignedPermissionPausedDispatchAndBoundedWork() {
        pausedClock();
        List<VpcsReferralHoursAdoption.LeadRequest> emptyBatch = new List<VpcsReferralHoursAdoption.LeadRequest>();
        System.runAs(user(DENIED)) {
            Assert.isFalse(FeatureManagement.checkPermission('VPCS_Adopt_Referral_Hours'));
            expectLeadFailure(emptyBatch, 'scoped operator');
        }
        System.runAs(user(OPERATOR)) {
            Assert.isTrue(FeatureManagement.checkPermission('VPCS_Adopt_Referral_Hours'));
            VpcsRegionalDispatchControl.testBindings = new Map<String, Boolean>{'BETH'=>true, 'STEPHANIE'=>true};
            expectLeadFailure(emptyBatch, 'dispatch pause');
            pausedClock();
            List<VpcsReferralHoursAdoption.LeadRequest> oversized = new List<VpcsReferralHoursAdoption.LeadRequest>();
            for (Integer index=0; index<21; index++) {
                oversized.add(new VpcsReferralHoursAdoption.LeadRequest());
            }
            expectLeadFailure(oversized, 'at most 20');
            VpcsReferralHours.testCalendar = null;
            expectLeadFailure(emptyBatch, 'calendar');
        }
    }

    @IsTest
    static void unknownHistoryStartsOneWorkingHourForTwentyWithoutReplaying() {
        pausedClock();
        Account agent = partner('Bulk');
        List<Lead> records = new List<Lead>();
        for (Integer index=0; index<20; index++) {
            records.add(leadFixture('Unknown '+index, agent.Id, AWAITING_AGENT, 2));
        }
        insertHistoricalLeads(records);
        Set<Id> ids = new Map<Id, Lead>(records).keySet();
        Map<Id, Lead> before = leads(ids);
        List<VpcsReferralHoursAdoption.LeadRequest> batch = new List<VpcsReferralHoursAdoption.LeadRequest>();
        for (Lead record : before.values()) {
            batch.add(leadRequest(record, null, null));
        }

        Test.startTest();
        System.runAs(user(OPERATOR)) {
            List<VpcsReferralHoursAdoption.Result> results = VpcsReferralHoursAdoption.adoptClocks(batch);
            Assert.areEqual(20, results.size());
            for (VpcsReferralHoursAdoption.Result result : results) {
                Assert.isTrue(result.outcome.startsWith('Clock adopted'));
            }
        }
        Assert.areEqual(0, Limits.getCallouts());
        Assert.areEqual(0, Limits.getEmailInvocations());
        Test.stopTest();
        Assert.areEqual(0, [SELECT COUNT() FROM SMS_Message_Queue__c WHERE Related_Lead__c IN :ids WITH SYSTEM_MODE]);
        Set<String> sourceIds = new Set<String>();
        for (Lead current : leads(ids).values()) {
            sourceIds.add(String.valueOf(current.Id));
            Assert.areEqual(businessFields(before.get(current.Id)), businessFields(current));
            Assert.isNull(current.Referral_Initial_Handoff_At__c);
            Assert.areEqual(ACTIVATES, current.Referral_Clock_Adopted_At__c);
            Assert.areEqual(NEXT_OPEN.addHours(1), current.Referral_Clock_Due_At__c);
            Assert.isTrue(current.Referral_Clock_Issue__c.contains('Historical delivery unverified'));
        }
        Assert.areEqual(0, [SELECT COUNT() FROM Vpcs_Notification_Event__c WHERE Source_Record_Id__c IN :sourceIds WITH SYSTEM_MODE]);
    }

    @IsTest
    static void qualifiedInitialAndMatchingReminderReceiptsSetHistoricalClock() {
        pausedClock();
        Account agent = partner('Historical');
        Lead initialOnly = leadFixture('Initial only', agent.Id, AWAITING_AGENT, 0);
        Lead reminded = leadFixture('Reminded', agent.Id, AWAITING_AGENT, 2);
        reminded.Last_Speed_To_Lead_Reminder__c = OPENS.addHours(4);
        insertHistoricalLeads(new List<Lead>{initialOnly, reminded});
        Test.setCreatedDate(initialOnly.Id, OPENS.addHours(-1));
        Test.setCreatedDate(reminded.Id, OPENS.addHours(-1));
        SMS_Message_Queue__c first = message(initialOnly.Id, agent.Id, 'INITIAL_AGENT', 'Sent', OPENS.addHours(1));
        SMS_Message_Queue__c initial = message(reminded.Id, agent.Id, 'INITIAL_AGENT', 'Sent', OPENS.addHours(1));
        SMS_Message_Queue__c latest = message(reminded.Id, agent.Id, 'PORTAL_REMINDER:2', 'Sent', OPENS.addHours(5));
        insert as system new List<SMS_Message_Queue__c>{first, initial, latest};
        Test.setCreatedDate(first.Id, OPENS);
        Test.setCreatedDate(initial.Id, OPENS);
        Test.setCreatedDate(latest.Id, OPENS.addHours(4));
        Map<Id, Lead> before = leads(new Set<Id>{initialOnly.Id, reminded.Id});

        System.runAs(user(OPERATOR)) {
            VpcsReferralHoursAdoption.adoptClocks(new List<VpcsReferralHoursAdoption.LeadRequest>{
                leadRequest(before.get(initialOnly.Id), first.Id, null), leadRequest(before.get(reminded.Id), initial.Id, latest.Id)
            });
        }
        Map<Id, Lead> after = leads(before.keySet());
        Assert.areEqual(OPENS.addHours(2), after.get(initialOnly.Id).Referral_Clock_Due_At__c);
        Assert.areEqual(OPENS.addHours(6), after.get(reminded.Id).Referral_Clock_Due_At__c);
        for (Lead record : after.values()) {
            Assert.areEqual(businessFields(before.get(record.Id)), businessFields(record));
            Assert.areEqual(OPENS.addHours(1), record.Referral_Initial_Handoff_At__c);
            Assert.isNull(record.Referral_Clock_Adopted_At__c);
            Assert.isNull(record.Referral_Clock_Issue__c);
        }
    }

    @IsTest
    static void wrongPartnerWrongOrdinalWrongKeyAndHeldOutcomeAreRejected() {
        pausedClock();
        Account assigned = partner('Assigned');
        Account other = partner('Other');
        List<Lead> records = new List<Lead>();
        for (String marker : new List<String>{'Partner', 'Ordinal', 'Key', 'Uncertain'}) {
            records.add(leadFixture(marker, assigned.Id, AWAITING_AGENT, 2));
        }
        insertHistoricalLeads(records);
        List<SMS_Message_Queue__c> evidence = new List<SMS_Message_Queue__c>{
            message(records[0].Id, other.Id, 'INITIAL_AGENT', 'Sent', OPENS),
            message(records[1].Id, assigned.Id, 'PORTAL_REMINDER:1', 'Sent', OPENS),
            message(records[2].Id, assigned.Id, 'STATUS:0:2026-11-25', 'Sent', OPENS),
            message(records[3].Id, assigned.Id, 'PORTAL_REMINDER:2', 'Held', null)
        };
        insert as system evidence;
        for (Lead record : records) Test.setCreatedDate(record.Id, OPENS.addHours(-1));
        for (SMS_Message_Queue__c receipt : evidence) Test.setCreatedDate(receipt.Id, OPENS.addMinutes(-1));
        Map<Id, Lead> before = leads(new Map<Id, Lead>(records).keySet());
        System.runAs(user(OPERATOR)) {
            List<VpcsReferralHoursAdoption.Result> denied = VpcsReferralHoursAdoption.adoptClocks(
                new List<VpcsReferralHoursAdoption.LeadRequest>{
                    leadRequest(before.get(records[0].Id), evidence[0].Id, null),
                    leadRequest(before.get(records[1].Id), null, evidence[1].Id),
                    leadRequest(before.get(records[2].Id), evidence[2].Id, null),
                    leadRequest(before.get(records[3].Id), null, evidence[3].Id)
                });
            Assert.areEqual(4, denied.size());
            for (Integer index=0; index<3; index++) {
                Assert.isTrue(denied[index].outcome.startsWith('Receipt does not match'));
            }
            Assert.isTrue(denied[3].outcome.contains('reconcile it before adopting'));
        }
        for (Lead record : leads(before.keySet()).values()) {
            Assert.isNull(record.Referral_Clock_Due_At__c);
            Assert.isNull(record.Referral_Clock_Adopted_At__c);
            Assert.areEqual(businessFields(before.get(record.Id)), businessFields(record));
        }
    }

    @IsTest
    static void receiptsMustFollowCrmCreationAndTheStoredLatestReminder() {
        pausedClock();
        Account agent = partner('Receipt lower bounds');
        List<Lead> records = new List<Lead>{
            leadFixture('Receipt before Lead creation', agent.Id, AWAITING_AGENT, 0),
            leadFixture('Receipt before queue creation', agent.Id, AWAITING_AGENT, 0),
            leadFixture('Receipt before latest reminder timestamp', agent.Id, AWAITING_AGENT, 2),
            leadFixture('Invalid reminder zero', agent.Id, AWAITING_AGENT, 0)
        };
        records[2].Last_Speed_To_Lead_Reminder__c = OPENS.addMinutes(16);
        insertHistoricalLeads(records);
        List<SMS_Message_Queue__c> evidence = new List<SMS_Message_Queue__c>{
            message(records[0].Id, agent.Id, 'INITIAL_AGENT', 'Sent', OPENS.addMinutes(15)),
            message(records[1].Id, agent.Id, 'INITIAL_AGENT', 'Sent', OPENS.addMinutes(15)),
            message(records[2].Id, agent.Id, 'PORTAL_REMINDER:2', 'Sent', OPENS.addMinutes(15)),
            message(records[3].Id, agent.Id, 'PORTAL_REMINDER:0', 'Sent', OPENS.addMinutes(15))
        };
        insert as system evidence;
        for (Integer index = 0; index < records.size(); index++) {
            Test.setCreatedDate(records[index].Id, index == 0 ? OPENS.addMinutes(16) : OPENS);
            Test.setCreatedDate(evidence[index].Id, index == 1 ? OPENS.addMinutes(16) : OPENS);
        }
        Map<Id, Lead> before = leads(new Map<Id, Lead>(records).keySet());
        List<VpcsReferralHoursAdoption.LeadRequest> requests = new List<VpcsReferralHoursAdoption.LeadRequest>();
        for (Integer index = 0; index < records.size(); index++) {
            requests.add(leadRequest(before.get(records[index].Id), index < 2 ? evidence[index].Id : null,
                index < 2 ? null : evidence[index].Id));
        }
        System.runAs(user(OPERATOR)) {
            for (VpcsReferralHoursAdoption.Result result : VpcsReferralHoursAdoption.adoptClocks(requests)) {
                Assert.isTrue(result.outcome.startsWith('Receipt does not match'), result.outcome);
            }
        }
        for (Lead record : leads(before.keySet()).values()) {
            Assert.areEqual(businessFields(before.get(record.Id)), businessFields(record));
            Assert.isNull(record.Referral_Clock_Due_At__c);
            Assert.isNull(record.Referral_Initial_Handoff_At__c);
            Assert.isNull(record.Referral_Clock_Adopted_At__c);
        }
    }

    @IsTest
    static void closedConvertedUrgentUnassignedAndChangedRecordsKeepTheirState() {
        pausedClock();
        Account agent = partner('Excluded');
        List<Lead> records = new List<Lead>{
            leadFixture('Closed', agent.Id, 'Closed: Duplicate', 0),
            leadFixture('Converted', agent.Id, AWAITING_AGENT, 0),
            leadFixture('Urgent', agent.Id, 'Urgent', 4),
            leadFixture('Unassigned', null, AWAITING_AGENT, 0),
            leadFixture('Clock already set', agent.Id, AWAITING_AGENT, 2),
            leadFixture('Stale modification timestamp', agent.Id, AWAITING_AGENT, 2),
            leadFixture('Stale count', agent.Id, AWAITING_AGENT, 2)
        };
        records[4].Referral_Clock_Adopted_At__c = OPENS;
        records[4].Referral_Clock_Due_At__c = OPENS.addHours(1);
        insertHistoricalLeads(records);
        Map<Id, Lead> before = leads(new Map<Id, Lead>(records).keySet());
        convertLead(before.get(records[1].Id));
        before = leads(before.keySet());

        List<VpcsReferralHoursAdoption.LeadRequest> batch = new List<VpcsReferralHoursAdoption.LeadRequest>();
        for (Lead record : records) {
            batch.add(leadRequest(before.get(record.Id), null, null));
        }
        batch[5].expectedVersion = batch[5].expectedVersion.addSeconds(-1);
        batch[6].expectedReminderCount = 1;
        System.runAs(user(OPERATOR)) {
            List<VpcsReferralHoursAdoption.Result> results = VpcsReferralHoursAdoption.adoptClocks(batch);
            for (Integer index=0; index<4; index++) {
                Assert.isTrue(results[index].outcome.startsWith('Ineligible'));
            }
            Assert.isTrue(results[4].outcome.startsWith('Already has clock state'));
            Assert.isTrue(results[5].outcome.startsWith('Concurrent change'));
            Assert.isTrue(results[6].outcome.startsWith('Concurrent change'));
        }
        for (Lead record : leads(before.keySet()).values()) {
            Lead old = before.get(record.Id);
            Assert.areEqual(businessFields(old), businessFields(record));
            Assert.areEqual(old.Referral_Clock_Adopted_At__c, record.Referral_Clock_Adopted_At__c);
            Assert.areEqual(old.Referral_Clock_Due_At__c, record.Referral_Clock_Due_At__c);
        }
    }

    @IsTest
    static void pendingInitialRowsCannotBecomeAnAdoptedClock() {
        pausedClock();
        Account agent = partner('Pending');
        List<Lead> records = new List<Lead>();
        List<String> queueStates = new List<String>{'New','Processing','Held'};
        for (String queueState : queueStates) {
            records.add(leadFixture('Pending '+queueState, agent.Id, AWAITING_AGENT, 0));
        }
        insertHistoricalLeads(records);
        List<SMS_Message_Queue__c> rows = new List<SMS_Message_Queue__c>();
        for (Integer index=0; index<records.size(); index++) {
            rows.add(message(records[index].Id, agent.Id, 'INITIAL_AGENT', queueStates[index], null));
        }
        insert as system rows;
        Map<Id, Lead> before = leads(new Map<Id, Lead>(records).keySet());
        List<VpcsReferralHoursAdoption.LeadRequest> requests = new List<VpcsReferralHoursAdoption.LeadRequest>();
        for (Lead record : before.values()) {
            requests.add(leadRequest(record, null, null));
        }
        System.runAs(user(OPERATOR)) {
            List<VpcsReferralHoursAdoption.Result> results = VpcsReferralHoursAdoption.adoptClocks(requests);
            for (VpcsReferralHoursAdoption.Result result : results) {
                Assert.isTrue(result.outcome.startsWith('Initial or reminder delivery remains unsent or uncertain'));
            }
        }
        for (Lead record : leads(before.keySet()).values()) {
            Assert.isNull(record.Referral_Clock_Adopted_At__c);
            Assert.isNull(record.Referral_Clock_Due_At__c);
        }
        Map<Id, SMS_Message_Queue__c> after = queueRows(new Map<Id, SMS_Message_Queue__c>(rows).keySet());
        for (SMS_Message_Queue__c row : rows) {
            Assert.areEqual(row.Status__c, after.get(row.Id).Status__c);
            Assert.isNull(after.get(row.Id).Notification_Event__c);
        }
    }

    @IsTest
    static void adoptsOnlyUnclaimedNewSmsAndPreservesEvidenceAndOriginalDue() {
        pausedClock();
        Account agent = partner('Queue');
        Lead record = leadFixture('Queue', agent.Id, AWAITING_AGENT, 0);
        insertHistoricalLeads(new List<Lead>{record});
        List<SMS_Message_Queue__c> rows = new List<SMS_Message_Queue__c>{
            message(record.Id, agent.Id, 'INITIAL_AGENT', 'New', null),
            message(record.Id, agent.Id, 'STATUS:0:2026-11-24', 'New', null),
            message(record.Id, agent.Id, 'PORTAL_REMINDER:3', 'Sent', OPENS),
            message(record.Id, agent.Id, 'PORTAL_REMINDER:4', 'Held', null),
            message(record.Id, agent.Id, 'STATUS:0:2026-11-25', 'Processing', null),
            message(record.Id, agent.Id, 'STATUS:0:2026-11-26', 'New', null),
            message(record.Id, agent.Id, 'STATUS:0:2026-11-27', 'New', null)
        };
        rows[0].Original_Due_At__c = OPENS.addMinutes(16);
        rows[5].Message_Id__c = 'unresolved-provider-observation';
        insert as system rows;
        Test.setCreatedDate(rows[1].Id, OPENS.addMinutes(30));
        Map<Id, SMS_Message_Queue__c> before = queueRows(new Map<Id, SMS_Message_Queue__c>(rows).keySet());
        List<VpcsReferralHoursAdoption.QueueRequest> requests = new List<VpcsReferralHoursAdoption.QueueRequest>();
        for (SMS_Message_Queue__c row : rows) {
            requests.add(queueRequest(before.get(row.Id)));
        }
        requests[6].expectedVersion = requests[6].expectedVersion.addSeconds(-1);

        System.runAs(user(OPERATOR)) {
            VpcsReferralPolicy.testEnabled = false;
            try {
                VpcsReferralHoursAdoption.adoptUnsent(requests);
                Assert.fail('Unsent migration requires the policy to be enabled under the dispatch pause.');
            } catch (VpcsReferralHoursAdoption.AdoptionException failure) {
                Assert.isTrue(failure.getMessage().contains('Enable the new policy'));
            }
            VpcsReferralPolicy.testEnabled = true;
            List<VpcsReferralHoursAdoption.Result> outcomes = VpcsReferralHoursAdoption.adoptUnsent(requests);
            Assert.isTrue(outcomes[0].outcome.startsWith('Adopted unsent'));
            Assert.isTrue(outcomes[1].outcome.startsWith('Adopted unsent'));
            for (Integer index=2; index<6; index++) {
                Assert.isTrue(outcomes[index].outcome.contains('preserved'));
            }
            Assert.isTrue(outcomes[6].outcome.startsWith('Concurrent change'));
        }

        Map<Id, SMS_Message_Queue__c> after = queueRows(before.keySet());
        Assert.areEqual(OPENS.addMinutes(16), after.get(rows[0].Id).Original_Due_At__c);
        Assert.areEqual(OPENS.addMinutes(30), after.get(rows[1].Id).Original_Due_At__c);
        for (Integer index=0; index<rows.size(); index++) {
            SMS_Message_Queue__c old = before.get(rows[index].Id);
            SMS_Message_Queue__c current = after.get(rows[index].Id);
            Assert.areEqual(messageEvidence(old), messageEvidence(current));
            if (index<2) {
                Assert.isNotNull(current.Notification_Event__c);
                Assert.areEqual(old.Event_Key__c, current.Notification_Event__r.Event_Key__c);
            } else {
                Assert.areEqual(old.Original_Due_At__c, current.Original_Due_At__c);
                Assert.areEqual(old.Eligible_At__c, current.Eligible_At__c);
                Assert.isNull(current.Notification_Event__c);
            }
        }
        System.runAs(user(OPERATOR)) {
            Assert.isTrue(VpcsReferralHoursAdoption.adoptUnsent(new List<VpcsReferralHoursAdoption.QueueRequest>{
                queueRequest(after.get(rows[0].Id))
            })[0].outcome.contains('already adopted'));
        }
    }

    @IsTest
    static void pendingOrUncertainEmailBlocksAClockEvenWithoutAnSmsRow() {
        pausedClock();
        Account agent = partner('Email reconciliation');
        List<String> states = new List<String>{'Pending', 'Processing', 'Held', 'Canceled', 'Canceled'};
        List<Lead> records = new List<Lead>();
        for (Integer index = 0; index < states.size(); index++) {
            records.add(leadFixture('Email evidence ' + index, agent.Id, AWAITING_AGENT, 1));
        }
        insertHistoricalLeads(records);
        List<Vpcs_Notification_Event__c> events = new List<Vpcs_Notification_Event__c>();
        for (Integer index = 0; index < states.size(); index++) {
            Lead source = records[index];
            String token = index == 1 ? 'PORTAL_REMINDER:1' : 'INITIAL_AGENT';
            Vpcs_Notification_Event__c event = VpcsNotificationEvent.event(source.Id, agent.Id, token, 'AGENT',
                source.Status, null, OPENS);
            if (index == 3) {
                event.Reconciliation_Required__c = true;
                event.Source_Record_Id__c = String.valueOf(source.Id).left(15);
            }
            events.add(event);
        }
        insert as system events;
        List<Vpcs_Notification_Email__c> notices = new List<Vpcs_Notification_Email__c>();
        for (Integer index = 0; index < states.size(); index++) {
            notices.add(new Vpcs_Notification_Email__c(Notification_Event__c=events[index].Id,
                Delivery_Key__c=events[index].Event_Key__c + ':email', Action_Name__c='synthetic', Status__c=states[index]));
        }
        insert as system notices;
        Map<Id, Lead> before = leads(new Map<Id, Lead>(records).keySet());
        List<VpcsReferralHoursAdoption.LeadRequest> requests = new List<VpcsReferralHoursAdoption.LeadRequest>();
        for (Lead record : records) requests.add(leadRequest(before.get(record.Id), null, null));
        System.runAs(user(OPERATOR)) {
            List<VpcsReferralHoursAdoption.Result> results = VpcsReferralHoursAdoption.adoptClocks(requests);
            for (Integer index = 0; index < 4; index++) {
                Assert.isTrue(results[index].outcome.contains('reconcile it before adopting'));
            }
            Assert.isTrue(results[4].outcome.startsWith('Clock adopted'), results[4].outcome);
        }
        Map<Id, Lead> after = leads(before.keySet());
        for (Integer index = 0; index < 4; index++) {
            Lead current = after.get(records[index].Id);
            Assert.areEqual(businessFields(before.get(current.Id)), businessFields(current));
            Assert.isNull(current.Referral_Clock_Due_At__c);
            Assert.isNull(current.Referral_Clock_Adopted_At__c);
        }
        Assert.areEqual(NEXT_OPEN.addHours(1), after.get(records[4].Id).Referral_Clock_Due_At__c);
        Assert.areEqual(0, Limits.getCallouts());
        Assert.areEqual(0, Limits.getEmailInvocations());
    }

    @IsTest
    static void previouslyAttemptedNewRowsAndLegacyCountedRemindersCannotReplay() {
        pausedClock();
        Account agent = partner('Uncertain');
        Lead record = leadFixture('Already counted reminder', agent.Id, AWAITING_AGENT, 2);
        insertHistoricalLeads(new List<Lead>{record});
        List<SMS_Message_Queue__c> rows = new List<SMS_Message_Queue__c>();
        for (Integer index=0; index<4; index++) {
            rows.add(message(record.Id, agent.Id, 'STATUS:0:2026-11-'+(20+index), 'New', null));
        }
        rows[0].Last_Attempt_At__c = OPENS;
        rows[1].Retry_Count__c = 1;
        rows[2].Provider_Status__c = 'accepted';
        rows[3].Sent_At__c = OPENS;
        rows.add(message(record.Id, agent.Id, 'PORTAL_REMINDER:2', 'New', null));
        insert as system rows;
        Map<Id,SMS_Message_Queue__c> before = queueRows(new Map<Id,SMS_Message_Queue__c>(rows).keySet());
        Lead leadBefore = leads(new Set<Id>{record.Id}).get(record.Id);
        List<VpcsReferralHoursAdoption.QueueRequest> batch = new List<VpcsReferralHoursAdoption.QueueRequest>();
        for (SMS_Message_Queue__c row : rows) batch.add(queueRequest(before.get(row.Id)));
        System.runAs(user(OPERATOR)) {
            List<VpcsReferralHoursAdoption.Result> outcomes = VpcsReferralHoursAdoption.adoptUnsent(batch);
            for (Integer index=0; index<4; index++) Assert.isTrue(outcomes[index].outcome.contains('preserved'));
            Assert.isTrue(outcomes[4].outcome.startsWith('Legacy reminder held'));
            Assert.isTrue(VpcsReferralHoursAdoption.adoptClocks(new List<VpcsReferralHoursAdoption.LeadRequest>{
                leadRequest(leadBefore, null, null)
            })[0].outcome.contains('reconcile it before adopting'));
        }
        Map<Id,SMS_Message_Queue__c> after = queueRows(before.keySet());
        for (Integer index=0; index<4; index++) {
            Assert.areEqual(messageEvidence(before.get(rows[index].Id)), messageEvidence(after.get(rows[index].Id)));
            Assert.isNull(after.get(rows[index].Id).Notification_Event__c);
        }
        SMS_Message_Queue__c held = after.get(rows[4].Id);
        Assert.areEqual('Held', held.Status__c);
        Assert.areEqual(before.get(held.Id).Event_Key__c, held.Event_Key__c);
        Assert.isNull(held.Notification_Event__c);
        Lead unchanged = leads(new Set<Id>{record.Id}).get(record.Id);
        Assert.areEqual(businessFields(leadBefore), businessFields(unchanged));
        Assert.isNull(unchanged.Referral_Clock_Due_At__c);
        Assert.areEqual(0, Limits.getCallouts());
        Assert.areEqual(0, Limits.getEmailInvocations());
    }

    @IsTest
    static void fixedActivationAndReceiptChronologyAreVerifiedBeforeWriting() {
        pausedClock();
        Account agent = partner('Chronology');
        Lead record = leadFixture('Chronology', agent.Id, AWAITING_AGENT, 2);
        insertHistoricalLeads(new List<Lead>{record});
        SMS_Message_Queue__c initial = message(record.Id, agent.Id, 'INITIAL_AGENT', 'Sent', OPENS.addHours(2));
        SMS_Message_Queue__c reminder = message(record.Id, agent.Id, 'PORTAL_REMINDER:2', 'Sent', OPENS.addHours(1));
        insert as system new List<SMS_Message_Queue__c>{initial, reminder};
        Test.setCreatedDate(record.Id, OPENS.addHours(-1));
        Test.setCreatedDate(initial.Id, OPENS);
        Test.setCreatedDate(reminder.Id, OPENS);
        Lead before = leads(new Set<Id>{record.Id}).get(record.Id);
        VpcsReferralHoursAdoption.LeadRequest request = leadRequest(before, initial.Id, reminder.Id);
        System.runAs(user(OPERATOR)) {
            request.activationAt = ACTIVATES.addSeconds(1);
            expectLeadFailure(new List<VpcsReferralHoursAdoption.LeadRequest>{request}, 'recorded cutover activation');
            request.activationAt = ACTIVATES.addMinutes(-16);
            expectLeadFailure(new List<VpcsReferralHoursAdoption.LeadRequest>{request}, 'recorded cutover activation');
            request.activationAt = ACTIVATES;
            Assert.isTrue(VpcsReferralHoursAdoption.adoptClocks(new List<VpcsReferralHoursAdoption.LeadRequest>{request})[0]
                .outcome.startsWith('Receipt chronology is inconsistent'));
        }
        Lead unchanged = leads(new Set<Id>{record.Id}).get(record.Id);
        Assert.areEqual(businessFields(before), businessFields(unchanged));
        Assert.isNull(unchanged.Referral_Clock_Due_At__c);
    }

    @IsTest
    static void malformedHistoricalKeysAreReportedWithoutRollingBackValidRows() {
        pausedClock();
        Account agent = partner('Malformed');
        Lead record = leadFixture('Malformed', agent.Id, AWAITING_AGENT, 0);
        insertHistoricalLeads(new List<Lead>{record});
        List<SMS_Message_Queue__c> rows = new List<SMS_Message_Queue__c>{
            message(record.Id, agent.Id, 'INITIAL_AGENT', 'New', null),
            message(record.Id, agent.Id, 'STATUS:bad:not-a-date', 'New', null),
            message(record.Id, agent.Id, 'UNSUPPORTED', 'New', null)
        };
        insert as system rows;
        Map<Id,SMS_Message_Queue__c> before = queueRows(new Map<Id,SMS_Message_Queue__c>(rows).keySet());
        List<VpcsReferralHoursAdoption.QueueRequest> batch = new List<VpcsReferralHoursAdoption.QueueRequest>();
        for (SMS_Message_Queue__c row : rows) batch.add(queueRequest(before.get(row.Id)));
        System.runAs(user(OPERATOR)) {
            List<VpcsReferralHoursAdoption.Result> outcomes = VpcsReferralHoursAdoption.adoptUnsent(batch);
            Assert.isTrue(outcomes[0].outcome.startsWith('Adopted unsent'));
            Assert.isTrue(outcomes[1].outcome.startsWith('Unsupported or malformed'));
            Assert.isTrue(outcomes[2].outcome.startsWith('Unsupported or malformed'));
        }
        Map<Id,SMS_Message_Queue__c> after = queueRows(before.keySet());
        Assert.isNotNull(after.get(rows[0].Id).Notification_Event__c);
        for (Integer index=1; index<3; index++) {
            Assert.isNull(after.get(rows[index].Id).Notification_Event__c);
            Assert.areEqual(messageEvidence(before.get(rows[index].Id)), messageEvidence(after.get(rows[index].Id)));
        }
    }

    @IsTest
    static void adoptionVerifiesExactCurrentAssignmentWithoutStartingOutreach() {
        pausedClock();
        Account active = partner('Active Adoption'), inactive = partner('Inactive Adoption');
        update as system new Account(Id=active.Id, Active_on_Website__pc=true);
        Lead first = leadFixture('Proof Active',active.Id,'New:_Not_Contacted',0);
        Lead second = leadFixture('Proof Review',inactive.Id,'New:_Not_Contacted',0);
        List<Lead> fixture = new List<Lead>{first,second};
        VpcsReferralPolicy.testEnabled=false;
        insert as system fixture;
        VpcsReferralPolicy.testEnabled=true;
        Set<Id> ids = new Map<Id,Lead>(fixture).keySet();
        List<VpcsReferralHoursAdoption.AssignmentRequest> requests = new List<VpcsReferralHoursAdoption.AssignmentRequest>();
        for (Lead row : [SELECT Id,Agent__c,OwnerId,SystemModstamp,Status,Destination_State__c FROM Lead WHERE Id IN :ids WITH SYSTEM_MODE]) {
            VpcsCustomerRouting.testBindings = new Map<String,VpcsCustomerRouting.Binding>{'BETH'=>
                new VpcsCustomerRouting.Binding(row.OwnerId,'+17195550141',null,null)};
            VpcsReferralHoursAdoption.AssignmentRequest request = new VpcsReferralHoursAdoption.AssignmentRequest();
            request.recordId=row.Id; request.expectedOwner=row.OwnerId; request.expectedStatus=row.Status;
            request.expectedAgent=row.Agent__c; request.expectedVersion=row.SystemModstamp;
            request.expectedDestination=row.Destination_State__c;
            requests.add(request);
        }
        Test.startTest();
        System.runAs(user(OPERATOR)) {
            List<VpcsReferralHoursAdoption.Result> results=VpcsReferralHoursAdoption.adoptAssignments(requests);
            Assert.areEqual(2,results.size());
        }
        Test.stopTest();
        Map<Id,Lead> after = new Map<Id,Lead>([SELECT Id,Referral_Validated_Agent_Id__c,Referral_Clock_Due_At__c
            FROM Lead WHERE Id IN :ids WITH SYSTEM_MODE]);
        Assert.areEqual(String.valueOf(active.Id),after.get(first.Id).Referral_Validated_Agent_Id__c);
        Assert.isNull(after.get(second.Id).Referral_Validated_Agent_Id__c);
        Assert.isNull(after.get(first.Id).Referral_Clock_Due_At__c);
        Assert.areEqual(0,[SELECT COUNT() FROM SMS_Message_Queue__c WHERE Related_Lead__c IN :ids WITH SYSTEM_MODE]);
    }

    private static void pausedClock() {
        VpcsRegionalDispatchControl.testBindings = new Map<String, Boolean>{'BETH'=>false, 'STEPHANIE'=>false};
        VpcsReferralPolicy.testEnabled = true;
        VpcsReferralHours.useTestCalendar = true;
        VpcsReferralHours.testCalendar = new MigrationCalendar();
        VpcsReferralHours.testNow = ACTIVATES;
        VpcsNotificationEmail.suppressWake = true;
    }

    private static void expectLeadFailure(List<VpcsReferralHoursAdoption.LeadRequest> batch, String message) {
        try {
            VpcsReferralHoursAdoption.adoptClocks(batch);
            Assert.fail('Expected adoption to fail: ' + message);
        } catch (VpcsReferralHoursAdoption.AdoptionException failure) {
            Assert.isTrue(failure.getMessage().contains(message), failure.getMessage());
        }
    }

    private static User userFixture(String alias) {
        return new User(Alias=alias, LastName='Synthetic Working Hours Adoption', Email=alias+'@example.test',
            Username=UserInfo.getOrganizationId()+'.'+System.now().getTime()+'.'+alias+'@example.test',
            ProfileId=UserInfo.getProfileId(), TimeZoneSidKey='America/Los_Angeles', LocaleSidKey='en_US',
            EmailEncodingKey='UTF-8', LanguageLocaleKey='en_US');
    }

    private static User user(String alias) {
        return [SELECT Id FROM User WHERE Alias=:alias AND LastName='Synthetic Working Hours Adoption' WITH SYSTEM_MODE LIMIT 1];
    }

    private static void insertHistoricalLeads(List<Lead> records) {
        // These records existed before the assignment producer was activated.
        VpcsReferralPolicy.testEnabled = false;
        try {
            insert as system records;
        } finally {
            VpcsReferralPolicy.testEnabled = true;
        }
    }

    private static Account partner(String marker) {
        Id recordType = Account.SObjectType.getDescribe().getRecordTypeInfosByDeveloperName().get('PersonAccountAgent').getRecordTypeId();
        Account record = new Account(RecordTypeId=recordType, FirstName='Synthetic', LastName='Hours '+marker,
            PersonMobilePhone='+17195550100');
        insert as system record;
        return record;
    }

    private static Lead leadFixture(String marker, Id agent, String status, Decimal count) {
        Id recordType = Lead.SObjectType.getDescribe().getRecordTypeInfosByDeveloperName().get('Customer').getRecordTypeId();
        return new Lead(RecordTypeId=recordType, LastName='Synthetic Hours Adoption '+marker, Company='Synthetic',
            Agent__c=agent, Destination_State__c='CO', Status=status, WebToLead__c=false,
            Speed_To_Lead_Reminder_Count__c=count, Last_Speed_To_Lead_Reminder__c=OPENS,
            Next_Contact_Date__c=Date.today().addDays(2));
    }

    private static Map<Id, Lead> leads(Set<Id> ids) {
        return new Map<Id, Lead>([SELECT Id, SystemModstamp, IsConverted, OwnerId, Agent__c, Status, Company,
            Next_Contact_Date__c, Routing_Status_Sequence__c, Referral_Initial_Handoff_At__c, Referral_Clock_Adopted_At__c,
            Referral_Clock_Due_At__c, Referral_Clock_Issue__c, Referral_Held__c, Speed_To_Lead_Reminder_Count__c,
            Last_Speed_To_Lead_Reminder__c FROM Lead WHERE Id IN :ids WITH SYSTEM_MODE]);
    }

    private static void convertLead(Lead record) {
        Database.LeadConvert conversion = new Database.LeadConvert();
        conversion.setLeadId(record.Id);
        conversion.setOwnerId(record.OwnerId);
        conversion.setConvertedStatus([SELECT ApiName FROM LeadStatus WHERE IsConverted=true WITH SYSTEM_MODE LIMIT 1].ApiName);
        conversion.setOpportunityName('Synthetic Working Hours Adoption Conversion');
        Assert.isTrue(Database.convertLead(conversion, AccessLevel.SYSTEM_MODE).isSuccess());
    }

    private static VpcsReferralHoursAdoption.LeadRequest leadRequest(Lead source, Id first, Id latest) {
        VpcsReferralHoursAdoption.LeadRequest request = new VpcsReferralHoursAdoption.LeadRequest();
        request.recordId = source.Id;
        request.expectedVersion = source.SystemModstamp;
        request.expectedReminderCount = source.Speed_To_Lead_Reminder_Count__c;
        request.activationAt = ACTIVATES;
        request.initialReceiptId = first;
        request.latestReminderReceiptId = latest;
        return request;
    }

    private static List<Object> businessFields(Lead record) {
        return new List<Object>{record.IsConverted, record.OwnerId, record.Agent__c, record.Status, record.Company,
            record.Next_Contact_Date__c, record.Routing_Status_Sequence__c, record.Referral_Held__c,
            record.Speed_To_Lead_Reminder_Count__c, record.Last_Speed_To_Lead_Reminder__c};
    }

    private static SMS_Message_Queue__c message(Id leadId, Id agentId, String token, String state, Datetime sentAt) {
        return new SMS_Message_Queue__c(Related_Lead__c=leadId, Related_Partner__c=agentId, Status__c=state,
            Event_Key__c=leadId+':'+token+':'+agentId, From_Phone_Number__c='+17192495359', To_Phone_Number__c='+17195550100',
            Message__c='Synthetic adoption fixture', Last_Attempt_At__c=state=='Processing' ? OPENS : null,
            Claim_Job_Id__c=state=='Processing' ? '707000000000001' : null, Retry_Count__c=state=='New' ? 0 : 1,
            Success__c=sentAt!=null, Sent_At__c=sentAt, Message_Id__c=sentAt==null ? null : 'test-provider-'+leadId+'-'+token,
            Provider_Status__c=sentAt==null ? null : 'delivered');
    }

    private static Map<Id, SMS_Message_Queue__c> queueRows(Set<Id> ids) {
        return new Map<Id, SMS_Message_Queue__c>([SELECT Id, SystemModstamp, CreatedDate, Status__c, Retry_Count__c,
            Claim_Job_Id__c, Last_Attempt_At__c, Success__c, Event_Key__c, Provider_Status__c, Message_Id__c, Sent_At__c,
            Original_Due_At__c, Eligible_At__c, Notification_Event__c, Notification_Event__r.Event_Key__c
            FROM SMS_Message_Queue__c WHERE Id IN :ids WITH SYSTEM_MODE]);
    }

    private static VpcsReferralHoursAdoption.QueueRequest queueRequest(SMS_Message_Queue__c row) {
        VpcsReferralHoursAdoption.QueueRequest request = new VpcsReferralHoursAdoption.QueueRequest();
        request.recordId = row.Id;
        request.expectedVersion = row.SystemModstamp;
        return request;
    }

    private static List<Object> messageEvidence(SMS_Message_Queue__c row) {
        return new List<Object>{row.CreatedDate, row.Event_Key__c, row.Status__c, row.Retry_Count__c,
            row.Last_Attempt_At__c, row.Claim_Job_Id__c, row.Success__c, row.Provider_Status__c, row.Message_Id__c, row.Sent_At__c};
    }

    private class MigrationCalendar implements VpcsReferralHours.Calendar {
        public Boolean isWithin(Datetime at) {
            return (at >= OPENS && at < ACTIVATES) || (at >= NEXT_OPEN && at < NEXT_OPEN.addHours(8));
        }
        public Datetime nextOpening(Datetime at) {
            return isWithin(at) ? at : (at < OPENS ? OPENS : NEXT_OPEN);
        }
        public Datetime addWorking(Datetime at, Long durationMs) {
            return Datetime.newInstance(nextOpening(at).getTime() + durationMs);
        }
        public Long workingBetween(Datetime startAt, Datetime endAt) {
            return endAt.getTime() - startAt.getTime();
        }
    }
}
