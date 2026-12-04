@IsTest
private class WebdevWorkingHoursSmsPermitTest {
    private static final Id WEBDEV = '00Djg000000EK8YEAW';

    @IsTest
    static void publishedPolicyNeverSendsUnknownRowsOrSendsWhenClosed() {
        WebdevOutboundCapture.testMode = WebdevOutboundCapture.Mode.Capture;
        VpcsReferralPolicy.testEnabled = true;
        VpcsReferralHours.useTestCalendar = true;
        VpcsReferralHours.testCalendar = new ClosedCalendar();
        VpcsRegionalDispatchControl.testBindings = new Map<String, Boolean>{'BETH' => true, 'STEPHANIE' => true};
        Test.setMock(HttpCalloutMock.class, new UnexpectedProvider());
        IMessagingService service = new MessagingService(new OpenPhoneClient('OpenPhone'));
        SendSMSRequest request = new SendSMSRequest();
        request.toPhoneNumber = '+12025550100';
        request.fromPhoneNumber = '+17192495359';
        request.message = 'Synthetic published permit regression';
        Id jobId = '707000000000001';

        WebdevControlledSms.DeliveryWindow published = WebdevControlledSmsPolicy.window();
        Set<Id> queueIds = new Set<Id>();
        if (published != null) {
            Assert.isTrue(String.isNotBlank(published.run) && published.run != 'baseline-capture');
            Assert.isNotNull(published.issuedAt);
            Assert.isNotNull(published.expiresAt);
            Long lengthMs = published.expiresAt.getTime() - published.issuedAt.getTime();
            Assert.isTrue(lengthMs > 0L && lengthMs <= 1800000L);
            Assert.isNotNull(published.slots);
            Assert.isTrue(published.slots.size() >= 1 && published.slots.size() <= 4);
            Set<Id> leadIds = new Set<Id>();
            Set<String> scenarios = new Set<String>{'AgentSelectedCO', 'LenderSelectedCO', 'AgentSelectedFL', 'LenderSelectedFL'};
            Set<String> submissions = new Set<String>();
            for (WebdevControlledSms.Slot slot : published.slots) {
                Assert.isTrue(slot.queueId != null && queueIds.add(slot.queueId));
                Assert.isTrue(slot.leadId != null && slot.partnerId != null && leadIds.add(slot.leadId));
                Assert.isTrue(scenarios.remove(slot.scenario));
                Assert.isTrue(String.isNotBlank(slot.submissionId) && submissions.add(slot.submissionId));
                Assert.isTrue(String.isNotBlank(slot.lastName));
                List<String> parts = slot.eventKey.split(':');
                Assert.areEqual(3, parts.size());
                Assert.areEqual(slot.leadId, (Id)parts[0]);
                Assert.areEqual(slot.scenario.startsWith('Agent') ? 'INITIAL_AGENT' : 'INITIAL_LENDER', parts[1]);
                Assert.areEqual(slot.partnerId, (Id)parts[2]);
            }
            Assert.isFalse(WebdevControlledSms.active(published));
            Assert.isFalse(WebdevControlledSms.sendOrCapture(jobId, published.slots[0].queueId, service, request).success);
        }

        Set<Id> outside = new Set<Id>{'a00000000000001', 'a00000000000002', 'a00000000000003',
            'a00000000000004', 'a00000000000005'};
        outside.removeAll(queueIds);
        Id unapprovedId = new List<Id>(outside)[0];
        SendMessageResult unapproved = WebdevControlledSms.sendOrCapture(jobId, unapprovedId, service, request);
        Assert.areEqual('Captured', unapproved.status);
        Assert.areEqual(0, Limits.getCallouts());
    }

    @IsTest
    static void permitRequiresExactOrgEvenWhenTheModeIsCapture() {
        Assert.isTrue(WebdevControlledSms.isWebDev(WEBDEV, WebdevOutboundCapture.Mode.Capture));
        Assert.isFalse(WebdevControlledSms.isWebDev('00D000000000001', WebdevOutboundCapture.Mode.Capture));
        Assert.isFalse(WebdevControlledSms.isWebDev(WEBDEV, WebdevOutboundCapture.Mode.Production));
        Assert.isFalse(WebdevControlledSms.isWebDev(WEBDEV, WebdevOutboundCapture.Mode.Blocked));
    }

    @IsTest
    static void permitExpiresAndCannotBypassWorkingHours() {
        WebdevOutboundCapture.testMode = WebdevOutboundCapture.Mode.Capture;
        WebdevControlledSms.testWorkingNow = true;
        Datetime now = System.now();
        List<WebdevControlledSms.Slot> slots = new List<WebdevControlledSms.Slot>{
            new WebdevControlledSms.Slot('a00000000000001', '00Q000000000001', '001000000000001',
                'AgentSelectedCO', 'Synthetic', 'permit-test', 'synthetic')
        };
        WebdevControlledSms.DeliveryWindow window = new WebdevControlledSms.DeliveryWindow(
            Label.VPCS_Webdev_Capture_Run_Id, now.addMinutes(-1), now.addMinutes(10), slots);
        Assert.areEqual(WEBDEV == (Id)UserInfo.getOrganizationId(), WebdevControlledSms.active(window));
        WebdevControlledSms.testWorkingNow = false;
        Assert.isFalse(WebdevControlledSms.active(window));
        WebdevControlledSms.testWorkingNow = true;
        window.expiresAt = now.addMinutes(-2);
        Assert.isFalse(WebdevControlledSms.active(window));
        window.expiresAt = now.addMinutes(31);
        Assert.isFalse(WebdevControlledSms.active(window));
    }

    private class UnexpectedProvider implements HttpCalloutMock {
        public HttpResponse respond(HttpRequest request) {
            Assert.fail('The published permit must not make this provider call.');
            return null;
        }
    }

    private class ClosedCalendar implements VpcsReferralHours.Calendar {
        public Boolean isWithin(Datetime at) { return false; }
        public Datetime nextOpening(Datetime at) { return null; }
        public Datetime addWorking(Datetime at, Long durationMs) { return null; }
        public Long workingBetween(Datetime startAt, Datetime endAt) { return 0L; }
    }
}
