@IsTest
private class VpcsNotificationEmailTest {
    private static final Id JOB = '707000000000001AAA';
    private static final Datetime OPENING = Datetime.newInstanceGmt(2026, 11, 28, 17, 0, 0);

    @TestSetup
    static void seedLead() {
        // The tests enroll their own work against a pre-existing assigned referral.
        VpcsReferralPolicy.testEnabled = false;
        Id personType = [
            SELECT Id FROM RecordType WHERE SObjectType = 'Account'
            AND DeveloperName = 'PersonAccountAgent' AND IsPersonType = true WITH SYSTEM_MODE LIMIT 1
        ].Id;
        Account partner = new Account(
            RecordTypeId=personType, FirstName='Synthetic', LastName='Hours Partner',
            Active_on_Website__pc=true, PersonMobilePhone='+12025550123', PersonEmail='notification.test@example.test'
        );
        insert as system partner;
        Id customer = Lead.SObjectType.getDescribe().getRecordTypeInfosByDeveloperName().get('Customer').getRecordTypeId();
        Lead source = new Lead(RecordTypeId=customer, Company='Synthetic', LastName='Hours Outbox Lead',
            Status='New:_Not_Contacted', Destination_State__c='CO', Agent__c=partner.Id, WebToLead__c=false,
            Agent_Email__c='notification.test@example.test');
        insert as system source;
        update as system new Lead(Id=source.Id, WebToLead__c=true);
    }

    @IsTest
    static void initialDispositionMatchesBaselineAcrossOpenCustomerStatusesAndRequiresSnapshot() {
        useClock(OPENING);
        Id leadId = source().Id;
        Lead lead = VpcsNotificationEvent.loadLeads(new Set<Id>{leadId}, false).get(leadId);
        Set<String> statuses = new Set<String>(VpcsCustomerRoutingPolicy.openLeadStatuses);
        statuses.add('Closed: Duplicate');
        for (String status : statuses) {
            lead.Status = status;
            Vpcs_Notification_Event__c item = VpcsNotificationEvent.event(lead.Id, lead.Agent__c,
                VpcsNotificationEvent.INITIAL_AGENT, 'AGENT', status, null, OPENING,
                VpcsRegionalStatusSequence.value(lead.Routing_Status_Sequence__c),
                VpcsNotificationEvent.assignmentVersion(lead));
            Boolean current = VpcsCustomerRouting.isOpenCustomer(lead) && VpcsRegionalLeadIntake.isInitialAgentEligible(lead);
            Assert.areEqual(current ? VpcsNotificationEvent.DispatchState.READY : VpcsNotificationEvent.DispatchState.STALE,
                VpcsNotificationEvent.clockDisposition(item, lead, VpcsReferralHours.current(), OPENING), status);
            Assert.areEqual(status == 'New:_Not_Contacted', VpcsNotificationEvent.isCurrentClockEvent(item, lead), status);
        }

        lead.Status = 'New:_Attempted';
        Vpcs_Notification_Event__c attempted = VpcsNotificationEvent.event(lead.Id, lead.Agent__c,
            VpcsNotificationEvent.INITIAL_AGENT, 'AGENT', lead.Status, null, OPENING,
            VpcsRegionalStatusSequence.value(lead.Routing_Status_Sequence__c), VpcsNotificationEvent.assignmentVersion(lead));
        for (String key : new List<String>{'Expected_Status__c', 'Status_Sequence__c', 'Assignment_Version__c', 'Partner_Record_Id__c'}) {
            Object snapshot = attempted.get(key);
            attempted.put(key, null);
            Assert.areEqual(VpcsNotificationEvent.DispatchState.STALE,
                VpcsNotificationEvent.clockDisposition(attempted, lead, VpcsReferralHours.current(), OPENING), key);
            attempted.put(key, snapshot);
        }
        lead.Referral_Held__c = true;
        Assert.areEqual(VpcsNotificationEvent.DispatchState.DEFERRED,
            VpcsNotificationEvent.clockDisposition(attempted, lead, VpcsReferralHours.current(), OPENING));
    }

    @IsTest
    static void initialEmailClaimIsObsoleteAfterAcceptanceAndReopening() {
        useClock(OPENING);
        Lead lead = source();
        queue(firstNotice(lead));
        Vpcs_Notification_Email__c delivery = email();
        commitClaim(delivery.Id);
        update as system new Lead(Id=lead.Id, Status='New:_Attempted');
        update as system new Lead(Id=lead.Id, Status='New:_Not_Contacted');

        assertInitialClaimCanceled(delivery);
    }

    @IsTest
    static void initialEmailClaimIsObsoleteAfterAgentChanges() {
        useClock(OPENING);
        Lead lead = source();
        queue(firstNotice(lead));
        Vpcs_Notification_Email__c delivery = email();
        commitClaim(delivery.Id);
        Account other = new Account(RecordTypeId=Account.SObjectType.getDescribe().getRecordTypeInfosByDeveloperName()
            .get('PersonAccountAgent').getRecordTypeId(), FirstName='Synthetic', LastName='Replacement Agent',
            Active_on_Website__pc=true, PersonEmail='replacement@example.test');
        insert as system other;
        update as system new Lead(Id=lead.Id, Agent__c=other.Id, Agent_Email__c=other.PersonEmail);

        assertInitialClaimCanceled(delivery);
    }

    private static void assertInitialClaimCanceled(Vpcs_Notification_Email__c delivery) {
        VpcsNotificationEmail.testOutcomes = new Map<Id, String>{delivery.Id=>'Accepted'};
        VpcsNotificationEmail.settle(JOB, new Set<Id>{delivery.Id});
        Vpcs_Notification_Email__c canceled = [SELECT Status__c, Released_At__c, Notification_Event__r.First_Released_At__c
            FROM Vpcs_Notification_Email__c WHERE Id=:delivery.Id WITH SYSTEM_MODE];
        Assert.areEqual('Canceled', canceled.Status__c);
        Assert.isNull(canceled.Released_At__c);
        Assert.isNull(canceled.Notification_Event__r.First_Released_At__c);
        Assert.isNull(source().Referral_Initial_Handoff_At__c);
    }

    @IsTest
    static void repeatedAfterHoursEnrollmentKeepsOneIntentAndDoesNotStartClock() {
        useClock(OPENING.addHours(-1));
        Lead lead = source();
        VpcsNotificationEmail.Request request = firstNotice(lead);
        List<VpcsNotificationEmail.Result> outputs = VpcsNotificationEmail.enqueueRequests(
            new List<VpcsNotificationEmail.Request>{request, request}
        );
        VpcsNotificationEmail.enqueueRequests(new List<VpcsNotificationEmail.Request>{request});
        Assert.isTrue(outputs[0].queued && outputs[1].queued);
        Assert.areEqual(1, [SELECT COUNT() FROM Vpcs_Notification_Event__c WITH SYSTEM_MODE]);
        Assert.areEqual(1, [SELECT COUNT() FROM Vpcs_Notification_Email__c WITH SYSTEM_MODE]);
        Vpcs_Notification_Email__c delivery = email();
        VpcsNotificationEmail.claim(new Set<Id>{delivery.Id});
        delivery = email();
        Assert.areEqual('Processing', delivery.Status__c);
        Assert.areEqual(OPENING.addHours(-1), delivery.Next_Eligible_At__c);
        Assert.isNotNull(delivery.Claim_Job_Id__c);
        Assert.isNull(source().Referral_Initial_Handoff_At__c);
    }

    @IsTest
    static void committedClaimAfterClosingSendsEmailWithoutStartingAcceptanceClock() {
        useClock(OPENING);
        Lead lead = source();
        queue(firstNotice(lead));
        Vpcs_Notification_Email__c delivery = email();
        commitClaim(delivery.Id);

        Datetime closed = OPENING.addHours(8);
        VpcsReferralHours.testNow = closed;
        VpcsReferralHours.testCalendar = null;
        VpcsNotificationEmail.testOutcomes = new Map<Id, String>{delivery.Id => 'Accepted'};
        VpcsNotificationEmail.settle(JOB, new Set<Id>{delivery.Id});
        Assert.areEqual('Accepted', email().Status__c);
        Assert.areEqual(closed, email().Released_At__c);
        Assert.isNull(email().Payload__c);
        Assert.isNull(source().Referral_Initial_Handoff_At__c);
        Assert.isNull(source().Referral_Clock_Due_At__c);
        VpcsReferralHours.testNow = closed.addMinutes(1);
        VpcsNotificationEmail.settle(JOB, new Set<Id>{delivery.Id});
        Assert.areEqual(closed, email().Released_At__c);
    }

    @IsTest
    static void holdAtHandoffPausesPartnerAndAllowsOwnerEmailAfterHours() {
        Datetime night = OPENING.addHours(12);
        useClock(night);
        Lead lead = source();
        VpcsNotificationEmail.Request owner = VpcsReferralProducers.request(lead.Id,
            'Lead.New_Lead_Alert_Unassigned_Customer', 'ADMIN', 'INTAKE_ADMIN', 'INTAKE_ADMIN');
        VpcsNotificationEmail.enqueueRequests(new List<VpcsNotificationEmail.Request>{firstNotice(lead), owner});
        Map<String, Id> byRole = new Map<String, Id>();
        for (Vpcs_Notification_Email__c row : [
            SELECT Id, Notification_Event__r.Recipient_Role__c FROM Vpcs_Notification_Email__c WITH SYSTEM_MODE
        ]) {
            byRole.put(row.Notification_Event__r.Recipient_Role__c, row.Id);
            commitClaim(row.Id);
        }
        Id agent = byRole.get('AGENT'), admin = byRole.get('ADMIN');
        update as system new Lead(Id=lead.Id, Referral_Held__c=true);
        VpcsNotificationEmail.testOutcomes = new Map<Id, String>{agent=>'Accepted', admin=>'Accepted'};
        VpcsNotificationEmail.settle(JOB, new Set<Id>{agent, admin});
        Assert.areEqual('Accepted', [SELECT Status__c FROM Vpcs_Notification_Email__c WHERE Id=:admin WITH SYSTEM_MODE].Status__c);
        Vpcs_Notification_Email__c paused = [SELECT Status__c, Result_Reason__c, Released_At__c
            FROM Vpcs_Notification_Email__c WHERE Id=:agent WITH SYSTEM_MODE];
        Assert.areEqual('Pending', paused.Status__c);
        Assert.isTrue(paused.Result_Reason__c.contains('paused'));
        Assert.isNull(paused.Released_At__c);
        Assert.isNull(source().Referral_Clock_Due_At__c);

        update as system new Lead(Id=lead.Id, Referral_Held__c=false);
        Vpcs_Notification_Email__c resumed = [SELECT Next_Eligible_At__c, Result_Reason__c
            FROM Vpcs_Notification_Email__c WHERE Id=:agent WITH SYSTEM_MODE];
        Assert.areEqual(night, resumed.Next_Eligible_At__c);
        Assert.isNull(resumed.Result_Reason__c);
        commitClaim(agent);
        VpcsNotificationEmail.settle(JOB, new Set<Id>{agent});
        Assert.areEqual(night, [SELECT Released_At__c FROM Vpcs_Notification_Email__c WHERE Id=:agent WITH SYSTEM_MODE].Released_At__c);
    }

    @IsTest
    static void futureEmailKeepsItsDueTimeAcrossAnOvernightRecovery() {
        Datetime night = OPENING.addHours(10);
        Datetime due = night.addMinutes(5);
        useClock(night);
        VpcsNotificationEmail.Request request = firstNotice(source());
        request.dueAt = due;
        queue(request);
        Vpcs_Notification_Email__c row = email();
        Assert.areEqual(due, row.Next_Eligible_At__c);
        VpcsNotificationEmail.claim(new Set<Id>{row.Id});
        Assert.areEqual('Pending', email().Status__c);
        Assert.isFalse(new VpcsNotificationEmailRecovery().start(null).iterator().hasNext());
        VpcsReferralHours.testNow = due;
        Assert.isTrue(new VpcsNotificationEmailRecovery().start(null).iterator().hasNext());
        VpcsNotificationEmail.claim(new Set<Id>{row.Id});
        Assert.areEqual('Processing', email().Status__c);
    }

    @IsTest
    static void uncertainHandoffIsHeldWithoutAutomaticRetryOrClockAdvance() {
        useClock(OPENING);
        Lead lead = source();
        VpcsNotificationEmail.Request request = firstNotice(lead);
        queue(request);
        Vpcs_Notification_Email__c delivery = email();
        commitClaim(delivery.Id);
        VpcsNotificationEmail.testOutcomes = new Map<Id, String>{delivery.Id => 'Held'};
        VpcsNotificationEmail.settle(JOB, new Set<Id>{delivery.Id});
        VpcsNotificationEmail.holdClaims(JOB, new Set<Id>{delivery.Id});
        queue(request);
        VpcsNotificationEmail.claim(new Set<Id>{delivery.Id});
        Assert.areEqual('Held', email().Status__c);
        Assert.areEqual(1, [SELECT COUNT() FROM Vpcs_Notification_Email__c WITH SYSTEM_MODE]);
        Assert.isNull(source().Referral_Initial_Handoff_At__c);
        Assert.isNotNull(source().Referral_Clock_Issue__c);
        Vpcs_Notification_Event__c tracked = [
            SELECT Delivery_Issue__c, Reconciliation_Required__c FROM Vpcs_Notification_Event__c
            WHERE Id=:delivery.Notification_Event__c WITH SYSTEM_MODE
        ];
        Assert.isTrue(tracked.Delivery_Issue__c);
        Assert.isFalse(tracked.Reconciliation_Required__c);
        VpcsNotificationEvent.recordSuccess(new Map<Id, Datetime>{tracked.Id => OPENING.addMinutes(1)});
        Assert.areEqual(OPENING.addMinutes(1), source().Referral_Initial_Handoff_At__c);
        Assert.isNull(source().Referral_Clock_Issue__c);
    }

    @IsTest
    static void changedPartnerEmailDoesNotSendToStoredLeadSnapshot() {
        useClock(OPENING);
        Lead lead = source();
        queue(firstNotice(lead));
        Vpcs_Notification_Email__c delivery = email();
        commitClaim(delivery.Id);
        update as system new Account(Id=lead.Agent__c, PersonEmail='changed.partner@example.test');
        VpcsNotificationEmail.testOutcomes = new Map<Id, String>{delivery.Id => 'Accepted'};
        VpcsNotificationEmail.settle(JOB, new Set<Id>{delivery.Id});
        Vpcs_Notification_Email__c outcome = [
            SELECT Status__c, Result_Reason__c, Released_At__c FROM Vpcs_Notification_Email__c
            WHERE Id=:delivery.Id WITH SYSTEM_MODE
        ];
        Assert.areEqual('Held', outcome.Status__c);
        Assert.isTrue(outcome.Result_Reason__c.contains('no longer matches'));
        Assert.isNull(outcome.Released_At__c);
        Assert.isNull(source().Referral_Initial_Handoff_At__c);
    }

    @IsTest
    static void nativeBoundaryRechecksEmailAfterPreparingItsInputs() {
        useClock(OPENING);
        Lead lead = source();
        queue(firstNotice(lead));
        Vpcs_Notification_Email__c delivery = email();
        commitClaim(delivery.Id);
        VpcsNotificationEmail.testRefreshedPartnerEmails = new Map<Id, String>{
            lead.Agent__c => 'changed.after.preparation@example.test'
        };
        VpcsNotificationEmail.settle(JOB, new Set<Id>{delivery.Id});
        Vpcs_Notification_Email__c outcome = [
            SELECT Status__c, Result_Reason__c, Released_At__c FROM Vpcs_Notification_Email__c
            WHERE Id=:delivery.Id WITH SYSTEM_MODE
        ];
        Assert.areEqual('Held', outcome.Status__c);
        Assert.isTrue(outcome.Result_Reason__c.contains('changed before native handoff'));
        Assert.isNull(outcome.Released_At__c);
    }

    @IsTest
    static void relatedFormMustMatchTheApprovedNativeActionAndSource() {
        Id leadId = source().Id;
        Id opportunityId = '006000000000001AAA';
        Map<String, RecordType> formTypes = new Map<String, RecordType>();
        for (RecordType recordType : [
            SELECT Id, DeveloperName FROM RecordType WHERE SObjectType='Form__c'
            AND DeveloperName IN ('Lead_Update', 'Opp_Update', 'Closing_Info', 'Closing_Disclosure') WITH SYSTEM_MODE
        ]) {
            formTypes.put(recordType.DeveloperName, recordType);
        }
        Form__c leadForm = new Form__c(Lead__c=leadId, Lead_Status__c='AcceptLead');
        leadForm.putSObject('RecordType', formTypes.get('Lead_Update'));
        Assert.isTrue(VpcsNotificationEmail.matchesFormAction('EMAIL_SIMPLE', 'FORM_STATUS', leadId, leadForm));
        Assert.isTrue(VpcsNotificationEmail.matchesFormAction('EMAIL_SIMPLE', 'FORM_ACCEPTED', leadId, leadForm));
        leadForm.putSObject('RecordType', formTypes.get('Opp_Update'));
        Assert.isFalse(VpcsNotificationEmail.matchesFormAction('EMAIL_SIMPLE', 'FORM_STATUS', leadId, leadForm));
        Assert.isFalse(VpcsNotificationEmail.matchesFormAction('EMAIL_SIMPLE', 'FORM_ACCEPTED', leadId, leadForm));

        Form__c opportunityForm = new Form__c(Opportunity__c=opportunityId);
        opportunityForm.putSObject('RecordType', formTypes.get('Opp_Update'));
        Assert.isTrue(VpcsNotificationEmail.matchesFormAction('EMAIL_SIMPLE', 'FORM_STATUS', opportunityId, opportunityForm));
        String closingInfo = 'Form__c.New_Closing_Info_Form_Created_Alert';
        String closingDisclosure = 'Form__c.New_Closing_Disclosure_Form_Created_Alert';
        opportunityForm.putSObject('RecordType', formTypes.get('Closing_Info'));
        Assert.isTrue(VpcsNotificationEmail.matchesFormAction(closingInfo, 'FORM_CLOSING_INFO', opportunityId, opportunityForm));
        Assert.isFalse(VpcsNotificationEmail.matchesFormAction(closingDisclosure, 'FORM_CLOSING_DISCLOSURE',
            opportunityId, opportunityForm));
        Assert.isFalse(VpcsNotificationEmail.matchesFormAction('EMAIL_SIMPLE', 'CLOSED_ADMIN', opportunityId, opportunityForm));
        opportunityForm.putSObject('RecordType', formTypes.get('Closing_Disclosure'));
        Assert.isTrue(VpcsNotificationEmail.matchesFormAction(closingDisclosure, 'FORM_CLOSING_DISCLOSURE',
            opportunityId, opportunityForm));
        Assert.isFalse(VpcsNotificationEmail.matchesFormAction(closingInfo, 'FORM_CLOSING_INFO', opportunityId, opportunityForm));
    }

    @IsTest
    static void acceptedReceiptSurvivesRollbackOfPartialClockCallback() {
        useClock(OPENING);
        Lead lead = source();
        update as system new Lead(Id=lead.Id, Referral_Clock_Adopted_At__c=OPENING.addHours(-1),
            Referral_Clock_Due_At__c=OPENING);
        VpcsNotificationEmail.Request request = VpcsReferralProducers.request(lead.Id, 'PORTAL_REMINDER',
            'AGENT', 'PORTAL_REMINDER', 'PORTAL_REMINDER:1');
        queue(request);
        Vpcs_Notification_Email__c delivery = email();
        commitClaim(delivery.Id);
        VpcsNotificationEmail.testOutcomes = new Map<Id, String>{delivery.Id => 'Accepted'};
        VpcsNotificationEvent.testFailAfterClockDml = true;

        VpcsNotificationEmail.settle(JOB, new Set<Id>{delivery.Id});

        Vpcs_Notification_Email__c result = [
            SELECT Status__c, Released_At__c, Result_Reason__c FROM Vpcs_Notification_Email__c
            WHERE Id=:delivery.Id WITH SYSTEM_MODE
        ];
        Assert.areEqual('Accepted', result.Status__c);
        Assert.areEqual(OPENING, result.Released_At__c);
        Assert.isTrue(result.Result_Reason__c.contains('clock requires reconciliation'));
        Vpcs_Notification_Event__c tracked = [
            SELECT First_Released_At__c, Reconciliation_Required__c
            FROM Vpcs_Notification_Event__c WHERE Id=:delivery.Notification_Event__c WITH SYSTEM_MODE
        ];
        Assert.isNull(tracked.First_Released_At__c);
        Assert.isTrue(tracked.Reconciliation_Required__c);
        Assert.isNull(source().Referral_Initial_Handoff_At__c);
        Assert.areEqual(OPENING, source().Referral_Clock_Due_At__c);
        queue(request);
        Assert.areEqual(1, [SELECT COUNT() FROM Vpcs_Notification_Email__c WITH SYSTEM_MODE]);
        VpcsNotificationEmail.claim(new Set<Id>{delivery.Id});
        Assert.areEqual('Accepted', email().Status__c);
    }

    @IsTest
    static void routingNoticeRevalidatesTaskClosureOwnerAndCustomerAfterClaim() {
        Id regionalOwner = UserInfo.getUserId();
        User reassignedOwner = new User(Alias='vwhspare', LastName='Synthetic Task Reassignment',
            Email='task.reassignment@example.test',
            Username=UserInfo.getOrganizationId()+'.'+System.now().getTime()+'.task.reassignment@example.test',
            ProfileId=UserInfo.getProfileId(), TimeZoneSidKey='America/Los_Angeles', LocaleSidKey='en_US',
            EmailEncodingKey='UTF-8', LanguageLocaleKey='en_US');
        insert as system reassignedOwner;
        System.runAs(new User(Id=regionalOwner)) {
            useClock(OPENING);
            bindRegionalTaskOwner(regionalOwner);
            Id leadId = source().Id;
            List<Task> tasks = new List<Task>{
                new Task(Subject='Synthetic notice closed', OwnerId=regionalOwner, WhoId=leadId),
                new Task(Subject='Synthetic notice reassigned', OwnerId=regionalOwner, WhoId=leadId),
                new Task(Subject='Synthetic notice unlinked', OwnerId=regionalOwner, WhoId=leadId),
                new Task(Subject='Synthetic notice current', OwnerId=regionalOwner, WhoId=leadId)
            };
            insert as system tasks;
            List<VpcsNotificationEmail.Request> requests = new List<VpcsNotificationEmail.Request>();
            for (Task related : tasks) {
                requests.add(routingNotice(leadId, related.Id));
            }
            VpcsNotificationEmail.enqueueRequests(requests);
            Set<Id> ids = new Set<Id>();
            Map<Id, String> outcomes = new Map<Id, String>();
            for (Vpcs_Notification_Email__c row : [SELECT Id FROM Vpcs_Notification_Email__c WITH SYSTEM_MODE]) {
                ids.add(row.Id);
                outcomes.put(row.Id, 'Accepted');
                commitClaim(row.Id);
            }
            update as system new List<Task>{
                new Task(Id=tasks[0].Id, Status='Completed'),
                new Task(Id=tasks[1].Id, OwnerId=reassignedOwner.Id),
                new Task(Id=tasks[2].Id, WhoId=null)
            };
            VpcsNotificationEmail.testOutcomes = outcomes;
            VpcsNotificationEmail.settle(JOB, ids);

            Map<Id, Vpcs_Notification_Email__c> notices = new Map<Id, Vpcs_Notification_Email__c>();
            for (Vpcs_Notification_Email__c row : [
                SELECT Related_Record_Id__c, Status__c, Released_At__c FROM Vpcs_Notification_Email__c WITH SYSTEM_MODE
            ]) {
                notices.put((Id) row.Related_Record_Id__c, row);
            }
            for (Integer index=0; index<3; index++) {
                Assert.areEqual('Canceled', notices.get(tasks[index].Id).Status__c);
                Assert.isNull(notices.get(tasks[index].Id).Released_At__c);
            }
            Assert.areEqual('Accepted', notices.get(tasks[3].Id).Status__c);
            Assert.areEqual(OPENING, notices.get(tasks[3].Id).Released_At__c);
        }
    }

    @IsTest
    static void aClaimedRoutingSummaryCannotReviveAfterOwnershipReturns() {
        Id beth = UserInfo.getUserId();
        User stephanie = new User(Alias='vwhround', LastName='Synthetic Summary Reroute',
            Email='summary.reroute@example.test',
            Username=UserInfo.getOrganizationId()+'.'+System.now().getTime()+'.summary.reroute@example.test',
            ProfileId=UserInfo.getProfileId(), TimeZoneSidKey='America/Los_Angeles', LocaleSidKey='en_US',
            EmailEncodingKey='UTF-8', LanguageLocaleKey='en_US');
        insert as system stephanie;

        System.runAs(new User(Id=beth)) {
            useClock(OPENING);
            bindRegionalTaskOwner(beth);
            VpcsCustomerRouting.testBindings.put('STEPHANIE',
                new VpcsCustomerRouting.Binding(stephanie.Id, '+17192494757', 'tech@veteranpcs.com', null));
            Id leadId = source().Id;
            // The TestSetup transaction inserted this Lead before the fixture's regional bindings existed.
            update as system new Lead(Id=leadId, OwnerId=beth);
            List<VpcsRegionalRoutingExceptions.Issue> issues = new List<VpcsRegionalRoutingExceptions.Issue>{
                new VpcsRegionalRoutingExceptions.Issue(leadId, null, VpcsRegionalRoutingExceptions.Reason.MISSING_SENDER, true)
            };
            VpcsRegionalRoutingExceptions.report(issues);
            assertRoutingOwners(leadId, beth);
            Id originalBeth;
            Id originalShared;
            for (Vpcs_Notification_Email__c row : [
                SELECT Summary_Group__c FROM Vpcs_Notification_Email__c WHERE Action_Name__c='ROUTING_EXCEPTION'
                WITH SYSTEM_MODE
            ]) {
                if (row.Summary_Group__c.endsWith(':BETH')) originalBeth = row.Id;
                if (row.Summary_Group__c.endsWith(':SHARED')) originalShared = row.Id;
                commitClaim(row.Id);
            }
            Assert.isNotNull(originalBeth);
            Assert.isNotNull(originalShared);
            Set<Id> oldClaims = new Set<Id>{originalBeth, originalShared};

            update as system new Lead(Id=leadId, Destination_State__c='FL');
            VpcsRegionalRoutingExceptions.testFailAfterNoticeWrites = true;
            VpcsRegionalRoutingExceptions.report(issues);
            VpcsRegionalRoutingExceptions.testFailAfterNoticeWrites = false;
            assertRoutingOwners(leadId, stephanie.Id);
            for (Vpcs_Notification_Email__c row : routingClaimOutcomes(oldClaims).values()) {
                Assert.areEqual('Processing', row.Status__c);
                Assert.areEqual(String.valueOf(JOB), row.Claim_Job_Id__c);
                Assert.isNull(row.Result_Reason__c);
            }

            VpcsRegionalRoutingExceptions.report(issues);
            update as system new Lead(Id=leadId, Destination_State__c='CO');
            VpcsRegionalRoutingExceptions.report(issues);
            assertRoutingOwners(leadId, beth);
            String earlierAssignment = null;
            for (Vpcs_Notification_Email__c row : routingClaimOutcomes(oldClaims).values()) {
                Assert.areEqual('Processing', row.Status__c);
                Assert.areEqual(String.valueOf(JOB), row.Claim_Job_Id__c);
                Assert.areEqual(VpcsNotificationEmail.SUPERSEDED_ROUTING_SUMMARY, row.Result_Reason__c);
                earlierAssignment = row.Notification_Event__r.Assignment_Version__c;
            }
            Vpcs_Notification_Email__c currentBeth = [
                SELECT Notification_Event__r.Assignment_Version__c FROM Vpcs_Notification_Email__c
                WHERE Status__c='Pending' AND Summary_Group__c LIKE '%:BETH' WITH SYSTEM_MODE LIMIT 1
            ];
            Assert.areEqual(earlierAssignment, currentBeth.Notification_Event__r.Assignment_Version__c);

            VpcsNotificationEmail.testOutcomes = new Map<Id, String>{originalBeth=>'Accepted'};
            VpcsNotificationEmail.settle(JOB, new Set<Id>{originalBeth});
            VpcsNotificationEmail.holdClaims(JOB, new Set<Id>{originalShared});
            Map<Id, Vpcs_Notification_Email__c> settled = routingClaimOutcomes(oldClaims);
            Assert.areEqual('Canceled', settled.get(originalBeth).Status__c);
            Assert.areEqual(VpcsNotificationEmail.SUPERSEDED_ROUTING_SUMMARY, settled.get(originalBeth).Result_Reason__c);
            Assert.isNull(settled.get(originalBeth).Released_At__c);
            Assert.areEqual('Held', settled.get(originalShared).Status__c);
            Assert.areEqual('Email claim did not settle. Reconcile before any resend.', settled.get(originalShared).Result_Reason__c);
            Assert.isNull(settled.get(originalShared).Released_At__c);
        }
    }

    private static void assertRoutingOwners(Id leadId, Id expectedOwner) {
        Assert.areEqual(expectedOwner, [SELECT OwnerId FROM Lead WHERE Id=:leadId WITH SYSTEM_MODE].OwnerId);
        Assert.areEqual(expectedOwner, [SELECT OwnerId FROM Task WHERE WhoId=:leadId
            AND Subject='Regional routing exception: Routing setup' AND IsClosed=false WITH SYSTEM_MODE].OwnerId);
    }

    private static Map<Id, Vpcs_Notification_Email__c> routingClaimOutcomes(Set<Id> ids) {
        return new Map<Id, Vpcs_Notification_Email__c>([
            SELECT Status__c, Claim_Job_Id__c, Result_Reason__c, Released_At__c, Notification_Event__r.Assignment_Version__c
            FROM Vpcs_Notification_Email__c WHERE Id IN :ids WITH SYSTEM_MODE
        ]);
    }

    @IsTest
    static void opportunityRoutingNoticeRequiresItsTaskWhatId() {
        useClock(OPENING);
        Id owner = UserInfo.getUserId();
        bindRegionalTaskOwner(owner);
        Id customer = Opportunity.SObjectType.getDescribe().getRecordTypeInfosByDeveloperName().get('Customer').getRecordTypeId();
        Opportunity opportunity = new Opportunity(RecordTypeId=customer, Name='Synthetic Routing Deal',
            CloseDate=Date.today().addMonths(1), StageName='Tracking', Destination_State__c='CO');
        VpcsReferralPolicy.testEnabled = false;
        insert as system opportunity;
        VpcsReferralPolicy.testEnabled = true;
        Task task = new Task(Subject='Synthetic opportunity routing notice', OwnerId=owner, WhatId=opportunity.Id);
        insert as system task;
        queue(routingNotice(opportunity.Id, task.Id));
        Vpcs_Notification_Email__c delivery = email();
        commitClaim(delivery.Id);
        update as system new Task(Id=task.Id, WhatId=null);
        VpcsNotificationEmail.testOutcomes = new Map<Id, String>{delivery.Id=>'Accepted'};
        VpcsNotificationEmail.settle(JOB, new Set<Id>{delivery.Id});
        Assert.areEqual('Canceled', email().Status__c);
        Assert.isNull(email().Released_At__c);
    }

    @IsTest
    static void summaryIncludesOwnerExceptionsForHeldReferrals() {
        useClock(OPENING);
        Id owner = UserInfo.getUserId();
        String beth = 'beth@example.test', stephanie = 'stephanie@example.test', shared = 'info@veteranpcs.com';
        VpcsCustomerRouting.testBindings = new Map<String, VpcsCustomerRouting.Binding>{
            'BETH' => new VpcsCustomerRouting.Binding(owner, '+17192495359', beth, null),
            'STEPHANIE' => new VpcsCustomerRouting.Binding(owner, '+17192494757', stephanie, null)
        };
        Lead west = source();
        Id customerType = Lead.SObjectType.getDescribe().getRecordTypeInfosByDeveloperName().get('Customer').getRecordTypeId();
        Lead east = new Lead(RecordTypeId=customerType, LastName='Synthetic East Group', Company='Synthetic',
            Destination_State__c='FL', Status='New:_Not_Contacted');
        Lead held = new Lead(RecordTypeId=customerType, LastName='Synthetic Held Group', Company='Synthetic',
            Destination_State__c='CO', Status='New:_Not_Contacted', Referral_Held__c=true);
        insert as system new List<Lead>{east, held};
        List<Task> tasks = new List<Task>{
            new Task(OwnerId=owner, WhoId=west.Id, Subject='A regional and shared'),
            new Task(OwnerId=owner, WhoId=west.Id, Subject='B regional only'),
            new Task(OwnerId=owner, WhoId=east.Id, Subject='C east and shared'),
            new Task(OwnerId=owner, WhoId=held.Id, Subject='D held regional only')
        };
        insert as system tasks;
        List<VpcsNotificationEmail.Request> requests = new List<VpcsNotificationEmail.Request>();
        for (Task task : tasks) {
            VpcsNotificationEmail.Request request = routingNotice(task.WhoId, task.Id);
            if (task.Id == tasks[0].Id || task.Id == tasks[2].Id) request.ccAddresses = shared;
            requests.add(request);
        }
        VpcsNotificationEmail.enqueueRequests(requests);
        Assert.areEqual(6, [SELECT COUNT() FROM Vpcs_Notification_Email__c WITH SYSTEM_MODE]);
        Assert.isFalse(new VpcsNotificationEmailRecovery().start(null).iterator().hasNext());
        Set<String> groups = new Set<String>();
        for (String key : new VpcsRoutingSummaryRecovery().start(null)) groups.add(key);
        Assert.areEqual(new Set<String>{
            'synthetic-routing-report:BETH', 'synthetic-routing-report:STEPHANIE', 'synthetic-routing-report:SHARED'
        }, groups);
        VpcsNotificationEmail.testSummaryOutcomes = new Map<String, String>{beth=>'Accepted', stephanie=>'Accepted', shared=>'Held'};
        VpcsNotificationEmail.testSummaryTasks = new Map<String, List<Id>>();
        for (String key : groups) settleSummaryFixture(key);
        Assert.areEqual(new Set<Id>{tasks[0].Id, tasks[1].Id, tasks[3].Id}, new Set<Id>(VpcsNotificationEmail.testSummaryTasks.get(beth)));
        Assert.areEqual(new Set<Id>{tasks[2].Id}, new Set<Id>(VpcsNotificationEmail.testSummaryTasks.get(stephanie)));
        Assert.areEqual(new Set<Id>{tasks[0].Id, tasks[2].Id}, new Set<Id>(VpcsNotificationEmail.testSummaryTasks.get(shared)));
        Assert.areEqual(4, [SELECT COUNT() FROM Vpcs_Notification_Email__c WHERE Status__c='Accepted' WITH SYSTEM_MODE]);
        Assert.areEqual(2, [SELECT COUNT() FROM Vpcs_Notification_Email__c WHERE Status__c='Held' WITH SYSTEM_MODE]);

        VpcsNotificationEmail.enqueueRequests(requests);
        Assert.areEqual(6, [SELECT COUNT() FROM Vpcs_Notification_Email__c WITH SYSTEM_MODE]);
        update as system new Lead(Id=held.Id, Referral_Held__c=false);
        VpcsReferralHours.testNow = OPENING.addMinutes(6);
        Assert.isFalse(new VpcsRoutingSummaryRecovery().start(null).iterator().hasNext());
        Assert.areEqual(4, [SELECT COUNT() FROM Vpcs_Notification_Email__c WHERE Status__c='Accepted' WITH SYSTEM_MODE]);
        Assert.areEqual(2, [SELECT COUNT() FROM Vpcs_Notification_Email__c WHERE Status__c='Held' WITH SYSTEM_MODE]);
    }

    @IsTest
    static void oversizedRoutingSummaryRejectsBeforeWritingAnyNotification() {
        useClock(OPENING);
        bindRegionalTaskOwner(UserInfo.getUserId());
        Lead lead = source();
        Task task = new Task(OwnerId=UserInfo.getUserId(), WhoId=lead.Id, Subject='Synthetic summary boundary');
        insert as system task;
        List<VpcsNotificationEmail.Request> requests = new List<VpcsNotificationEmail.Request>();
        for (Integer index=0; index<201; index++) {
            VpcsNotificationEmail.Request request = routingNotice(lead.Id, task.Id);
            request.eventKey += ':' + index;
            requests.add(request);
        }
        try {
            VpcsNotificationEmail.enqueueRequests(requests);
            Assert.fail('Expected rejection above the producer summary bound.');
        } catch (VpcsNotificationEvent.WriteException failure) {
            Assert.isTrue(failure.getMessage().contains('exceeded 200 intents'));
        }
        Assert.areEqual(0, [SELECT COUNT() FROM Vpcs_Notification_Event__c WITH SYSTEM_MODE]);
        Assert.areEqual(0, [SELECT COUNT() FROM Vpcs_Notification_Email__c WITH SYSTEM_MODE]);
    }

    @IsTest
    static void summaryRecoveryClaimsMoreThanEightWithoutChangingOrdinaryScope() {
        useClock(OPENING);
        bindRegionalTaskOwner(UserInfo.getUserId());
        Id sourceId = source().Id;
        List<Task> tasks = new List<Task>();
        for (Integer index=0; index<12; index++) {
            tasks.add(new Task(OwnerId=UserInfo.getUserId(), WhoId=sourceId, Subject='Synthetic summary '+index));
        }
        insert as system tasks;
        List<VpcsNotificationEmail.Request> requests = new List<VpcsNotificationEmail.Request>();
        for (Task task : tasks) requests.add(routingNotice(sourceId, task.Id));
        VpcsNotificationEmail.enqueueRequests(requests);
        VpcsReferralPolicy.testCaptureClock = true;
        Test.startTest();
        VpcsRoutingSummaryRecovery.recover(OPENING);
        VpcsRoutingSummaryRecovery.recover(OPENING);
        Assert.areEqual(1, [SELECT COUNT() FROM AsyncApexJob
            WHERE ApexClass.Name='VpcsRoutingSummaryRecovery' AND JobType='BatchApex' WITH SYSTEM_MODE]);
        new VpcsRoutingSummaryRecovery().execute(null, new List<String>{'synthetic-routing-report:BETH'});
        Assert.areEqual(12, [SELECT COUNT() FROM Vpcs_Notification_Email__c WHERE Status__c='Processing' WITH SYSTEM_MODE]);
        Test.stopTest();
    }

    private static void settleSummaryFixture(String groupKey) {
        Set<Id> ids = new Set<Id>();
        Datetime now = VpcsReferralHours.now();
        for (Vpcs_Notification_Email__c row : [
            SELECT Id FROM Vpcs_Notification_Email__c WHERE Summary_Group__c=:groupKey AND Status__c='Pending'
            AND (Next_Eligible_At__c=null OR Next_Eligible_At__c<=:now) WITH SYSTEM_MODE
        ]) {
            ids.add(row.Id);
            commitClaim(row.Id);
        }
        VpcsNotificationEmail.settle(JOB, ids);
    }

    @IsTest
    static void separatelyRecordsCapturedEmailAndHonorsSimulationSwitch() {
        useClock(OPENING);
        VpcsReferralPolicy.testCaptureClock = false;
        queue(firstNotice(source()));
        Vpcs_Notification_Email__c delivery = email();
        commitClaim(delivery.Id);
        VpcsNotificationEmail.testOutcomes = new Map<Id, String>{ delivery.Id => 'Captured' };
        VpcsNotificationEmail.settle(JOB, new Set<Id>{delivery.Id});
        Assert.areEqual('Captured', email().Status__c);
        Assert.areEqual(OPENING, email().Captured_At__c);
        Assert.isNull(email().Released_At__c);
        Assert.isNull(source().Referral_Initial_Handoff_At__c);

        VpcsReferralPolicy.testCaptureClock = true;
        VpcsNotificationEvent.recordCaptured(new Map<Id, Datetime>{delivery.Notification_Event__c => OPENING});
        Boolean sandbox = [SELECT IsSandbox FROM Organization WITH SYSTEM_MODE LIMIT 1].IsSandbox;
        Vpcs_Notification_Event__c event = [
            SELECT First_Released_At__c, First_Captured_At__c, Simulated__c
            FROM Vpcs_Notification_Event__c WHERE Id=:delivery.Notification_Event__c WITH SYSTEM_MODE
        ];
        Assert.areEqual(sandbox, event.Simulated__c);
        Assert.areEqual(sandbox ? OPENING : null, event.First_Captured_At__c);
        Assert.isNull(event.First_Released_At__c);
        Assert.areEqual(sandbox ? OPENING : null, source().Referral_Initial_Handoff_At__c);
    }

    @IsTest
    static void fourthReminderIsCountedOnceAndQueuesOneEscalation() {
        Datetime dueAt = OPENING.addHours(4);
        useClock(dueAt);
        Lead lead = source();
        update as system new Lead(Id=lead.Id, Referral_Initial_Handoff_At__c=OPENING,
            Last_Speed_To_Lead_Reminder__c=dueAt.addHours(-1), Referral_Clock_Due_At__c=dueAt,
            Speed_To_Lead_Reminder_Count__c=3);
        VpcsNotificationEmail.Request request = firstNotice(lead);
        request.actionName = 'PORTAL_REMINDER';
        request.purpose = 'PORTAL_REMINDER';
        request.eventKey = 'PORTAL_REMINDER:4';
        queue(request);
        Vpcs_Notification_Email__c delivery = email();
        commitClaim(delivery.Id);
        VpcsNotificationEmail.testOutcomes = new Map<Id, String>{delivery.Id => 'Accepted'};
        VpcsNotificationEmail.settle(JOB, new Set<Id>{delivery.Id});
        VpcsNotificationEvent.recordSuccess(new Map<Id, Datetime>{
            delivery.Notification_Event__c => OPENING.addHours(8).addSeconds(1)
        });

        Assert.areEqual('Urgent', source().Status);
        Assert.areEqual(4, VpcsReferralClock.reminderCount(source()));
        Assert.isNull(source().Referral_Clock_Due_At__c);
        Assert.areEqual(1, [SELECT COUNT() FROM Vpcs_Notification_Email__c WHERE Action_Name__c='PORTAL_ESCALATION' WITH SYSTEM_MODE]);
        Vpcs_Notification_Event__c reminder = [
            SELECT Event_Key__c, Source_Record_Id__c, Partner_Record_Id__c, Kind__c, Expected_Status__c,
                Expected_Next_Contact__c, Status_Sequence__c, Assignment_Version__c,
                First_Released_At__c, First_Captured_At__c
            FROM Vpcs_Notification_Event__c WHERE Id=:delivery.Notification_Event__c WITH SYSTEM_MODE
        ];
        Assert.areEqual(VpcsNotificationEvent.DispatchState.READY,
            VpcsNotificationEvent.clockDisposition(reminder, VpcsNotificationEvent.lockLeads(new Set<Id>{lead.Id}).get(lead.Id),
                VpcsReferralHours.current(), dueAt.addMinutes(1)));
    }

    @IsTest
    static void firstReminderReceiptAtClosureKeepsCountAndDueForReview() {
        Datetime dueAt = OPENING.addHours(7);
        useClock(dueAt);
        Lead lead = source();
        update as system new Lead(Id=lead.Id, Referral_Initial_Handoff_At__c=OPENING,
            Last_Speed_To_Lead_Reminder__c=dueAt.addHours(-1), Referral_Clock_Due_At__c=dueAt,
            Speed_To_Lead_Reminder_Count__c=3);
        VpcsNotificationEmail.Request request = firstNotice(lead);
        request.actionName = 'PORTAL_REMINDER';
        request.purpose = 'PORTAL_REMINDER';
        request.eventKey = 'PORTAL_REMINDER:4';
        queue(request);
        Id eventId = email().Notification_Event__c;
        Datetime providerAccepted = OPENING.addHours(8).addSeconds(1);
        VpcsNotificationEvent.recordSuccess(new Map<Id, Datetime>{eventId=>providerAccepted});
        Vpcs_Notification_Event__c tracked = [
            SELECT First_Released_At__c, Reconciliation_Required__c
            FROM Vpcs_Notification_Event__c WHERE Id=:eventId WITH SYSTEM_MODE
        ];
        Assert.areEqual(providerAccepted, tracked.First_Released_At__c);
        Assert.isTrue(tracked.Reconciliation_Required__c);
        Assert.areEqual(3, VpcsReferralClock.reminderCount(source()));
        Assert.areEqual(dueAt, source().Referral_Clock_Due_At__c);
        Assert.areEqual('New:_Not_Contacted', source().Status);
        Assert.areEqual(0, [SELECT COUNT() FROM Vpcs_Notification_Email__c WHERE Action_Name__c='PORTAL_ESCALATION' WITH SYSTEM_MODE]);
    }

    @IsTest
    static void adoptedTimerAdvancesOnlyWithActualReminderAndKeepsInitialReceiptBlank() {
        Datetime dueAt = OPENING.addHours(1);
        useClock(dueAt);
        Lead lead = source();
        update as system new Lead(Id=lead.Id, Referral_Clock_Adopted_At__c=OPENING,
            Referral_Clock_Due_At__c=dueAt, Speed_To_Lead_Reminder_Count__c=0);
        VpcsNotificationEmail.Request request = firstNotice(lead);
        request.actionName = 'PORTAL_REMINDER';
        request.purpose = 'PORTAL_REMINDER';
        request.eventKey = 'PORTAL_REMINDER:1';
        queue(request);
        Vpcs_Notification_Email__c delivery = email();
        Assert.isNull(source().Referral_Initial_Handoff_At__c);
        Assert.areEqual(0, VpcsReferralClock.reminderCount(source()));
        commitClaim(delivery.Id);
        VpcsNotificationEmail.testOutcomes = new Map<Id, String>{delivery.Id => 'Accepted'};
        VpcsNotificationEmail.settle(JOB, new Set<Id>{delivery.Id});

        Assert.areEqual(1, VpcsReferralClock.reminderCount(source()));
        Assert.areEqual(dueAt.addHours(1), source().Referral_Clock_Due_At__c);
        Assert.areEqual(OPENING, source().Referral_Clock_Adopted_At__c);
        Assert.isNull(source().Referral_Initial_Handoff_At__c);
        Assert.areEqual(0, [SELECT COUNT() FROM Vpcs_Notification_Event__c WHERE Kind__c='INITIAL_AGENT' WITH SYSTEM_MODE]);
    }

    @IsTest
    static void bulkOutboxOptionRemainsOffUntilActivated() {
        useClock(OPENING);
        Lead lead = source();
        VpcsReferralPolicy.testEnabled = false;
        Assert.isFalse(queue(firstNotice(lead)).queued);
        Assert.areEqual(0, [SELECT COUNT() FROM Vpcs_Notification_Email__c WITH SYSTEM_MODE]);

        VpcsReferralPolicy.testEnabled = true;
        List<VpcsNotificationEmail.Request> requests = new List<VpcsNotificationEmail.Request>();
        for (Integer index = 0; index < 200; index++) {
            VpcsNotificationEmail.Request request = firstNotice(lead);
            request.actionName = 'Lead.New_Lead_Alert_Unassigned_Customer';
            request.purpose = 'INTAKE_ADMIN';
            request.recipientRole = 'ADMIN';
            request.eventKey = 'INTAKE_ADMIN:' + index;
            request.partnerId = null;
            requests.add(request);
        }
        Test.startTest();
        Integer queries = Limits.getQueries();
        Assert.areEqual(200, VpcsNotificationEmail.enqueueRequests(requests).size());
        Assert.isTrue(Limits.getQueries() - queries < 10, 'Bulk enrollment must not query per notification.');
        Test.stopTest();
        Assert.areEqual(200, [SELECT COUNT() FROM Vpcs_Notification_Event__c WITH SYSTEM_MODE]);
        Assert.areEqual(200, [SELECT COUNT() FROM Vpcs_Notification_Email__c WHERE Status__c='Pending' WITH SYSTEM_MODE]);
    }

    @IsTest
    static void pausedDispatchStillEnrollsWithoutFallingBackToNativeEmail() {
        useClock(OPENING);
        VpcsRegionalDispatchControl.testBindings.put('BETH', false);
        Assert.isTrue(queue(firstNotice(source())).queued);
        Vpcs_Notification_Email__c delivery = email();
        VpcsNotificationEmail.claim(new Set<Id>{delivery.Id});
        VpcsNotificationEmail.recover();
        Assert.areEqual('Pending', email().Status__c);
        Assert.isNull(email().Claim_Job_Id__c);
        Assert.isNull(source().Referral_Initial_Handoff_At__c);
    }

    @IsTest
    static void occupiedQueueableSlotStillLeavesCommittedWorkForRecovery() {
        Test.startTest();
        AsyncOptions options = new AsyncOptions();
        options.MaximumQueueableStackDepth = 2;
        System.enqueueJob(new OccupiedProducer(), options);
        Test.stopTest();

        useClock(OPENING);
        Vpcs_Notification_Email__c delivery = email();
        Assert.areEqual('Pending', delivery.Status__c);
        Assert.isNull(delivery.Claim_Job_Id__c);
        Database.QueryLocatorIterator pending = new VpcsNotificationEmailRecovery().start(null).iterator();
        Assert.isTrue(pending.hasNext());
        Assert.areEqual(delivery.Id, pending.next().Id);
        Assert.isFalse(pending.hasNext());
    }

    @IsTest
    static void recoveryClaimsDueWorkButLeavesPriorHeldResultIntact() {
        useClock(OPENING);
        Lead lead = source();
        VpcsNotificationEmail.Request first = unknownAdminAction(lead, 'TEST_RECOVERY_FIRST');
        VpcsNotificationEmail.Request second = unknownAdminAction(lead, 'TEST_RECOVERY_SECOND');
        second.actionName = 'UNSUPPORTED_SYNTHETIC_SECOND';
        VpcsNotificationEmail.enqueueRequests(new List<VpcsNotificationEmail.Request>{first, second});
        Map<String, Vpcs_Notification_Email__c> rows = new Map<String, Vpcs_Notification_Email__c>();
        for (Vpcs_Notification_Email__c delivery : [
            SELECT Id, Status__c, Action_Name__c FROM Vpcs_Notification_Email__c WITH SYSTEM_MODE
        ]) {
            rows.put(delivery.Action_Name__c, delivery);
        }
        Id pendingId = rows.get(first.actionName).Id;
        Id heldId = rows.get(second.actionName).Id;
        update as system new Vpcs_Notification_Email__c(Id=heldId, Status__c='Held', Result_Reason__c='Previous review');

        Test.startTest();
        new VpcsNotificationEmailRecovery().execute(null, new List<SObject>{rows.get(first.actionName), rows.get(second.actionName)});
        Map<Id, Vpcs_Notification_Email__c> claimed = new Map<Id, Vpcs_Notification_Email__c>([
            SELECT Id, Status__c, Result_Reason__c, Claim_Job_Id__c FROM Vpcs_Notification_Email__c WITH SYSTEM_MODE
        ]);
        Assert.areEqual('Processing', claimed.get(pendingId).Status__c);
        Assert.isNotNull(claimed.get(pendingId).Claim_Job_Id__c);
        Assert.areEqual('Held', claimed.get(heldId).Status__c);
        Assert.areEqual('Previous review', claimed.get(heldId).Result_Reason__c);
        Test.stopTest();
    }

    @IsTest
    static void unknownNativeActionDoesNotSynthesizeAcceptance() {
        useClock(OPENING);
        Lead lead = source();
        VpcsNotificationEmail.Request request = unknownAdminAction(lead, 'UNKNOWN_NATIVE');
        request.relatedRecordId = String.valueOf(lead.Id);
        request.resolveRegionalAdmin = true;
        request.operationalCopy = 'admin@veteranpcs.com,info@veteranpcs.com';
        request.attachmentIds = new List<String>{'069000000000001AAA'};
        queue(request);
        Vpcs_Notification_Email__c delivery = email();
        commitClaim(delivery.Id);
        VpcsNotificationEmail.settle(JOB, new Set<Id>{delivery.Id});
        Assert.areEqual('Held', email().Status__c);
        Assert.isNull(email().Released_At__c);
    }

    @IsTest
    static void heldOpportunityKeepsPartnerFollowupAndDispatchesAfterHoursAfterRelease() {
        Datetime overnight = OPENING.addHours(12);
        useClock(overnight);
        Lead lead = source();
        Opportunity deal = new Opportunity(RecordTypeId=Opportunity.SObjectType.getDescribe()
            .getRecordTypeInfosByDeveloperName().get('Customer').getRecordTypeId(), Name='Synthetic under contract',
            StageName='Under Contract', CloseDate=Date.today().addDays(20), Destination_State__c='CO',
            Agent__c=lead.Agent__c, Referral_Held__c=true);
        VpcsReferralPolicy.testEnabled = true;
        insert as system deal;
        // Intake creates a Tracking opportunity. Advance it through the normal update path.
        update as system new Opportunity(Id=deal.Id, StageName='Under Contract');
        update as system new Account(Id=lead.Agent__c, Active_on_Website__pc=false);
        // Exercise the daily producer with the post-update CRM state, including its partner and date snapshots.
        VpcsReferralProducers.daily(new Set<Id>(), new Set<Id>{deal.Id});
        String sourceId = String.valueOf(deal.Id);
        Vpcs_Notification_Email__c row = [SELECT Id, Next_Eligible_At__c FROM Vpcs_Notification_Email__c
            WHERE Action_Name__c='DAILY_STATUS' AND Action_Record_Id__c=:sourceId WITH SYSTEM_MODE LIMIT 1];
        Assert.areEqual(overnight, row.Next_Eligible_At__c);
        commitClaim(row.Id);
        VpcsNotificationEmail.testOutcomes = new Map<Id,String>{row.Id=>'Accepted'};
        VpcsNotificationEmail.settle(JOB, new Set<Id>{row.Id});
        Assert.areEqual('Pending', [SELECT Status__c FROM Vpcs_Notification_Email__c WHERE Id=:row.Id WITH SYSTEM_MODE].Status__c);
        update as system new Opportunity(Id=deal.Id, Referral_Held__c=false);
        VpcsNotificationEmail.resumePartnerEmails(new Set<Id>{deal.Id});
        Opportunity reopened = [SELECT Id, RecordTypeId, OwnerId, Agent__c, Lender__c, Destination_State__c, StageName,
            IsClosed, Referral_Held__c, Routing_Status_Sequence__c, Next_Contact_Date__c FROM Opportunity WHERE Id=:deal.Id WITH SYSTEM_MODE];
        Vpcs_Notification_Event__c intended = [SELECT Kind__c, Partner_Record_Id__c, Expected_Status__c, Status_Sequence__c,
            Expected_Next_Contact__c, Assignment_Version__c FROM Vpcs_Notification_Event__c WHERE Source_Record_Id__c=:sourceId
            AND Kind__c='STATUS' WITH SYSTEM_MODE LIMIT 1];
        Assert.isFalse(reopened.Referral_Held__c);
        Assert.areEqual('Under Contract', reopened.StageName, 'The test requires an open, daily-eligible Opportunity.');
        Assert.isTrue(VpcsNotificationEvent.isCurrentSource(intended, reopened), 'A hold release preserves the event snapshot.');
        VpcsNotificationEmail.claim(new Set<Id>{row.Id});
        Assert.areEqual('Processing', [SELECT Status__c FROM Vpcs_Notification_Email__c WHERE Id=:row.Id WITH SYSTEM_MODE].Status__c);
        commitClaim(row.Id);
        VpcsNotificationEmail.settle(JOB, new Set<Id>{row.Id});
        Assert.areEqual(overnight, [SELECT Released_At__c FROM Vpcs_Notification_Email__c WHERE Id=:row.Id WITH SYSTEM_MODE].Released_At__c);
    }

    @IsTest
    static void supersededClosingAttachmentIsHeldBeforeNativeHandoff() {
        useClock(OPENING);
        Lead lead = source();
        Id customerType = Opportunity.SObjectType.getDescribe()
            .getRecordTypeInfosByDeveloperName().get('Customer').getRecordTypeId();
        Opportunity opportunity = new Opportunity(RecordTypeId=customerType, Name='Synthetic Hours Deal',
            StageName='Tracking', CloseDate=Date.today().addMonths(1), Destination_State__c='CO',
            Agent__c=lead.Agent__c);
        VpcsReferralPolicy.testEnabled = false;
        insert as system opportunity;
        VpcsReferralPolicy.testEnabled = true;
        ContentVersion first = new ContentVersion(Title='Synthetic closing attachment',
            PathOnClient='closing.txt', VersionData=Blob.valueOf('Synthetic v1'), FirstPublishLocationId=lead.Agent__c);
        insert as system first;
        Id documentId = [SELECT ContentDocumentId FROM ContentVersion WHERE Id=:first.Id WITH SYSTEM_MODE].ContentDocumentId;

        VpcsNotificationEmail.Request request = unknownAdminAction(lead, 'CLOSED_ADMIN');
        request.recordId = String.valueOf(opportunity.Id);
        request.relatedRecordId = String.valueOf(opportunity.Id);
        request.attachmentIds = new List<String>{String.valueOf(first.Id)};
        queue(request);
        Vpcs_Notification_Email__c row = email();
        commitClaim(row.Id);
        insert as system new ContentVersion(Title='Synthetic closing attachment', PathOnClient='closing.txt',
            ContentDocumentId=documentId, VersionData=Blob.valueOf('Synthetic v2'));

        VpcsNotificationEmail.settle(JOB, new Set<Id>{row.Id});
        Vpcs_Notification_Email__c held = [
            SELECT Status__c, Result_Reason__c, Released_At__c FROM Vpcs_Notification_Email__c WHERE Id=:row.Id WITH SYSTEM_MODE
        ];
        Assert.areEqual('Held', held.Status__c);
        Assert.isTrue(held.Result_Reason__c.contains('attachment changed'));
        Assert.isNull(held.Released_At__c);
    }

    @IsTest
    static void malformedPayloadAndAbandonedClaimAreNeverRetried() {
        useClock(OPENING);
        Lead lead = source();
        queue(unknownAdminAction(lead, 'MALFORMED_PAYLOAD'));
        Vpcs_Notification_Email__c row = email();
        commitClaim(row.Id);
        update as system new Vpcs_Notification_Email__c(Id=row.Id, Payload__c='bad incomplete JSON');
        VpcsNotificationEmail.settle(JOB, new Set<Id>{row.Id});
        Assert.areEqual('Held', email().Status__c);

        update as system new Vpcs_Notification_Email__c(Id=row.Id, Status__c='Processing', Claim_Job_Id__c='not-an-apex-job',
            Last_Attempt_At__c=OPENING.addDays(-2));
        VpcsNotificationEmail.recover();
        Vpcs_Notification_Email__c held = email();
        Assert.areEqual('Held', held.Status__c);
        Assert.isNull(held.Released_At__c);
        Assert.areEqual(0, [SELECT COUNT() FROM AsyncApexJob WHERE ApexClass.Name='VpcsNotificationEmailRecovery' WITH SYSTEM_MODE]);
    }

    @IsTest
    static void recoveryEnumeratesFiveHundredDueRowsWithoutReleasingThem() {
        useClock(OPENING.addHours(-1));
        Lead lead = source();
        for (Integer batchIndex = 0; batchIndex < 3; batchIndex++) {
            List<VpcsNotificationEmail.Request> requests = new List<VpcsNotificationEmail.Request>();
            Integer size = batchIndex < 2 ? 200 : 100;
            for (Integer index = 0; index < size; index++) {
                VpcsNotificationEmail.Request request = firstNotice(lead);
                request.actionName = 'Lead.New_Lead_Alert_Unassigned_Customer';
                request.purpose = 'INTAKE_ADMIN';
                request.recipientRole = 'ADMIN';
                request.eventKey = 'INTAKE_ADMIN:' + batchIndex + ':' + index;
                request.partnerId = null;
                requests.add(request);
            }
            VpcsNotificationEmail.enqueueRequests(requests);
        }
        VpcsNotificationEmailRecovery sweep = new VpcsNotificationEmailRecovery();
        Assert.isTrue(sweep.start(null).iterator().hasNext());
        Database.QueryLocatorIterator pending = sweep.start(null).iterator();
        Integer count = 0;
        while (pending.hasNext()) {
            pending.next();
            count++;
        }
        Assert.areEqual(500, count);
        Assert.areEqual(500, [SELECT COUNT() FROM Vpcs_Notification_Email__c WHERE Status__c='Pending' WITH SYSTEM_MODE]);
        Assert.isNull(source().Referral_Initial_Handoff_At__c);
    }

    @IsTest
    static void captureStopsBeforeAnyEmailTransport() {
        if (![SELECT IsSandbox FROM Organization WITH SYSTEM_MODE LIMIT 1].IsSandbox) {
            return;
        }
        useClock(OPENING);
        VpcsReferralPolicy.testCaptureClock = true;
        queue(firstNotice(source()));
        Vpcs_Notification_Email__c delivery = email();
        commitClaim(delivery.Id);
        Integer invocations = Limits.getEmailInvocations();
        VpcsNotificationEmail.settle(JOB, new Set<Id>{delivery.Id});
        Assert.areEqual(invocations, Limits.getEmailInvocations());
        Assert.areEqual('Captured', email().Status__c);
        Assert.isNull(email().Released_At__c);
        Assert.isNull(source().Referral_Initial_Handoff_At__c);
    }

    @IsTest
    static void apexFacadesRenderInCaptureAndRejectUnavailableHandoffs() {
        useClock(OPENING);
        VpcsReferralPolicy.testCaptureClock = true;
        bindRegionalTaskOwner(UserInfo.getUserId());
        Lead record = source();
        Task relatedTask = new Task(Subject='Synthetic routing task', OwnerId=UserInfo.getUserId(), WhoId=record.Id);
        insert as system relatedTask;
        update as system new Task(Id=relatedTask.Id, Subject='Synthetic routing task revised');
        Lead lead = VpcsNotificationEvent.lockLeads(new Set<Id>{record.Id}).get(record.Id);
        Integer sends = Limits.getEmailInvocations();

        Assert.areEqual('Captured', VpcsReferralProducers.dispatchEmail('PORTAL_REMINDER', lead, null, null));
        Assert.isTrue(VpcsReferralProducers.testRenderedEmail.getHtmlBody().contains('View &amp; Accept Your Lead'));
        Assert.isTrue(VpcsReferralProducers.testRenderedEmail.getHtmlBody().contains('every working hour'));
        Assert.areEqual('Captured', VpcsReferralProducers.dispatchEmail('DAILY_STATUS', lead, null, null));
        Assert.areEqual('(Update Needed) ' + lead.Name + ' - VeteranPCS',
            VpcsReferralProducers.testRenderedEmail.getSubject());
        Assert.isTrue(VpcsReferralProducers.testRenderedEmail.getHtmlBody().contains('/s/lead-update?leadId=' + lead.Id));
        lead.Status = 'Urgent';
        Assert.areEqual('Captured', VpcsReferralProducers.dispatchEmail('PORTAL_ESCALATION', lead, null, null));
        Assert.isTrue(VpcsReferralProducers.testRenderedEmail.getSubject().startsWith('Lead Escalated to Urgent'));
        String routingPayload = JSON.serialize(new Map<String, String>{'relatedRecordId'=>String.valueOf(relatedTask.Id)});
        Assert.areEqual('Captured', VpcsReferralProducers.dispatchEmail('ROUTING_EXCEPTION', lead, null,
            routingPayload));
        Assert.areEqual('Synthetic routing task revised | ' + URL.getOrgDomainUrl().toExternalForm() + '/' + relatedTask.Id,
            VpcsReferralProducers.testRenderedEmail.getPlainTextBody());
        Task secondTask = new Task(Subject='Synthetic second routing task', OwnerId=UserInfo.getUserId(), WhoId=record.Id);
        insert as system secondTask;
        Set<Id> currentTaskIds = new Set<Id>{relatedTask.Id, secondTask.Id};
        List<Task> currentTasks = [
            SELECT Id, Subject, IsClosed FROM Task WHERE Id IN :currentTaskIds
            WITH SYSTEM_MODE ORDER BY Subject DESC
        ];
        Assert.areEqual('Captured', VpcsReferralProducers.dispatchRoutingSummary('tech@veteranpcs.com', currentTasks));
        Assert.areEqual('Regional routing exceptions', VpcsReferralProducers.testRenderedEmail.getSubject());
        String summary = VpcsReferralProducers.testRenderedEmail.getPlainTextBody();
        Assert.isTrue(summary.contains('Synthetic routing task revised | ' + URL.getOrgDomainUrl().toExternalForm() + '/' + relatedTask.Id));
        Assert.isTrue(summary.contains('Synthetic second routing task | ' + URL.getOrgDomainUrl().toExternalForm() + '/' + secondTask.Id));
        Assert.areEqual('Held', VpcsReferralProducers.dispatchRoutingSummary('unapproved@example.test', currentTasks));
        update as system new Task(Id=relatedTask.Id, Status='Completed');
        Assert.areEqual('Canceled', VpcsReferralProducers.dispatchEmail('ROUTING_EXCEPTION', lead, null, routingPayload));
        Assert.areEqual('Held', VpcsReferralProducers.dispatchEmail('DAILY_STATUS',
            new Lead(Destination_State__c='CO'), null, null));
        VpcsReferralHours.testNow = OPENING.addHours(8);
        Assert.areEqual('Captured', VpcsReferralProducers.dispatchEmail('PORTAL_REMINDER', lead, null, null));
        VpcsReferralHours.testNow = OPENING;
        VpcsReferralHours.testCalendar = null;
        Assert.areEqual('Captured', VpcsReferralProducers.dispatchEmail('PORTAL_REMINDER', lead, null, null));
        Assert.areEqual(sends, Limits.getEmailInvocations());
    }

    private class OccupiedProducer implements Queueable {
        public void execute(QueueableContext context) {
            useClock(OPENING);
            VpcsNotificationEmail.suppressWake = false;
            System.enqueueJob(new SlotConsumer());
            Assert.isTrue(queue(firstNotice(source())).queued);
            Assert.areEqual(1, Limits.getQueueableJobs());
        }
    }

    private class SlotConsumer implements Queueable {
        public void execute(QueueableContext context) {}
    }

    private static VpcsNotificationEmail.Result queue(VpcsNotificationEmail.Request request) {
        return VpcsNotificationEmail.enqueueRequests(new List<VpcsNotificationEmail.Request>{request})[0];
    }

    private static VpcsNotificationEmail.Request firstNotice(Lead lead) {
        VpcsNotificationEmail.Request request = new VpcsNotificationEmail.Request();
        request.actionName = 'Lead.New_Lead_Alert_to_Agent_V2';
        request.recordId = String.valueOf(lead.Id);
        request.partnerId = String.valueOf(lead.Agent__c);
        request.recipientRole = 'AGENT';
        request.purpose = 'INITIAL_AGENT';
        request.eventKey = 'INITIAL_AGENT';
        return request;
    }

    private static VpcsNotificationEmail.Request unknownAdminAction(Lead lead, String key) {
        VpcsNotificationEmail.Request request = firstNotice(lead);
        request.actionName = 'UNSUPPORTED_SYNTHETIC_ACTION';
        request.purpose = key;
        request.recipientRole = 'ADMIN';
        request.eventKey = key;
        request.partnerId = null;
        return request;
    }

    private static VpcsNotificationEmail.Request routingNotice(Id sourceId, Id taskId) {
        VpcsNotificationEmail.Request request = VpcsReferralProducers.request(sourceId, 'ROUTING_EXCEPTION', 'ADMIN',
            'ROUTING_EXCEPTION', 'ROUTING_EXCEPTION:' + taskId + ':synthetic');
        request.relatedRecordId = String.valueOf(taskId);
        request.summaryGroup = 'synthetic-routing-report';
        return request;
    }

    private static void bindRegionalTaskOwner(Id owner) {
        VpcsCustomerRouting.testBindings = new Map<String, VpcsCustomerRouting.Binding>{
            'BETH' => new VpcsCustomerRouting.Binding(owner, '+17192495359', 'tech@veteranpcs.com',
                'https://veteranpcs--webdev.sandbox.my.site.com/s/agent-portal')
        };
    }

    private static Lead source() {
        return [
            SELECT Id, Agent__c, Status, Referral_Initial_Handoff_At__c, Referral_Clock_Adopted_At__c, Referral_Clock_Due_At__c,
                   Referral_Clock_Issue__c, Speed_To_Lead_Reminder_Count__c
            FROM Lead WHERE LastName='Hours Outbox Lead' WITH SYSTEM_MODE LIMIT 1
        ];
    }

    private static Vpcs_Notification_Email__c email() {
        return [
            SELECT Id, Status__c, Claim_Job_Id__c, Next_Eligible_At__c, Released_At__c, Captured_At__c,
                   Notification_Event__c, Payload__c FROM Vpcs_Notification_Email__c WITH SYSTEM_MODE LIMIT 1
        ];
    }

    private static void commitClaim(Id id) {
        update as system new Vpcs_Notification_Email__c(Id=id, Status__c='Processing', Claim_Job_Id__c=String.valueOf(JOB),
            Last_Attempt_At__c=VpcsReferralHours.now());
    }

    private static void useClock(Datetime at) {
        VpcsNotificationEmail.testIntroductionLinkReadable = true;
        VpcsReferralPolicy.testEnabled = true;
        VpcsReferralPolicy.testCaptureClock = false;
        VpcsRegionalDispatchControl.testBindings = new Map<String, Boolean>{'BETH'=>true, 'STEPHANIE'=>true};
        VpcsReferralHours.useTestCalendar = true;
        VpcsReferralHours.testCalendar = new TestCalendar();
        VpcsReferralHours.testNow = at;
        VpcsNotificationEmail.suppressWake = true;
    }

    private class TestCalendar implements VpcsReferralHours.Calendar {
        public Boolean isWithin(Datetime at) {
            return (at >= OPENING && at < OPENING.addHours(8)) ||
                (at >= OPENING.addDays(1) && at < OPENING.addDays(1).addHours(8));
        }
        public Datetime nextOpening(Datetime at) {
            return isWithin(at) ? at : (at < OPENING ? OPENING : OPENING.addDays(1));
        }
        public Datetime addWorking(Datetime at, Long durationMs) {
            return Datetime.newInstance(at.getTime() + durationMs);
        }
        public Long workingBetween(Datetime fromTime, Datetime toTime) {
            return toTime.getTime() - fromTime.getTime();
        }
    }
}
