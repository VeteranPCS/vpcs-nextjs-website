@IsTest
private class VpcsWorkingHoursSmsTest {
    private static final String CLAIM_15 = '707000000000001';
    private static final Id CLAIM_18 = '707000000000001AAA';
    private static final Datetime OPENS = Datetime.newInstanceGmt(2026, 11, 28, 17, 0, 0);
    private static final Datetime CLOSES = OPENS.addHours(8);
    private static final Datetime NEXT_OPEN = OPENS.addDays(1);
    private static final String FROM_PHONE = '+17192495359';
    private static final String TO_PHONE = '+17195550100';
    private static final String AGENT_EMAIL = 'sms.working.hours@example.test';

    @TestSetup
    static void setupRows() {
        VpcsReferralPolicy.testEnabled = false;
        Id agentType = Account.SObjectType.getDescribe().getRecordTypeInfosByDeveloperName()
            .get('PersonAccountAgent').getRecordTypeId();
        Account agent = new Account(RecordTypeId=agentType, FirstName='Synthetic', LastName='Working Hours SMS',
            PersonMobilePhone=TO_PHONE, PersonEmail=AGENT_EMAIL, Active_on_Website__pc=true);
        insert as system agent;
        Id customer = Lead.SObjectType.getDescribe().getRecordTypeInfosByDeveloperName().get('Customer').getRecordTypeId();
        List<Lead> leads = new List<Lead>();
        for (String marker : new List<String>{'Accepted', 'Boundary', 'Future', 'HeldStatus', 'Unlinked', 'Initial', 'InitialAttempted'}) {
            Boolean initial = marker.startsWith('Initial');
            leads.add(new Lead(RecordTypeId=customer, LastName='Hours SMS ' + marker, Company='VeteranPCS',
                Status=marker == 'InitialAttempted' ? 'New:_Attempted' : 'New:_Not_Contacted',
                Destination_State__c='CO', Agent__c=agent.Id, Agent_Email__c=AGENT_EMAIL,
                Referral_Initial_Handoff_At__c=initial ? null : OPENS, Last_Speed_To_Lead_Reminder__c=initial ? null : OPENS,
                Referral_Clock_Due_At__c=initial ? null : OPENS.addHours(1), Referral_Held__c=(marker == 'HeldStatus')));
        }
        insert as system leads;
        List<Lead> webLeads = new List<Lead>();
        for (Lead record : leads) {
            if (record.LastName.startsWith('Hours SMS Initial')) {
                webLeads.add(new Lead(Id=record.Id, WebToLead__c=true));
            }
        }
        update as system webLeads;
        Map<Id, Lead> current = VpcsNotificationEvent.loadLeads(new Map<Id, Lead>(leads).keySet(), false);
        List<Vpcs_Notification_Event__c> events = new List<Vpcs_Notification_Event__c>();
        List<SMS_Message_Queue__c> rows = new List<SMS_Message_Queue__c>();
        for (Lead record : current.values()) {
            Boolean heldStatus = record.LastName.endsWith('HeldStatus');
            Boolean future = record.LastName.endsWith('Future');
            Boolean unlinked = record.LastName.endsWith('Unlinked');
            Boolean initial = record.LastName.startsWith('Hours SMS Initial');
            Decimal sequence = VpcsRegionalStatusSequence.value(record.Routing_Status_Sequence__c);
            String token = heldStatus ? VpcsRegionalStatusSequence.eventKey(sequence, OPENS.dateGmt()) :
                (initial ? 'INITIAL_AGENT' : 'PORTAL_REMINDER:1');
            String nextContact = heldStatus ? VpcsRegionalStatusMessages.nextContactSnapshot(record.Next_Contact_Date__c) : null;
            Datetime eligible = future ? NEXT_OPEN : OPENS.addHours(1);
            Vpcs_Notification_Event__c item = VpcsNotificationEvent.event(
                record.Id, agent.Id, token, 'AGENT', record.Status, nextContact, eligible, sequence,
                VpcsNotificationEvent.assignmentVersion(record));
            if (!unlinked) {
                events.add(item);
            }
            Boolean claimed = !future && !unlinked;
            rows.add(new SMS_Message_Queue__c(Event_Key__c=item.Event_Key__c, Related_Lead__c=record.Id,
                Related_Partner__c=agent.Id, Eligible_At__c=eligible, Expected_Next_Contact__c=nextContact,
                Message__c='Synthetic working-hours SMS', From_Phone_Number__c=FROM_PHONE,
                To_Phone_Number__c=TO_PHONE, Status__c=claimed ? 'Processing' : 'New',
                Claim_Job_Id__c=claimed ? CLAIM_15 : null, Retry_Count__c=claimed ? 1 : 0,
                Last_Attempt_At__c=claimed ? System.now() : null));
        }
        Map<String, Id> eventIds = VpcsNotificationEvent.register(events);
        for (SMS_Message_Queue__c row : rows) {
            row.Notification_Event__c = eventIds.get(row.Event_Key__c);
        }
        insert as system rows;

        enabledAt(OPENS.addHours(1));
        VpcsNotificationEmail.suppressWake = true;
        VpcsNotificationEmail.Request notice = new VpcsNotificationEmail.Request();
        notice.recordId = String.valueOf(find('InitialAttempted').Related_Lead__c);
        notice.partnerId = String.valueOf(agent.Id);
        notice.recipientRole = 'AGENT';
        notice.purpose = VpcsNotificationEvent.INITIAL_AGENT;
        notice.eventKey = VpcsNotificationEvent.INITIAL_AGENT;
        notice.actionName = 'Lead.New_Lead_Alert_to_Agent_V2';
        List<VpcsNotificationEmail.Result> enrolled = VpcsNotificationEmail.enqueueRequests(
            new List<VpcsNotificationEmail.Request>{notice}
        );
        System.assertEquals(true, enrolled[0].queued);
    }

    @IsTest
    static void attemptedLeadReceivesInformationalEmailWithoutAnAcceptanceTextOrClock() {
        Datetime smsAt = OPENS.addHours(2);
        enabledAt(smsAt);
        Test.setMock(HttpCalloutMock.class, new Provider('queued', false));
        SMS_Message_Queue__c notice = find('InitialAttempted');
        Id eventId = notice.Notification_Event__c;
        String sourceId = String.valueOf(notice.Related_Lead__c);
        Vpcs_Notification_Email__c delivery = [SELECT Id, Notification_Event__c FROM Vpcs_Notification_Email__c
            WHERE Action_Record_Id__c = :sourceId WITH SYSTEM_MODE LIMIT 1];
        System.assertEquals(eventId, delivery.Notification_Event__c);

        Test.startTest();
        VpcsRegionalSmsWorker.settle(CLAIM_18, new Set<Id>{notice.Id});
        System.assertEquals(0, Limits.getCallouts());
        notice = find('InitialAttempted');
        System.assertEquals('Canceled', notice.Status__c);
        System.assertEquals(null, notice.Message_Id__c);
        System.assertEquals(null, notice.Notification_Event__r.First_Released_At__c);

        // The paired email can acknowledge earlier and settle its transaction later.
        Datetime emailAt = smsAt.addMinutes(-1);
        VpcsReferralHours.testNow = emailAt;
        update as system new Vpcs_Notification_Email__c(Id=delivery.Id, Status__c='Processing',
            Claim_Job_Id__c=CLAIM_15, Last_Attempt_At__c=emailAt);
        VpcsNotificationEmail.testOutcomes = new Map<Id, String>{delivery.Id=>'Accepted'};
        VpcsNotificationEmail.settle(CLAIM_18, new Set<Id>{delivery.Id});
        Test.stopTest();

        delivery = [SELECT Status__c, Released_At__c, Notification_Event__r.First_Released_At__c,
            Notification_Event__r.Reconciliation_Required__c FROM Vpcs_Notification_Email__c
            WHERE Id=:delivery.Id WITH SYSTEM_MODE];
        System.assertEquals('Accepted', delivery.Status__c);
        System.assertEquals(emailAt, delivery.Released_At__c);
        System.assertEquals(null, delivery.Notification_Event__r.First_Released_At__c);
        System.assertEquals(false, delivery.Notification_Event__r.Reconciliation_Required__c);
        Lead lead = [SELECT Status, Referral_Initial_Handoff_At__c, Referral_Clock_Adopted_At__c,
            Referral_Clock_Due_At__c, Last_Speed_To_Lead_Reminder__c, Referral_Clock_Issue__c,
            Speed_To_Lead_Reminder_Count__c FROM Lead WHERE Id=:notice.Related_Lead__c WITH SYSTEM_MODE];
        System.assertEquals('New:_Attempted', lead.Status);
        System.assertEquals(null, lead.Referral_Initial_Handoff_At__c);
        System.assertEquals(null, lead.Referral_Clock_Adopted_At__c);
        System.assertEquals(null, lead.Referral_Clock_Due_At__c);
        System.assertEquals(null, lead.Last_Speed_To_Lead_Reminder__c);
        System.assertEquals(null, lead.Referral_Clock_Issue__c);
        System.assertEquals(0, VpcsReferralClock.reminderCount(lead));
    }

    @IsTest
    static void statusTransitionHonorsInFlightClaimAndCancelsAWaitingText() {
        enabledAt(OPENS.addHours(2));
        Test.setMock(HttpCalloutMock.class, new Provider('queued', false));
        SMS_Message_Queue__c notice = find('Initial');
        Lead attempted = new Lead(Id=notice.Related_Lead__c, Status='New:_Attempted');
        Database.SaveResult racing = Database.update(attempted, false, AccessLevel.SYSTEM_MODE);
        Assert.isFalse(racing.isSuccess(), 'An in-flight provider request serializes the status change.');
        Assert.isTrue(racing.getErrors()[0].getMessage().contains('delivery processing'));
        // A different legal ordering: the text was deferred before any provider request.
        update as system new SMS_Message_Queue__c(Id=notice.Id, Status__c='New', Claim_Job_Id__c=null);
        update as system new Lead(Id=notice.Related_Lead__c, Status='New:_Attempted');

        Test.startTest();
        VpcsRegionalSmsWorker.settle(CLAIM_18, new Set<Id>{notice.Id});
        System.assertEquals(0, Limits.getCallouts());
        Test.stopTest();

        SMS_Message_Queue__c held = find('Initial');
        System.assertEquals('Canceled', held.Status__c);
        System.assertEquals('Referral offer closed.', held.Error_Message__c);
        System.assertEquals(null, held.Message_Id__c);
        System.assertEquals(null, held.Notification_Event__r.First_Released_At__c);
    }

    @IsTest
    static void acceptedReminderAdvancesClockFromActualHandoff() {
        Datetime handoff = OPENS.addHours(2);
        enabledAt(handoff);
        Test.setMock(HttpCalloutMock.class, new Provider('queued', false));
        Id rowId = find('Accepted').Id;
        Test.startTest();
        VpcsRegionalSmsWorker.settle(CLAIM_18, new Set<Id>{rowId});
        System.assertEquals(1, Limits.getCallouts());
        Test.stopTest();

        SMS_Message_Queue__c sent = find('Accepted');
        System.assertEquals('Sent', sent.Status__c);
        System.assertEquals('hours-receipt', sent.Message_Id__c);
        System.assertEquals(1, sent.Retry_Count__c);
        System.assertEquals(handoff, sent.Last_Attempt_At__c);
        System.assertEquals(handoff, sent.Notification_Event__r.First_Released_At__c);
        System.assertEquals(null, sent.Notification_Event__r.First_Captured_At__c);
        Lead lead = [SELECT Speed_To_Lead_Reminder_Count__c, Referral_Clock_Due_At__c
            FROM Lead WHERE Id = :sent.Related_Lead__c WITH SYSTEM_MODE];
        System.assertEquals(1, lead.Speed_To_Lead_Reminder_Count__c);
        System.assertEquals(handoff.addHours(1), lead.Referral_Clock_Due_At__c);
    }

    @IsTest
    static void aLaterWorkerItemAtClosingReturnsToQueueWithoutAnAttempt() {
        enabledAt(CLOSES.addSeconds(-1));
        Test.setMock(HttpCalloutMock.class, new Provider('queued', true));
        Set<Id> rows = new Set<Id>{find('Accepted').Id, find('Boundary').Id};
        Test.startTest();
        VpcsRegionalSmsWorker.settle(CLAIM_18, rows);
        System.assertEquals(1, Limits.getCallouts());
        Test.stopTest();

        Integer sent = 0;
        Integer deferred = 0;
        for (SMS_Message_Queue__c row : [
            SELECT Status__c, Eligible_At__c, Claim_Job_Id__c, Retry_Count__c, Last_Attempt_At__c
            FROM SMS_Message_Queue__c WHERE Id IN :rows WITH SYSTEM_MODE
        ]) {
            if (row.Status__c == 'Sent') {
                sent++;
            } else {
                deferred++;
                System.assertEquals('New', row.Status__c);
                System.assertEquals(NEXT_OPEN, row.Eligible_At__c);
                System.assertEquals(null, row.Claim_Job_Id__c);
                System.assertEquals(0, row.Retry_Count__c);
                System.assertEquals(null, row.Last_Attempt_At__c);
            }
        }
        System.assertEquals(1, sent);
        System.assertEquals(1, deferred);
    }

    @IsTest
    static void captureAloneDoesNotReleaseOrAdvanceTheClock() {
        Datetime capturedAt = OPENS.addHours(2);
        enabledAt(capturedAt);
        VpcsReferralPolicy.testCaptureClock = false;
        SMS_Message_Queue__c row = find('Accepted');
        System.assertNotEquals(null, row.Notification_Event__c);
        Test.startTest();
        VpcsNotificationEvent.recordCaptured(new Map<Id, Datetime>{row.Notification_Event__c => capturedAt});
        Test.stopTest();
        row = find('Accepted');
        System.assertEquals(null, row.Message_Id__c);
        System.assertEquals(null, row.Notification_Event__r.First_Released_At__c);
        System.assertEquals(null, row.Notification_Event__r.First_Captured_At__c);
        Lead lead = [SELECT Referral_Initial_Handoff_At__c, Last_Speed_To_Lead_Reminder__c,
            Speed_To_Lead_Reminder_Count__c, Referral_Clock_Due_At__c
            FROM Lead WHERE Id = :row.Related_Lead__c WITH SYSTEM_MODE];
        System.assertEquals(OPENS, lead.Referral_Initial_Handoff_At__c);
        System.assertEquals(OPENS, lead.Last_Speed_To_Lead_Reminder__c);
        System.assertEquals(0, VpcsReferralClock.reminderCount(lead));
        System.assertEquals(OPENS.addHours(1), lead.Referral_Clock_Due_At__c);
    }

    @IsTest
    static void initialAckAfterCloseStartsOneWorkingHourAtTheNextOpening() {
        Datetime requestAt = CLOSES.addSeconds(-2);
        Datetime ackAt = CLOSES.addSeconds(1);
        Datetime untrustedFuture = CLOSES.addMinutes(5);
        enabledAt(requestAt);
        Test.setMock(HttpCalloutMock.class, new Provider('queued', ackAt, untrustedFuture));
        Id rowId = find('Initial').Id;
        Test.startTest();
        VpcsRegionalSmsWorker.settle(CLAIM_18, new Set<Id>{rowId});
        System.assertEquals(1, Limits.getCallouts());
        Test.stopTest();
        SMS_Message_Queue__c sent = find('Initial');
        System.assertEquals('Sent', sent.Status__c);
        System.assertEquals('hours-receipt', sent.Message_Id__c);
        System.assertEquals(requestAt, sent.Last_Attempt_At__c);
        System.assertEquals(untrustedFuture, sent.Sent_At__c);
        System.assertEquals(ackAt, sent.Notification_Event__r.First_Released_At__c);
        Lead lead = [SELECT Referral_Initial_Handoff_At__c, Referral_Clock_Due_At__c, Speed_To_Lead_Reminder_Count__c
            FROM Lead WHERE Id=:sent.Related_Lead__c WITH SYSTEM_MODE];
        System.assertEquals(ackAt, lead.Referral_Initial_Handoff_At__c);
        System.assertEquals(NEXT_OPEN.addHours(1), lead.Referral_Clock_Due_At__c);
        System.assertEquals(0, VpcsReferralClock.reminderCount(lead));
    }

    @IsTest
    static void reminderAcceptedAfterCloseKeepsReceiptWithoutAdvancingClock() {
        Datetime requestAt = CLOSES.addSeconds(-2);
        Datetime ackAt = CLOSES.addSeconds(1);
        enabledAt(requestAt);
        Test.setMock(HttpCalloutMock.class, new Provider('queued', ackAt, OPENS));
        Id rowId = find('Accepted').Id;
        Test.startTest();
        VpcsRegionalSmsWorker.settle(CLAIM_18, new Set<Id>{rowId});
        System.assertEquals(1, Limits.getCallouts());
        Test.stopTest();
        SMS_Message_Queue__c sent = find('Accepted');
        System.assertEquals('Sent', sent.Status__c);
        System.assertEquals('hours-receipt', sent.Message_Id__c);
        System.assertEquals(requestAt, sent.Last_Attempt_At__c);
        System.assertEquals(ackAt, sent.Notification_Event__r.First_Released_At__c);
        System.assertEquals(true, sent.Notification_Event__r.Reconciliation_Required__c);
        Lead lead = [SELECT Status, Referral_Clock_Due_At__c, Speed_To_Lead_Reminder_Count__c
            FROM Lead WHERE Id=:sent.Related_Lead__c WITH SYSTEM_MODE];
        System.assertEquals('New:_Not_Contacted', lead.Status);
        System.assertEquals(OPENS.addHours(1), lead.Referral_Clock_Due_At__c);
        System.assertEquals(0, VpcsReferralClock.reminderCount(lead));
    }

    @IsTest
    static void validProviderTimeWithinTheAttemptIsUsedEvenWhenAckArrivesAfterClose() {
        Datetime requestAt = CLOSES.addSeconds(-2);
        Datetime providerAt = CLOSES.addSeconds(-1);
        enabledAt(requestAt);
        Test.setMock(HttpCalloutMock.class, new Provider('queued', CLOSES.addSeconds(1), providerAt));
        Id rowId = find('Accepted').Id;
        Test.startTest();
        VpcsRegionalSmsWorker.settle(CLAIM_18, new Set<Id>{rowId});
        Test.stopTest();
        SMS_Message_Queue__c sent = find('Accepted');
        System.assertEquals(providerAt, sent.Notification_Event__r.First_Released_At__c);
        System.assertEquals(false, sent.Notification_Event__r.Reconciliation_Required__c);
        Lead lead = [SELECT Referral_Clock_Due_At__c, Speed_To_Lead_Reminder_Count__c
            FROM Lead WHERE Id=:sent.Related_Lead__c WITH SYSTEM_MODE];
        System.assertEquals(1, lead.Speed_To_Lead_Reminder_Count__c);
        System.assertEquals(NEXT_OPEN.addSeconds(3599), lead.Referral_Clock_Due_At__c);
    }

    @IsTest
    static void missingCalendarHeldLeadAndUnlinkedRowMakeNoProviderRequest() {
        enabledAt(OPENS.addHours(2));
        SMS_Message_Queue__c heldStatus = find('HeldStatus');
        VpcsRegionalSmsWorker.settle(CLAIM_18, new Set<Id>{heldStatus.Id});
        heldStatus = find('HeldStatus');
        System.assertEquals('New', heldStatus.Status__c);
        System.assertEquals(0, heldStatus.Retry_Count__c);
        System.assert(heldStatus.Error_Message__c.contains('notification hold'));

        Id unlinkedId = find('Unlinked').Id;
        VpcsRegionalSmsWorker.claim(new Set<Id>{unlinkedId});
        SMS_Message_Queue__c unlinked = find('Unlinked');
        System.assertEquals('Held', unlinked.Status__c);
        System.assert(unlinked.Error_Message__c.contains('event link'));
        System.assertEquals(0, Limits.getQueueableJobs());

        VpcsReferralHours.testCalendar = null;
        VpcsRegionalSmsWorker.settle(CLAIM_18, new Set<Id>{find('Accepted').Id});
        SMS_Message_Queue__c waiting = find('Accepted');
        System.assertEquals('New', waiting.Status__c);
        System.assertEquals(0, waiting.Retry_Count__c);
        System.assertEquals(null, waiting.Eligible_At__c);
        System.assertEquals(VpcsReferralHours.failureReason(), waiting.Error_Message__c);
        System.assertEquals(0, Limits.getCallouts());
    }

    @IsTest
    static void scheduledRecoverySkipsClosedAndFutureWorkThenSelectsItAtOpening() {
        enabledAt(OPENS.addHours(2));
        // The unlinked fixture supplies an explicit operator-reconciliation case, not eligible future work.
        update as system new SMS_Message_Queue__c(Id=find('Unlinked').Id, Status__c='Held');
        VpcsRegionalSmsRecovery recovery = new VpcsRegionalSmsRecovery();
        System.assertEquals(false, recovery.start(null).iterator().hasNext());
        VpcsReferralHours.testNow = CLOSES;
        System.assertEquals(false, recovery.start(null).iterator().hasNext());
        VpcsReferralHours.testNow = NEXT_OPEN;
        Database.QueryLocatorIterator eligible = recovery.start(null).iterator();
        System.assertEquals(true, eligible.hasNext());
        System.assertEquals(find('Future').Id, eligible.next().Id);
        System.assertEquals(false, eligible.hasNext());
    }

    @IsTest
    static void recipientAndPauseAreReadAgainAfterRendering() {
        enabledAt(OPENS.addHours(2));
        VpcsRegionalSmsWorker.testHook = new LateMutation(true);
        VpcsRegionalSmsWorker.settle(CLAIM_18, new Set<Id>{find('Accepted').Id});
        System.assert(find('Accepted').Error_Message__c.contains('paused before the provider request'));
        VpcsRegionalDispatchControl.testBindings.put('BETH', true);
        VpcsRegionalSmsWorker.testHook = new LateMutation(false);
        VpcsRegionalSmsWorker.settle(CLAIM_18, new Set<Id>{find('Boundary').Id});
        System.assert(find('Boundary').Error_Message__c.contains('changed after queueing'));
        System.assertEquals(0, Limits.getCallouts());
    }

    @IsTest
    static void failedClockCallbackRollsBackItsWritesButKeepsProviderReceipt() {
        enabledAt(OPENS.addHours(2));
        VpcsRegionalSmsWorker.testHook = new FailAt('afterHandoffs');
        Test.setMock(HttpCalloutMock.class, new Provider('queued', false));
        Id rowId = find('Accepted').Id;
        Test.startTest();
        VpcsRegionalSmsWorker.settle(CLAIM_18, new Set<Id>{rowId});
        Test.stopTest();
        SMS_Message_Queue__c row = find('Accepted');
        System.assertEquals('Sent', row.Status__c);
        System.assertEquals('hours-receipt', row.Message_Id__c);
        System.assertEquals(null, row.Notification_Event__r.First_Released_At__c);
        System.assertEquals(true, row.Notification_Event__r.Reconciliation_Required__c);
        Lead current = [SELECT Speed_To_Lead_Reminder_Count__c, Referral_Clock_Due_At__c
            FROM Lead WHERE Id=:row.Related_Lead__c WITH SYSTEM_MODE];
        System.assertEquals(0, VpcsReferralClock.reminderCount(current));
        System.assertEquals(OPENS.addHours(1), current.Referral_Clock_Due_At__c);
    }

    @IsTest
    static void failedExceptionReportingKeepsAcceptedReceiptAndClock() {
        enabledAt(OPENS.addHours(2));
        VpcsRegionalSmsWorker.testHook = new FailAt('afterReporting');
        Test.setMock(HttpCalloutMock.class, new Provider('queued', false, true));
        Set<Id> ids = new Set<Id>{find('Accepted').Id, find('Boundary').Id};
        Test.startTest();
        VpcsRegionalSmsWorker.settle(CLAIM_18, ids);
        Test.stopTest();
        System.assertEquals(1, [SELECT COUNT() FROM SMS_Message_Queue__c
            WHERE Id IN :ids AND Status__c='Sent' AND Message_Id__c='hours-receipt'
            AND Notification_Event__r.First_Released_At__c != null WITH SYSTEM_MODE]);
        System.assertEquals(1, [SELECT COUNT() FROM SMS_Message_Queue__c
            WHERE Id IN :ids AND Status__c='Held' WITH SYSTEM_MODE]);
    }

    @IsTest
    static void providerTimeoutMarksTheSmsOnlyReferralForDeliveryReview() {
        enabledAt(OPENS.addHours(2));
        Test.setMock(HttpCalloutMock.class, new Provider('timeout', false));
        Id rowId = find('Accepted').Id;
        Test.startTest();
        VpcsRegionalSmsWorker.settle(CLAIM_18, new Set<Id>{rowId});
        System.assertEquals(1, Limits.getCallouts());
        Test.stopTest();
        assertDeliveryIssue('Accepted');
    }

    @IsTest
    static void expiredAndAbandonedSmsClaimsMarkDeliveryReviewWithoutRetry() {
        enabledAt(OPENS.addHours(2));
        Id expiredId = find('Accepted').Id;
        update as system new SMS_Message_Queue__c(Id=expiredId, Last_Attempt_At__c=System.now().addDays(-2));
        VpcsRegionalSmsWorker.holdExpiredClaims();
        VpcsRegionalSmsWorker.holdUnsettledClaims(CLAIM_18, new Set<Id>{find('Boundary').Id});
        System.assertEquals(0, Limits.getCallouts());
        assertDeliveryIssue('Accepted');
        assertDeliveryIssue('Boundary');
    }

    private static void assertDeliveryIssue(String marker) {
        SMS_Message_Queue__c row = find(marker);
        System.assertEquals('Held', row.Status__c);
        System.assertEquals(1, row.Retry_Count__c);
        System.assertEquals(null, row.Message_Id__c);
        System.assertEquals(true, row.Notification_Event__r.Delivery_Issue__c);
        System.assertEquals(null, row.Notification_Event__r.First_Released_At__c);
        System.assertEquals(0, [SELECT COUNT() FROM Vpcs_Notification_Email__c
            WHERE Notification_Event__c=:row.Notification_Event__c WITH SYSTEM_MODE]);
        Lead lead = [SELECT Referral_Clock_Issue__c, Speed_To_Lead_Reminder_Count__c FROM Lead
            WHERE Id=:row.Related_Lead__c WITH SYSTEM_MODE];
        System.assert(lead.Referral_Clock_Issue__c.contains('delivery reconciliation'));
        System.assertEquals(0, VpcsReferralClock.reminderCount(lead));
    }

    @IsTest
    static void bothCommittedClaimsKeepTheirOwnerAcrossAdmissionRollbackAndForward() {
        Datetime claimedAt=OPENS.addHours(1);
        enabledAt(claimedAt);
        VpcsReferralDeliveryPolicy.testPacificAdmission=false;
        VpcsNotificationEmail.suppressWake=true;
        SMS_Message_Queue__c sms=find('Initial');
        Id sourceId=sms.Related_Lead__c;
        VpcsNotificationEmail.Request request=new VpcsNotificationEmail.Request();
        request.recordId=String.valueOf(sourceId);
        request.actionName='Lead.New_Lead_Alert_to_Agent_V2';
        request.recipientRole='AGENT';
        request.purpose='INITIAL_AGENT';
        request.eventKey='INITIAL_AGENT';
        VpcsNotificationEmail.enqueueRequests(new List<VpcsNotificationEmail.Request>{request});
        Vpcs_Notification_Email__c mail=[SELECT Id FROM Vpcs_Notification_Email__c
            WHERE Notification_Event__c=:sms.Notification_Event__c AND Action_Name__c=:request.actionName WITH SYSTEM_MODE LIMIT 1];
        Id mailJob='707000000000003AAA', wrong='707000000000009AAA';
        update as system new SMS_Message_Queue__c(Id=sms.Id, Last_Attempt_At__c=claimedAt);
        update as system new Vpcs_Notification_Email__c(Id=mail.Id,Status__c='Processing',Claim_Job_Id__c=String.valueOf(mailJob),Last_Attempt_At__c=claimedAt);
        VpcsNotificationEmail.testOutcomes=new Map<Id,String>{mail.Id=>'Accepted'};
        Test.setMock(HttpCalloutMock.class,new Provider('queued',false));
        Test.startTest();
        for (Boolean admission : new List<Boolean>{true,false}) {
            VpcsReferralDeliveryPolicy.testPacificAdmission=admission;
            VpcsRegionalSmsWorker.settle(wrong,new Set<Id>{sms.Id});
            VpcsNotificationEmail.settle(wrong,new Set<Id>{mail.Id});
            SMS_Message_Queue__c currentSms=[SELECT Status__c,Claim_Job_Id__c,Last_Attempt_At__c FROM SMS_Message_Queue__c WHERE Id=:sms.Id WITH SYSTEM_MODE];
            Vpcs_Notification_Email__c currentMail=[SELECT Status__c,Claim_Job_Id__c,Last_Attempt_At__c FROM Vpcs_Notification_Email__c WHERE Id=:mail.Id WITH SYSTEM_MODE];
            Assert.areEqual('Processing',currentSms.Status__c);
            Assert.areEqual('Processing',currentMail.Status__c);
            Assert.areEqual(CLAIM_18,(Id)currentSms.Claim_Job_Id__c);
            Assert.areEqual(mailJob,(Id)currentMail.Claim_Job_Id__c);
            Assert.areEqual(claimedAt,currentSms.Last_Attempt_At__c);
            Assert.areEqual(claimedAt,currentMail.Last_Attempt_At__c);
        }
        Assert.areEqual(0,Limits.getCallouts());
        VpcsRegionalSmsWorker.settle(CLAIM_18,new Set<Id>{sms.Id});
        VpcsNotificationEmail.settle(mailJob,new Set<Id>{mail.Id});
        VpcsReferralHours.testNow=claimedAt.addMinutes(3);
        VpcsRegionalSmsWorker.settle(CLAIM_18,new Set<Id>{sms.Id});
        VpcsNotificationEmail.settle(mailJob,new Set<Id>{mail.Id});
        VpcsRegionalSmsWorker.claim(new Set<Id>{sms.Id});
        VpcsNotificationEmail.claim(new Set<Id>{mail.Id});
        Assert.areEqual(1,Limits.getCallouts());
        Assert.areEqual('Sent',find('Initial').Status__c);
        Vpcs_Notification_Email__c finalMail=[SELECT Status__c,Released_At__c FROM Vpcs_Notification_Email__c WHERE Id=:mail.Id WITH SYSTEM_MODE];
        Assert.areEqual('Accepted',finalMail.Status__c);
        Assert.areEqual(claimedAt,finalMail.Released_At__c);
        Assert.areEqual(claimedAt,[SELECT Referral_Initial_Handoff_At__c FROM Lead WHERE Id=:sourceId WITH SYSTEM_MODE].Referral_Initial_Handoff_At__c);
        Test.stopTest();
    }

    private static SMS_Message_Queue__c find(String marker) {
        String surname = 'Hours SMS ' + marker;
        return [SELECT Id, Status__c, Related_Lead__c, Error_Message__c, Retry_Count__c, Eligible_At__c, Notification_Event__c,
            Message_Id__c, Last_Attempt_At__c, Sent_At__c, Notification_Event__r.First_Released_At__c,
            Notification_Event__r.First_Captured_At__c, Notification_Event__r.Reconciliation_Required__c,
            Notification_Event__r.Delivery_Issue__c FROM SMS_Message_Queue__c
            WHERE Related_Lead__r.LastName = :surname WITH SYSTEM_MODE LIMIT 1];
    }

    private static void enabledAt(Datetime at) {
        VpcsNotificationEmail.testIntroductionLinkReadable = true;
        VpcsReferralPolicy.testEnabled = true;
        VpcsRegionalDispatchControl.testBindings = new Map<String,Boolean>{'BETH'=>true, 'STEPHANIE'=>true};
        VpcsReferralHours.useTestCalendar = true;
        VpcsReferralHours.testCalendar = new WeekendCalendar();
        VpcsReferralHours.testNow = at;
    }

    private class WeekendCalendar implements VpcsReferralHours.Calendar {
        public Boolean isWithin(Datetime at) {
            return (at >= OPENS && at < CLOSES) || (at >= NEXT_OPEN && at < NEXT_OPEN.addHours(8));
        }
        public Datetime nextOpening(Datetime at) {
            if (at < OPENS) return OPENS;
            return isWithin(at) ? at : NEXT_OPEN;
        }
        public Datetime addWorking(Datetime at, Long durationMs) {
            Datetime start = nextOpening(at);
            Datetime due = Datetime.newInstance(start.getTime() + durationMs);
            return start < CLOSES && due >= CLOSES ? Datetime.newInstance(NEXT_OPEN.getTime() + due.getTime() - CLOSES.getTime()) : due;
        }
        public Long workingBetween(Datetime startAt, Datetime endAt) {
            return endAt.getTime() - startAt.getTime();
        }
    }

    @IsTest
    static void rejectedMorningIntroductionUsesTheOvernightEmailAndNeverRetriesItsText() {
        Datetime morning = Datetime.valueOfGmt('2026-11-29 13:00:00'); // 06:00 Colorado
        Datetime overnight = morning.addHours(-6);
        enabledAt(morning);
        VpcsReferralHours.useTestCalendar = false;
        SMS_Message_Queue__c initial = find('Initial');
        insert as system new Vpcs_Notification_Email__c(
            Delivery_Key__c='morning-rejection-email', Notification_Event__c=initial.Notification_Event__c,
            Action_Name__c='Lead.New_Lead_Alert_to_Agent_V2', Status__c='Accepted', Released_At__c=overnight);
        Test.setMock(HttpCalloutMock.class, new Rejected(422));
        Test.startTest();
        VpcsRegionalSmsWorker.settle(CLAIM_18, new Set<Id>{initial.Id});
        VpcsReferralSms.resumeEmailOnly(new Set<Id>{initial.Id});
        VpcsRegionalSmsWorker.settle(CLAIM_18, new Set<Id>{initial.Id});
        Assert.areEqual(1, Limits.getCallouts());
        SMS_Message_Queue__c rejection = [SELECT Status__c, Provider_Status__c, Referral_Email_Fallback_Pending__c,
            Last_Attempt_At__c, Message_Id__c FROM SMS_Message_Queue__c WHERE Id=:initial.Id WITH SYSTEM_MODE];
        Assert.areEqual('Error', rejection.Status__c);
        Assert.areEqual('rejected', rejection.Provider_Status__c);
        Assert.areEqual(false, rejection.Referral_Email_Fallback_Pending__c);
        Assert.isNull(rejection.Message_Id__c);
        Assert.areEqual(morning, rejection.Last_Attempt_At__c);
        Lead source = VpcsNotificationEvent.loadLeads(new Set<Id>{initial.Related_Lead__c}, false).values()[0];
        Assert.areEqual(overnight, source.Referral_Initial_Handoff_At__c);
        Assert.areEqual(morning.addHours(1), source.Referral_Clock_Due_At__c);
        Assert.isTrue([SELECT COUNT() FROM Task WHERE WhoId=:source.Id AND OwnerId=:source.OwnerId WITH SYSTEM_MODE] > 0);
        VpcsReferralHours.testNow = morning.addHours(1);
        VpcsNotificationEmail.suppressWake = true;
        VpcsReferralProducers.reminders(new List<Lead>{source});
        Assert.areEqual(1, [SELECT COUNT() FROM Vpcs_Notification_Email__c WHERE Action_Name__c='PORTAL_REMINDER'
            AND Notification_Event__r.Source_Record_Id__c=:initial.Related_Lead__c WITH SYSTEM_MODE]);
        Assert.areEqual(0, [SELECT COUNT() FROM SMS_Message_Queue__c WHERE Related_Lead__c=:source.Id
            AND Event_Key__c LIKE '%:PORTAL_REMINDER:%' WITH SYSTEM_MODE]);
        Test.stopTest();
    }

    @IsTest
    static void deliveryFailureAfterReservationCancelsTheClaimedCompanionReminder() {
        enabledAt(OPENS.addHours(2));
        SMS_Message_Queue__c reminder = find('Accepted');
        Lead lead = VpcsNotificationEvent.loadLeads(new Set<Id>{reminder.Related_Lead__c}, false).values()[0];
        insert as system new SMS_Message_Queue__c(Related_Lead__c=lead.Id, Related_Partner__c=lead.Agent__c,
            Event_Key__c=lead.Id + ':INITIAL_AGENT:' + lead.Agent__c,
            Status__c='Sent', Message_Id__c='synthetic-accepted-then-failed', Provider_Status__c='undelivered',
            Message__c='Synthetic initial notice', From_Phone_Number__c=FROM_PHONE, To_Phone_Number__c=TO_PHONE);
        Test.startTest();
        VpcsRegionalSmsWorker.settle(CLAIM_18,new Set<Id>{reminder.Id});
        Assert.areEqual(0, Limits.getCallouts());
        Assert.areEqual('Canceled', [SELECT Status__c FROM SMS_Message_Queue__c WHERE Id=:reminder.Id WITH SYSTEM_MODE].Status__c);
        Test.stopTest();
    }

    @IsTest
    static void uncertainMorningResultRemainsHeldWithNoFallbackClock() {
        enabledAt(OPENS.addHours(2));
        SMS_Message_Queue__c initial = find('Initial');
        Test.setMock(HttpCalloutMock.class, new Rejected(504));
        Test.startTest();
        VpcsRegionalSmsWorker.settle(CLAIM_18, new Set<Id>{initial.Id});
        VpcsRegionalSmsWorker.settle(CLAIM_18, new Set<Id>{initial.Id});
        Assert.areEqual(1, Limits.getCallouts());
        Assert.areEqual('Held', find('Initial').Status__c);
        Lead source = VpcsNotificationEvent.loadLeads(new Set<Id>{initial.Related_Lead__c}, false).values()[0];
        Assert.isNull(source.Referral_Clock_Due_At__c);
        Test.stopTest();
    }

    private class Rejected implements HttpCalloutMock {
        private final Integer code;
        Rejected(Integer code) { this.code = code; }
        public HttpResponse respond(HttpRequest request) {
            HttpResponse response = new HttpResponse();
            response.setStatusCode(code);
            response.setBody('{}');
            return response;
        }
    }

    private class Provider implements HttpCalloutMock {
        private final String resultStatus;
        private final Datetime acknowledgedAt;
        private final Datetime providerAt;
        private final Boolean failSecond;
        private Integer requests = 0;
        public Provider(String resultStatus, Boolean closeDuringRequest) {
            this(resultStatus, closeDuringRequest, false);
        }
        public Provider(String resultStatus, Boolean closeDuringRequest, Boolean failSecond) {
            this(resultStatus, closeDuringRequest ? CLOSES : null, OPENS.addHours(2), failSecond);
        }
        public Provider(String resultStatus, Datetime acknowledgedAt, Datetime providerAt) {
            this(resultStatus, acknowledgedAt, providerAt, false);
        }
        private Provider(String resultStatus, Datetime acknowledgedAt, Datetime providerAt, Boolean failSecond) {
            this.resultStatus = resultStatus;
            this.acknowledgedAt = acknowledgedAt;
            this.providerAt = providerAt;
            this.failSecond = failSecond;
        }
        public HttpResponse respond(HttpRequest request) {
            requests++;
            if (resultStatus == 'timeout' || (failSecond && requests == 2)) {
                HttpResponse uncertain = new HttpResponse();
                uncertain.setStatusCode(504);
                uncertain.setBody('{}');
                return uncertain;
            }
            Map<String, Object> body = (Map<String, Object>) JSON.deserializeUntyped(request.getBody());
            System.assertEquals(FROM_PHONE, body.get('from'));
            System.assertEquals(new List<Object>{TO_PHONE}, (List<Object>) body.get('to'));
            if (acknowledgedAt != null) {
                VpcsReferralHours.testNow = acknowledgedAt;
            }
            Map<String, Object> data = new Map<String, Object>{'status' => resultStatus};
            if (resultStatus != 'Captured') {
                data.put('id', 'hours-receipt');
                data.put('createdAt', providerAt);
            }
            HttpResponse response = new HttpResponse();
            response.setStatusCode(202);
            response.setHeader('Content-Type', 'application/json');
            response.setBody(JSON.serialize(new Map<String, Object>{'data'=>data}));
            return response;
        }
    }

    private class LateMutation implements Callable {
        private final Boolean pause;
        private LateMutation(Boolean pause) { this.pause = pause; }
        public Object call(String phase, Map<String, Object> args) {
            if (phase == 'afterRender') {
                if (pause) {
                    VpcsRegionalDispatchControl.testBindings.put('BETH', false);
                } else {
                    SMS_Message_Queue__c row = (SMS_Message_Queue__c)args.get('row');
                    update as system new Account(Id=row.Related_Partner__c, PersonMobilePhone='+17195550149');
                }
            }
            return null;
        }
    }

    private class FailAt implements Callable {
        private final String failPhase;
        private FailAt(String failPhase) { this.failPhase = failPhase; }
        public Object call(String phase, Map<String, Object> args) {
            if (phase == failPhase) throw new TestFailureException();
            return null;
        }
    }

    private class TestFailureException extends Exception {}
}
