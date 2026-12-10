@IsTest
private class VpcsReferralHoldControllerTest {
    private static final Datetime INITIAL_AT = Datetime.newInstanceGmt(2026, 11, 28, 17, 0, 0);

    @TestSetup
    static void setupPermissions() {
        User beth = actor('twhbeth');
        User steph = actor('twhsteph');
        User denied = actor('twhdeny');
        User standard = actor('twhstd');
        standard.ProfileId = [SELECT Id FROM Profile WHERE Name = 'Standard User' WITH SYSTEM_MODE LIMIT 1].Id;
        insert as system new List<User>{beth, steph, denied, standard};
        Id permissionId = [
            SELECT Id FROM PermissionSet WHERE Name = 'VPCS_Referral_Notification_Operator' WITH SYSTEM_MODE LIMIT 1
        ].Id;
        insert as system new List<PermissionSetAssignment>{
            new PermissionSetAssignment(AssigneeId = beth.Id, PermissionSetId = permissionId),
            new PermissionSetAssignment(AssigneeId = steph.Id, PermissionSetId = permissionId),
            new PermissionSetAssignment(AssigneeId = standard.Id, PermissionSetId = permissionId)
        };
    }

    @IsTest
    static void regionalOwnerCanPauseAndReleaseWithExpectedState() {
        bindClockAndRoutes();
        Lead record = referral('CO');
        User beth = userWithAlias('twhbeth');
        System.runAs(beth) {
            String version = VpcsReferralHoldController.getState(record.Id).version;
            expectDenial(record.Id, true, 'synthetic reason', 'stale version', 'referral changed');
            expectDenial(record.Id, true, ' ', version, 'Enter a hold reason');
            Integer emailInvocations = Limits.getEmailInvocations();
            VpcsReferralHoldController.setHold(record.Id, true, '  Synthetic review  ', version);

            VpcsReferralPortalStatus paused = VpcsReferralHoldController.getState(record.Id);
            Assert.areEqual('Paused', paused.status);
            Assert.isTrue(paused.held);
            Assert.areEqual('Synthetic review', paused.holdReason);
            Assert.isNull(paused.nextAt);
            expectDenial(record.Id, false, null, version, 'referral changed');
            Lead persisted = clockFields(record.Id);
            Assert.areEqual(INITIAL_AT.addMinutes(15), persisted.Referral_Held_At__c);
            Assert.areEqual(2700000, persisted.Referral_Clock_Remaining_Ms__c);
            Assert.isNull(persisted.Referral_Clock_Due_At__c);

            VpcsReferralHours.testNow = INITIAL_AT.addDays(2);
            VpcsReferralHoldController.setHold(record.Id, false, null, paused.version);
            VpcsReferralPortalStatus active = VpcsReferralHoldController.getState(record.Id);
            Assert.areEqual('Active', active.status);
            Assert.isFalse(active.held);
            Assert.isNull(active.holdReason);
            Assert.areEqual(INITIAL_AT.addDays(2).addMinutes(45), active.nextAt);

            persisted = clockFields(record.Id);
            Assert.areEqual(INITIAL_AT, persisted.Referral_Initial_Handoff_At__c);
            Assert.areEqual(INITIAL_AT, persisted.Last_Speed_To_Lead_Reminder__c);
            Assert.areEqual(2, persisted.Speed_To_Lead_Reminder_Count__c);
            Assert.isNull(persisted.Referral_Held_At__c);
            Assert.isNull(persisted.Referral_Clock_Remaining_Ms__c);
            Assert.areEqual(emailInvocations, Limits.getEmailInvocations(), 'Control changes do not send email.');
        }
    }

    @IsTest
    static void opportunityPartnerHoldFollowsRegionalOwnerAndChecksCommittedClaims() {
        bindClockAndRoutes();
        User owner = userWithAlias('twhbeth');
        Opportunity deal = new Opportunity(RecordTypeId=Opportunity.SObjectType.getDescribe()
            .getRecordTypeInfosByDeveloperName().get('Customer').getRecordTypeId(), Name='Synthetic held deal',
            OwnerId=owner.Id, Destination_State__c='CO', StageName='Tracking', CloseDate=Date.today().addDays(10));
        insert as system deal;
        System.runAs(userWithAlias('twhsteph')) {
            Assert.isNull(VpcsReferralHoldController.getState(deal.Id));
            expectDenial(deal.Id, true, 'Synthetic reason', 'stale', 'unavailable');
        }
        System.runAs(owner) {
            VpcsReferralPortalStatus open = VpcsReferralHoldController.getState(deal.Id);
            VpcsReferralHoldController.setHold(deal.Id, true, 'Synthetic review', open.version);
            VpcsReferralPortalStatus held = VpcsReferralHoldController.getState(deal.Id);
            Assert.isTrue(held.held);
            Assert.areEqual('Synthetic review', held.holdReason);
            expectDenial(deal.Id, false, null, open.version, 'referral changed');
            Vpcs_Notification_Event__c event = VpcsNotificationEvent.event(deal.Id, null, 'TEST_DEAL',
                'AGENT', 'Tracking', null, INITIAL_AT);
            insert as system event;
            Vpcs_Notification_Email__c email = new Vpcs_Notification_Email__c(Notification_Event__c=event.Id,
                Delivery_Key__c=event.Event_Key__c + ':email', Action_Name__c='EMAIL_SIMPLE', Status__c='Processing');
            insert as system email;
            expectDenial(deal.Id, false, null, held.version, 'being sent');
            update as system new Vpcs_Notification_Email__c(Id=email.Id,Status__c='Held');
            VpcsReferralHoldController.setHold(deal.Id, false, null, held.version);
            Assert.isFalse(VpcsReferralHoldController.getState(deal.Id).held);
            Assert.areEqual('Held',[SELECT Status__c FROM Vpcs_Notification_Email__c WHERE Id=:email.Id WITH SYSTEM_MODE].Status__c);
        }
    }

    @IsTest
    static void policyAndOwnerRemainRequired() {
        bindClockAndRoutes();
        Lead record = referral('CO');
        String version;
        System.runAs(userWithAlias('twhbeth')) {
            version = VpcsReferralHoldController.getState(record.Id).version;
        }
        System.runAs(userWithAlias('twhdeny')) {
            Assert.isNull(VpcsReferralHoldController.getState(record.Id));
            expectDenial(record.Id, true, 'test', version, 'unavailable');
        }
        System.runAs(userWithAlias('twhsteph')) {
            Assert.isNull(VpcsReferralHoldController.getState(record.Id));
            expectDenial(record.Id, true, 'test', version, 'unavailable');
        }
        System.runAs(userWithAlias('twhbeth')) {
            VpcsReferralPolicy.testEnabled = false;
            Assert.isNull(VpcsReferralHoldController.getState(record.Id));
            expectDenial(record.Id, true, 'test', version, 'unavailable');
            VpcsReferralPolicy.testEnabled = true;
            Assert.isNotNull(VpcsReferralHoldController.getState(record.Id));
        }
    }

    @IsTest
    static void ownerCanReleaseExistingClosedHoldWithoutRestartingClock() {
        bindClockAndRoutes();
        Lead record = referral('CO');
        User beth = userWithAlias('twhbeth');
        String openVersion;
        System.runAs(beth) {
            VpcsReferralPortalStatus state = VpcsReferralHoldController.getState(record.Id);
            VpcsReferralHoldController.setHold(record.Id, true, 'Synthetic review', state.version);
            openVersion = VpcsReferralHoldController.getState(record.Id).version;
        }
        update as system new Lead(Id = record.Id, Status = 'Closed: Duplicate');
        Vpcs_Notification_Email__c closing = queuedNotice(record.Id, 'FORM_STATUS', 'Processing', 'Closed: Duplicate');
        Vpcs_Notification_Email__c acceptance = queuedNotice(record.Id, 'FORM_ACCEPTED', 'Canceled', 'New:_Attempted');
        String closedVersion;
        System.runAs(beth) {
            VpcsReferralPortalStatus closed = VpcsReferralHoldController.getState(record.Id);
            Assert.isTrue(closed.held);
            Assert.areEqual('Paused', closed.status);
            Assert.areEqual('Synthetic review', closed.holdReason);
            Assert.areEqual('Synthetic review', clockFields(record.Id).Referral_Hold_Reason_For_Owner__c);
            Assert.isNull(closed.nextAt);
            closedVersion = closed.version;
            expectDenial(record.Id, true, 'do not re-hold', closedVersion, 'unavailable');
            expectDenial(record.Id, false, null, openVersion, 'referral changed');
            expectDenial(record.Id, false, null, closedVersion, 'being sent');
        }
        System.runAs(userWithAlias('twhsteph')) {
            Assert.isNull(VpcsReferralHoldController.getState(record.Id));
            Assert.isTrue(String.isBlank(clockFields(record.Id).Referral_Hold_Reason_For_Owner__c));
            expectDenial(record.Id, false, null, closedVersion, 'unavailable');
        }
        update as system new Vpcs_Notification_Email__c(Id = closing.Id, Status__c = 'Pending');
        // Releasing a closed hold does not need a calendar to reopen the clock.
        VpcsReferralHours.testCalendar = null;
        System.runAs(beth) {
            VpcsReferralHoldController.setHold(record.Id, false, null, closedVersion);
            Assert.isNull(VpcsReferralHoldController.getState(record.Id));
            expectDenial(record.Id, true, 'do not re-hold', closedVersion, 'unavailable');
        }
        Lead result = clockFields(record.Id);
        Assert.areEqual('Closed: Duplicate', result.Status);
        Assert.areEqual(beth.Id, result.OwnerId);
        Assert.areEqual(2, VpcsReferralClock.reminderCount(result));
        Assert.areEqual(INITIAL_AT, result.Referral_Initial_Handoff_At__c);
        Assert.areEqual(INITIAL_AT, result.Last_Speed_To_Lead_Reminder__c);
        Assert.isFalse(result.Referral_Held__c);
        Assert.isNull(result.Referral_Held_At__c);
        Assert.isNull(result.Referral_Hold_Reason__c);
        Assert.isNull(result.Referral_Clock_Remaining_Ms__c);
        Assert.isNull(result.Referral_Clock_Due_At__c);
        Set<Id> noticeIds = new Set<Id>{ closing.Id, acceptance.Id };
        Map<Id, Vpcs_Notification_Email__c> retained = new Map<Id, Vpcs_Notification_Email__c>([
            SELECT Status__c FROM Vpcs_Notification_Email__c WHERE Id IN :noticeIds WITH SYSTEM_MODE
        ]);
        Assert.areEqual('Pending', retained.get(closing.Id).Status__c);
        Assert.areEqual('Canceled', retained.get(acceptance.Id).Status__c);
    }

    @IsTest
    static void ownerCannotReleaseConvertedLeadHold() {
        bindClockAndRoutes();
        Lead record = referral('CO');
        User beth = userWithAlias('twhbeth');
        String version;
        System.runAs(beth) {
            VpcsReferralPortalStatus state = VpcsReferralHoldController.getState(record.Id);
            VpcsReferralHoldController.setHold(record.Id, true, 'Synthetic review', state.version);
            version = VpcsReferralHoldController.getState(record.Id).version;
        }
        Database.LeadConvert conversion = new Database.LeadConvert();
        conversion.setLeadId(record.Id);
        conversion.setDoNotCreateOpportunity(true);
        conversion.setConvertedStatus([
            SELECT MasterLabel FROM LeadStatus WHERE IsConverted = true WITH SYSTEM_MODE LIMIT 1
        ].MasterLabel);
        Assert.isTrue(Database.convertLead(conversion, AccessLevel.SYSTEM_MODE).isSuccess());
        Assert.isTrue(clockFields(record.Id).IsConverted);
        System.runAs(beth) {
            Assert.isNull(VpcsReferralHoldController.getState(record.Id));
            expectDenial(record.Id, false, null, version, 'unavailable');
        }
    }

    @IsTest
    static void eitherClaimedChannelPreventsHoldUntilItSettles() {
        bindClockAndRoutes();
        Lead record = referral('FL');
        Vpcs_Notification_Event__c event = VpcsNotificationEvent.event(
            record.Id, record.Agent__c, 'STATUS', 'Agent', record.Status, null, INITIAL_AT
        );
        insert as system event;
        Vpcs_Notification_Email__c email = new Vpcs_Notification_Email__c(
            Notification_Event__c = event.Id, Status__c = 'Processing',
            Delivery_Key__c = event.Event_Key__c + ':email', Action_Name__c = 'synthetic'
        );
        insert as system email;
        SMS_Message_Queue__c sms = new SMS_Message_Queue__c(
            Notification_Event__c = event.Id, Related_Lead__c = record.Id, Status__c = 'Processing',
            Event_Key__c = event.Event_Key__c, Related_Partner__c = record.Agent__c,
            From_Phone_Number__c = '+17192494757', To_Phone_Number__c = '+12025550100', Message__c = 'Synthetic'
        );
        insert as system sms;

        User steph = userWithAlias('twhsteph');
        String version;
        System.runAs(steph) {
            version = VpcsReferralHoldController.getState(record.Id).version;
            expectDenial(record.Id, true, 'test', version, 'being sent');
        }
        update as system new Vpcs_Notification_Email__c(Id = email.Id, Status__c = 'Accepted');
        System.runAs(steph) {
            expectDenial(record.Id, true, 'test', version, 'being sent');
        }
        update as system new SMS_Message_Queue__c(Id = sms.Id, Status__c = 'Held');
        update as system new Lead(Id = record.Id, Referral_Clock_Issue__c = 'Reconcile uncertain handoff');
        System.runAs(steph) {
            version = VpcsReferralHoldController.getState(record.Id).version;
            VpcsReferralHoldController.setHold(record.Id, true, 'test', version);
            VpcsReferralPortalStatus state = VpcsReferralHoldController.getState(record.Id);
            Assert.isTrue(state.held);
            Assert.areEqual('Paused', state.status);
            Assert.isNull(state.nextAt);
            VpcsReferralHoldController.setHold(record.Id, false, null, state.version);
            VpcsReferralPortalStatus resumed = VpcsReferralHoldController.getState(record.Id);
            Assert.isFalse(resumed.held);
            Assert.areEqual('Delivery issue', resumed.status);
        }
        Assert.areEqual('Held', [
            SELECT Status__c FROM SMS_Message_Queue__c WHERE Id = :sms.Id WITH SYSTEM_MODE
        ].Status__c);
        Assert.areEqual('Reconcile uncertain handoff', clockFields(record.Id).Referral_Clock_Issue__c);
    }

    @IsTest
    static void privateQueueEvidenceEnforcesHoldAndReturnsOnlyEligibility() {
        bindClockAndRoutes();
        User regionalOwner = userWithAlias('twhstd');
        Id queueOwner = userWithAlias('twhsteph').Id;
        VpcsCustomerRouting.testBindings.put('BETH',
            new VpcsCustomerRouting.Binding(regionalOwner.Id, '+17192495359', null, null));
        Lead record = referral('CO');
        update as system new Lead(Id = record.Id, Referral_Initial_Handoff_At__c = null,
            Referral_Clock_Due_At__c = null, Last_Speed_To_Lead_Reminder__c = null, Speed_To_Lead_Reminder_Count__c = 0);

        Datetime primaryEligibleAt = INITIAL_AT.addHours(1);
        Datetime emailEligibleAt = primaryEligibleAt.addMinutes(5);
        Vpcs_Notification_Event__c event = VpcsNotificationEvent.event(
            record.Id, record.Agent__c, 'INITIAL_AGENT', 'AGENT', record.Status, null, primaryEligibleAt
        );
        event.OwnerId = queueOwner;
        insert as system event;
        String privatePayload = 'synthetic private queue payload';
        Vpcs_Notification_Email__c email = new Vpcs_Notification_Email__c(
            OwnerId = queueOwner, Notification_Event__c = event.Id, Status__c = 'Pending',
            Delivery_Key__c = event.Event_Key__c + ':email', Action_Name__c = 'EMAIL_SIMPLE',
            Next_Eligible_At__c = emailEligibleAt, Payload__c = JSON.serialize(privatePayload)
        );
        insert as system email;

        String version;
        System.runAs(regionalOwner) {
            Assert.areEqual(regionalOwner.Id, clockFields(record.Id).OwnerId);
            Assert.isFalse(new PrivateQueueProbe().canReadRecords(event.Id, email.Id), 'The owner cannot see either privately owned row.');
            VpcsReferralPortalStatus view = VpcsReferralHoldController.getState(record.Id);
            Assert.areEqual('Queued', view.status);
            Assert.areEqual(emailEligibleAt, view.nextAt);
            String rendered = JSON.serialize(view);
            Assert.isFalse(rendered.contains(privatePayload) || rendered.contains(String.valueOf(email.Id)) ||
                rendered.contains(String.valueOf(event.Id)));
            Assert.areEqual(new Set<String>{'status', 'nextAt', 'leadId', 'held', 'holdReason', 'version'},
                ((Map<String, Object>)JSON.deserializeUntyped(rendered)).keySet());
            version = view.version;
        }
        update as system new Vpcs_Notification_Email__c(Id = email.Id, Status__c = 'Processing');
        System.runAs(regionalOwner) {
            expectDenial(record.Id, true, 'Synthetic review', version, 'being sent');
            Assert.isFalse(clockFields(record.Id).Referral_Held__c);
        }
        update as system new Vpcs_Notification_Email__c(Id = email.Id, Status__c = 'Pending');
        System.runAs(regionalOwner) {
            VpcsReferralHoldController.setHold(record.Id, true, 'Synthetic review', version);
            Assert.isTrue(VpcsReferralHoldController.getState(record.Id).held);
        }
    }

    @IsTest
    static void internalPanelMeasuresEmailDelayAcrossClosing() {
        bindClockAndRoutes();
        VpcsRegionalDispatchControl.testBindings = new Map<String, Boolean>{'BETH'=>true, 'STEPHANIE'=>true};
        VpcsReferralHours.testCalendar = new OvernightCalendar();
        Datetime closesAt = INITIAL_AT.addHours(8);
        VpcsReferralHours.testNow = closesAt.addSeconds(-1);
        Lead record = referral('CO');
        update as system new Lead(Id = record.Id, Referral_Initial_Handoff_At__c = null,
            Referral_Clock_Due_At__c = null, Last_Speed_To_Lead_Reminder__c = null, Speed_To_Lead_Reminder_Count__c = 0);
        User beth = userWithAlias('twhbeth');
        System.runAs(beth) {
            assertDisplay(record.Id, 'Queued', null);
        }
        Datetime storedEligibility = closesAt.addMinutes(-4);
        Vpcs_Notification_Event__c event = VpcsNotificationEvent.event(record.Id, record.Agent__c, 'INITIAL_AGENT',
            'AGENT', record.Status, null, closesAt.addMinutes(-5));
        insert as system event;
        insert as system new List<Vpcs_Notification_Email__c>{
            new Vpcs_Notification_Email__c(Delivery_Key__c=event.Event_Key__c + ':initial', Notification_Event__c=event.Id,
                Action_Name__c='Lead.New_Lead_Alert_to_Agent_V2', Status__c='Pending', Next_Eligible_At__c=storedEligibility),
            new Vpcs_Notification_Email__c(Delivery_Key__c=event.Event_Key__c + ':historical', Notification_Event__c=event.Id,
                Action_Name__c='Lead.New_Lead_Alert_to_Agent_V2', Status__c='Canceled', Next_Eligible_At__c=closesAt.addMinutes(-8))
        };
        System.runAs(beth) {
            assertDisplay(record.Id, 'Queued', storedEligibility);
            VpcsReferralHours.testNow = closesAt.addMinutes(-2);
            assertDisplay(record.Id, 'Queued', storedEligibility);
            VpcsReferralHours.testNow = closesAt;
            assertDisplay(record.Id, 'Queued', storedEligibility);
            VpcsReferralHours.testNow = storedEligibility.addMinutes(10);
            assertDisplay(record.Id, 'Queued', storedEligibility);
            VpcsReferralHours.testNow = storedEligibility.addMinutes(10).addSeconds(1);
            assertDisplay(record.Id, 'Delivery issue', null);
            VpcsRegionalDispatchControl.testBindings.put('BETH', false);
            assertDisplay(record.Id, 'Queued', storedEligibility);
        }
    }

    private static void assertDisplay(Id leadId, String status, Datetime nextAt) {
        VpcsReferralPortalStatus state = VpcsReferralHoldController.getState(leadId);
        Assert.isNotNull(state);
        Assert.areEqual(status, state.status);
        Assert.areEqual(nextAt, state.nextAt);
    }

    @IsTest
    static void lenderOnlyAndUnassignedLeadsCanBeHeldWithoutStartingAgentClock() {
        bindClockAndRoutes();
        Id customerType = Lead.SObjectType.getDescribe().getRecordTypeInfosByDeveloperName().get('Customer').getRecordTypeId();
        Id personType = [
            SELECT Id FROM RecordType WHERE SObjectType = 'Account' AND IsPersonType = true WITH SYSTEM_MODE LIMIT 1
        ].Id;
        Account lender = new Account(RecordTypeId = personType, FirstName = 'Synthetic', LastName = 'Portal Lender');
        insert as system lender;
        Lead lenderOnly = new Lead(
            RecordTypeId = customerType, LastName = 'Synthetic Lender Only', Company = 'Synthetic',
            Status = 'New:_Not_Contacted', Destination_State__c = 'FL', Lender__c = lender.Id, WebToLead__c = false
        );
        Lead unassigned = new Lead(
            RecordTypeId = customerType, LastName = 'Synthetic Unassigned', Company = 'Synthetic',
            Status = 'Prospect', Destination_State__c = 'FL', WebToLead__c = false
        );
        insert as system new List<Lead>{ lenderOnly, unassigned };
        System.runAs(userWithAlias('twhsteph')) {
            for (Lead record : new List<Lead>{ lenderOnly, unassigned }) {
                VpcsReferralPortalStatus current = VpcsReferralHoldController.getState(record.Id);
                Assert.isNotNull(current);
                VpcsReferralHoldController.setHold(record.Id, true, 'Synthetic review', current.version);
                VpcsReferralPortalStatus paused = VpcsReferralHoldController.getState(record.Id);
                Assert.areEqual('Paused', paused.status);
                Assert.isNull(paused.nextAt);
                VpcsReferralHoldController.setHold(record.Id, false, null, paused.version);
                Assert.isFalse(VpcsReferralHoldController.getState(record.Id).held);
                Lead persisted = clockFields(record.Id);
                Assert.isNull(persisted.Referral_Initial_Handoff_At__c);
                Assert.isNull(persisted.Referral_Clock_Due_At__c);
                Assert.areEqual(0, VpcsReferralClock.reminderCount(persisted));
            }
        }
    }

    private static User actor(String alias) {
        return new User(
            Alias = alias, LastName = 'Synthetic Referral Operator', Email = alias + '@example.test',
            Username = UserInfo.getOrganizationId() + '.' + System.now().getTime() + '.' + alias + '@example.test',
            ProfileId = UserInfo.getProfileId(), TimeZoneSidKey = 'America/New_York',
            LocaleSidKey = 'en_US', EmailEncodingKey = 'UTF-8', LanguageLocaleKey = 'en_US'
        );
    }

    private static User userWithAlias(String alias) {
        return [
            SELECT Id FROM User WHERE Alias = :alias AND LastName = 'Synthetic Referral Operator'
            WITH SYSTEM_MODE LIMIT 1
        ];
    }

    private static void bindClockAndRoutes() {
        VpcsReferralPolicy.testEnabled = true;
        VpcsReferralHours.useTestCalendar = true;
        VpcsReferralHours.testCalendar = new OpenCalendar();
        VpcsReferralHours.testNow = INITIAL_AT.addMinutes(15);
        VpcsCustomerRouting.testBindings = new Map<String, VpcsCustomerRouting.Binding>{
            'BETH' => new VpcsCustomerRouting.Binding(userWithAlias('twhbeth').Id, '+17192495359', null, null),
            'STEPHANIE' => new VpcsCustomerRouting.Binding(userWithAlias('twhsteph').Id, '+17192494757', null, null)
        };
    }

    private static Lead referral(String state) {
        Id personType = [
            SELECT Id FROM RecordType WHERE SObjectType = 'Account' AND DeveloperName='PersonAccountAgent' AND IsPersonType = true WITH SYSTEM_MODE LIMIT 1
        ].Id;
        Account partner = new Account(RecordTypeId = personType, FirstName = 'Synthetic', LastName = 'Portal Agent', Active_on_Website__pc=true);
        insert as system partner;
        Id customerType = Lead.SObjectType.getDescribe().getRecordTypeInfosByDeveloperName().get('Customer').getRecordTypeId();
        Lead record = new Lead(
            RecordTypeId = customerType, LastName = 'Synthetic Hold Control', Company = 'Synthetic',
            Status = 'New:_Not_Contacted', Agent__c = partner.Id, Destination_State__c = state, WebToLead__c = false,
            Referral_Initial_Handoff_At__c = INITIAL_AT, Referral_Clock_Due_At__c = INITIAL_AT.addHours(1),
            Last_Speed_To_Lead_Reminder__c = INITIAL_AT, Speed_To_Lead_Reminder_Count__c = 2
        );
        VpcsReferralPolicy.testEnabled = false;
        insert as system record;
        VpcsReferralPolicy.testEnabled = true;
        return record;
    }

    private static Lead clockFields(Id leadId) {
        return [
            SELECT Status, OwnerId, IsConverted, Referral_Held__c, Referral_Held_At__c, Referral_Hold_Reason__c,
                   Referral_Hold_Reason_For_Owner__c,
                   Referral_Clock_Due_At__c, Referral_Clock_Remaining_Ms__c,
                   Referral_Initial_Handoff_At__c, Last_Speed_To_Lead_Reminder__c,
                   Speed_To_Lead_Reminder_Count__c, Referral_Clock_Issue__c
            FROM Lead WHERE Id = :leadId WITH SYSTEM_MODE
        ];
    }

    private static Vpcs_Notification_Email__c queuedNotice(Id leadId, String purpose, String status, String leadStatus) {
        Vpcs_Notification_Event__c event = VpcsNotificationEvent.event(
            leadId, null, purpose, 'ADMIN', leadStatus, null, INITIAL_AT
        );
        insert as system event;
        Vpcs_Notification_Email__c notice = new Vpcs_Notification_Email__c(
            Notification_Event__c = event.Id, Status__c = status,
            Delivery_Key__c = event.Event_Key__c + ':email', Action_Name__c = 'EMAIL_SIMPLE'
        );
        insert as system notice;
        return notice;
    }

    private static void expectDenial(Id leadId, Boolean held, String reason, String version, String expectedText) {
        try {
            VpcsReferralHoldController.setHold(leadId, held, reason, version);
            Assert.fail('Expected the hold action to refuse the request.');
        } catch (AuraHandledException error) {
            Assert.isTrue(error.getMessage().contains(expectedText), error.getMessage());
        }
    }

    private class OpenCalendar implements VpcsReferralHours.Calendar {
        public Boolean isWithin(Datetime at) { return true; }
        public Datetime nextOpening(Datetime at) { return at; }
        public Datetime addWorking(Datetime startAt, Long durationMs) {
            return Datetime.newInstance(startAt.getTime() + durationMs);
        }
        public Long workingBetween(Datetime startAt, Datetime endAt) {
            return endAt.getTime() - startAt.getTime();
        }
    }

    private class OvernightCalendar implements VpcsReferralHours.Calendar {
        public Boolean isWithin(Datetime at) {
            return (at >= INITIAL_AT && at < INITIAL_AT.addHours(8)) ||
                (at >= INITIAL_AT.addDays(1) && at < INITIAL_AT.addDays(1).addHours(8));
        }
        public Datetime nextOpening(Datetime at) {
            return isWithin(at) ? at : (at < INITIAL_AT ? INITIAL_AT : INITIAL_AT.addDays(1));
        }
        public Datetime addWorking(Datetime startAt, Long durationMs) {
            return Datetime.newInstance(nextOpening(startAt).getTime() + durationMs);
        }
        public Long workingBetween(Datetime startAt, Datetime endAt) {
            Datetime close = INITIAL_AT.addHours(8);
            Datetime opening = INITIAL_AT.addDays(1);
            if (startAt < close && endAt >= opening) {
                return close.getTime() - startAt.getTime() + endAt.getTime() - opening.getTime();
            }
            return endAt.getTime() - startAt.getTime();
        }
    }

    private with sharing class PrivateQueueProbe {
        Boolean canReadRecords(Id eventId, Id emailId) {
            return ![SELECT Id FROM Vpcs_Notification_Event__c WHERE Id = :eventId WITH SYSTEM_MODE].isEmpty()
                || ![SELECT Id FROM Vpcs_Notification_Email__c WHERE Id = :emailId WITH SYSTEM_MODE].isEmpty();
        }
    }
}
