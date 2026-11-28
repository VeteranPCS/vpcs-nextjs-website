@IsTest
private class WebdevWorkingHoursEmailPermitTest {
    private static final Id WEBDEV = '00Djg000000EK8YEAW';
    private static final String ACTION = 'Lead.New_Lead_Alert_to_Agent_V2';

    @IsTest
    static void publishedPolicyNeverSendsUnknownRowsOrSendsWhenClosed() {
        WebdevOutboundCapture.testMode = WebdevOutboundCapture.Mode.Capture;
        VpcsReferralPolicy.testEnabled = true;
        VpcsRegionalDispatchControl.testBindings = new Map<String, Boolean>{'BETH' => true, 'STEPHANIE' => true};
        VpcsReferralHours.useTestCalendar = true;
        VpcsReferralHours.testCalendar = new ClosedCalendar();
        Id jobId = '707000000000001';

        WebdevWorkingHoursEmailPermit.Window published = WebdevWorkingHoursEmailPolicy.window();
        Set<Id> deliveryIds = new Set<Id>();
        if (published != null) {
            Assert.isTrue(String.isNotBlank(published.run) && published.run != 'baseline-capture');
            Assert.isNotNull(published.issuedAt);
            Assert.isNotNull(published.expiresAt);
            Long lengthMs = published.expiresAt.getTime() - published.issuedAt.getTime();
            Assert.isTrue(lengthMs > 0L && lengthMs <= 1800000L);
            Assert.isNotNull(published.slots);
            Assert.areEqual(4, published.slots.size());
            Set<Id> events = new Set<Id>();
            Set<Id> leads = new Set<Id>();
            Set<String> scenarios = new Set<String>{'AgentSelectedCO', 'LenderSelectedCO', 'AgentSelectedFL', 'LenderSelectedFL'};
            Set<String> submissions = new Set<String>();
            Set<String> actions = new Set<String>{ACTION, 'Lead.New_Lead_Alert_to_Lender',
                'Lead.VPCS_Admin_Copy_New_Lead_Alert_to_Customer_w_Assigned_Agent',
                'Lead.VPCS_Admin_Copy_New_Lead_Alert_to_Customer_w_Assigned_Lender'};
            for (WebdevWorkingHoursEmailPermit.Slot slot : published.slots) {
                Assert.isTrue(slot.deliveryId != null && deliveryIds.add(slot.deliveryId));
                Assert.isTrue(slot.eventId != null && events.add(slot.eventId));
                Assert.isTrue(slot.leadId != null && slot.partnerId != null && leads.add(slot.leadId));
                Assert.isTrue(scenarios.remove(slot.scenario) && actions.contains(slot.actionName));
                Assert.isTrue(String.isNotBlank(slot.submissionId) && submissions.add(slot.submissionId));
                Assert.isTrue(String.isNotBlank(slot.lastName));
                Assert.areEqual(slot.leadId, (Id)slot.eventKey.split(':')[0]);
            }
            WebdevWorkingHoursEmailPermit.Slot matched = published.slots[0];
            Assert.isFalse(WebdevWorkingHoursEmailPermit.active(published, published.issuedAt));
            Assert.areEqual('Held', WebdevWorkingHoursEmailPermit.sendOrCapture(matched.deliveryId, jobId).status);
            Assert.isFalse(allowed(matched.leadId, matched.actionName));
        }

        Set<Id> outside = new Set<Id>{'a00000000000001', 'a00000000000002', 'a00000000000003',
            'a00000000000004', 'a00000000000005'};
        outside.removeAll(deliveryIds);
        Id unapprovedId = new List<Id>(outside)[0];
        Assert.areEqual('Captured', WebdevWorkingHoursEmailPermit.sendOrCapture(unapprovedId, jobId).status);
        Assert.areEqual(0, Limits.getEmailInvocations());
    }

    @IsTest
    static void nativeFlowCannotArmItselfOrUseAnotherRecordOrAction() {
        WebdevOutboundCapture.testMode = WebdevOutboundCapture.Mode.Capture;
        WebdevWorkingHoursEmailPermit.testWorkingNow = true;
        WebdevWorkingHoursEmailPermit.Window config = window();
        WebdevWorkingHoursEmailPermit.testWindow = config;
        WebdevWorkingHoursEmailPermit.Slot first = config.slots[0];
        Assert.isFalse(allowed(first.leadId, first.actionName));
        WebdevWorkingHoursEmailPermit.armed = first;
        Assert.isFalse(allowed(config.slots[1].leadId, first.actionName));
        Assert.isFalse(allowed(first.leadId, 'Lead.New_Lead_Alert_to_Lender'));
        Assert.areEqual(WEBDEV == (Id)UserInfo.getOrganizationId(), allowed(first.leadId, first.actionName));
        Assert.isFalse(allowed(first.leadId, first.actionName));
        Assert.areEqual(0, Limits.getEmailInvocations());
    }

    @IsTest
    static void unknownRowStaysCapturedAndMissingClaimIsHeld() {
        WebdevOutboundCapture.testMode = WebdevOutboundCapture.Mode.Capture;
        WebdevWorkingHoursEmailPermit.testWorkingNow = true;
        WebdevWorkingHoursEmailPermit.Window config = window();
        WebdevWorkingHoursEmailPermit.testWindow = config;
        Assert.areEqual('Captured', WebdevWorkingHoursEmailPermit.sendOrCapture('a00000000000009', '707000000000001').status);
        Assert.areEqual('Held', WebdevWorkingHoursEmailPermit.sendOrCapture(config.slots[0].deliveryId, '707000000000001').status);
        Assert.areEqual(0, Limits.getEmailInvocations());
    }

    @IsTest
    static void wrongOrganizationExpiredWindowOrClosedHoursCanNeverAuthorize() {
        Assert.isFalse(WebdevWorkingHoursEmailPermit.isWebDev('00D000000000001', WebdevOutboundCapture.Mode.Capture));
        Assert.isFalse(WebdevWorkingHoursEmailPermit.isWebDev(WEBDEV, WebdevOutboundCapture.Mode.Production));
        WebdevOutboundCapture.testMode = WebdevOutboundCapture.Mode.Capture;
        WebdevWorkingHoursEmailPermit.testWorkingNow = false;
        WebdevWorkingHoursEmailPermit.Window config = window();
        Assert.isFalse(WebdevWorkingHoursEmailPermit.active(config, System.now()));
        WebdevWorkingHoursEmailPermit.testWorkingNow = true;
        config.expiresAt = System.now().addSeconds(-1);
        Assert.isFalse(WebdevWorkingHoursEmailPermit.active(config, System.now()));
        config.expiresAt = System.now().addMinutes(31);
        Assert.isFalse(WebdevWorkingHoursEmailPermit.active(config, System.now()));
        config.expiresAt = System.now().addMinutes(5);
        config.slots.remove(0);
        Assert.isFalse(WebdevWorkingHoursEmailPermit.active(config, System.now()));
    }

    @IsTest
    static void exactSyntheticFixtureRequiredIndependentlyOfRecipientPolicy() {
        WebdevWorkingHoursEmailPermit.Window config = window();
        WebdevWorkingHoursEmailPermit.Slot first = config.slots[0];
        bindRegionalOwner();
        Lead synthetic = fixture(config, first);
        Assert.isTrue(WebdevWorkingHoursEmailPermit.matchesFixture(synthetic, config, first));
        synthetic.Email = 'other@example.test';
        Assert.isFalse(WebdevWorkingHoursEmailPermit.matchesFixture(synthetic, config, first));
        synthetic.Email = 'tech@veteranpcs.com';
        synthetic.Description = 'Different run marker';
        Assert.isFalse(WebdevWorkingHoursEmailPermit.matchesFixture(synthetic, config, first));
    }

    @IsTest
    static void persistedClaimMustMatchTheApprovedOutboxEventActionAndLead() {
        bindRegionalOwner();
        VpcsReferralPolicy.testEnabled = false;
        WebdevWorkingHoursEmailPermit.Window config = window();
        WebdevWorkingHoursEmailPermit.Slot first = config.slots[0];
        Id accountType = Account.SObjectType.getDescribe().getRecordTypeInfosByDeveloperName()
            .get('PersonAccountAgent').getRecordTypeId();
        Account agent = new Account(RecordTypeId=accountType, FirstName='Synthetic', LastName='Email Permit Partner');
        insert as system agent;
        first.partnerId = agent.Id;
        Lead synthetic = fixture(config, first);
        insert as system synthetic;
        first.leadId = synthetic.Id;
        Vpcs_Notification_Event__c item = VpcsNotificationEvent.event(synthetic.Id, agent.Id,
            'INITIAL_AGENT', 'AGENT', 'New:_Not_Contacted', null, null);
        insert as system item;
        first.eventId = item.Id;
        first.eventKey = item.Event_Key__c;
        Id job = '707000000000001AAA';
        Vpcs_Notification_Email__c delivery = new Vpcs_Notification_Email__c(Notification_Event__c=item.Id,
            Delivery_Key__c=item.Id+':'+ACTION, Action_Name__c=ACTION, Action_Record_Id__c=String.valueOf(synthetic.Id),
            Status__c='Processing', Claim_Job_Id__c=String.valueOf(job), Last_Attempt_At__c=System.now(), Payload__c='{}');
        insert as system delivery;
        first.deliveryId = delivery.Id;
        Assert.isTrue(WebdevWorkingHoursEmailPermit.matchesClaim(config, first, job));
        Assert.isFalse(WebdevWorkingHoursEmailPermit.matchesClaim(config, first, '707000000000002'));
        first.eventKey = 'Another event';
        Assert.isFalse(WebdevWorkingHoursEmailPermit.matchesClaim(config, first, job));
        first.eventKey = item.Event_Key__c;
        first.actionName = 'Lead.New_Lead_Alert_to_Lender';
        Assert.isFalse(WebdevWorkingHoursEmailPermit.matchesClaim(config, first, job));
        first.actionName = ACTION;
        update as system new Vpcs_Notification_Email__c(Id=delivery.Id, Status__c='Held');
        Assert.isFalse(WebdevWorkingHoursEmailPermit.matchesClaim(config, first, job));
        Assert.areEqual(0, Limits.getEmailInvocations());
    }

    private static void bindRegionalOwner() {
        VpcsCustomerRouting.testBindings = new Map<String,VpcsCustomerRouting.Binding>{
            'BETH'=>new VpcsCustomerRouting.Binding(UserInfo.getUserId(), '+17192495359', 'tech@veteranpcs.com', null)
        };
    }

    private static Lead fixture(WebdevWorkingHoursEmailPermit.Window config, WebdevWorkingHoursEmailPermit.Slot slot) {
        Id type = Lead.SObjectType.getDescribe().getRecordTypeInfosByDeveloperName().get('Customer').getRecordTypeId();
        return new Lead(RecordTypeId=type, Status='New:_Not_Contacted', Company='Synthetic', WebToLead__c=false,
            OwnerId=UserInfo.getUserId(), FirstName='[VPCS WEBDEV TEST]', LastName=slot.lastName,
            Email='tech@veteranpcs.com', Agent__c=slot.partnerId, Destination_State__c='CO',
            VPCS_Submission_ID__c=slot.submissionId, Additional_Comments__c='Synthetic routing delivery verification',
            Description='[VPCS WEBDEV TEST] ' + config.run + ' ' + slot.submissionId);
    }

    private static Boolean allowed(Id lead, String requiredAction) {
        WebdevWorkingHoursEmailPermit.Request request = new WebdevWorkingHoursEmailPermit.Request();
        request.recordId = String.valueOf(lead);
        request.actionName = requiredAction;
        return WebdevWorkingHoursEmailPermit.allowNative(new List<WebdevWorkingHoursEmailPermit.Request>{request})[0].allowed;
    }

    private static WebdevWorkingHoursEmailPermit.Window window() {
        List<WebdevWorkingHoursEmailPermit.Slot> slots = new List<WebdevWorkingHoursEmailPermit.Slot>();
        for (Integer index=1; index<=4; index++) {
            slots.add(new WebdevWorkingHoursEmailPermit.Slot('a0000000000000'+index, 'a0100000000000'+index,
                '00Q00000000000'+index, '001000000000001', ACTION, 'synthetic-event-'+index,
                'AgentSelectedCO', 'Synthetic-'+index, 'sandbox-slot-'+index));
        }
        return new WebdevWorkingHoursEmailPermit.Window(Label.VPCS_Webdev_Capture_Run_Id,
            System.now().addMinutes(-1), System.now().addMinutes(10), slots);
    }

    private class ClosedCalendar implements VpcsReferralHours.Calendar {
        public Boolean isWithin(Datetime at) { return false; }
        public Datetime nextOpening(Datetime at) { return null; }
        public Datetime addWorking(Datetime at, Long durationMs) { return null; }
        public Long workingBetween(Datetime startAt, Datetime endAt) { return 0L; }
    }
}
