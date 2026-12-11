@IsTest
private class VpcsNotificationEmailGateTest {
    private static final Id DELIVERY = 'a01000000000001';
    private static final String SOURCE = '00Q000000000001';
    private static final String RELATED = 'a02000000000001';
    private static final String ACTION = 'EMAIL_SIMPLE';
    private static final Datetime OPENS = Datetime.newInstanceGmt(2026, 11, 28, 17, 0, 0);
    private static final Datetime CLOSES = OPENS.addHours(8);

    @IsTest
    static void requiresArmedContextAndConsumesEachCapabilityOnlyOnce() {
        workingAt(OPENS);
        VpcsNotificationEmailGate.Request unarmed = request('no-armed-capability');
        String first = arm();
        String second = arm();
        Assert.areNotEqual(first, second);
        VpcsNotificationEmailGate.Request valid = request(first);
        List<VpcsNotificationEmailGate.Result> results = VpcsNotificationEmailGate.consume(
            new List<VpcsNotificationEmailGate.Request>{null, unarmed, valid, valid, request(second)});
        Assert.areEqual(5, results.size());
        assertDenied(results[0]);
        assertDenied(results[1]);
        assertAllowed(results[2]);
        assertDenied(results[3]);
        assertAllowed(results[4]);
    }

    @IsTest
    static void deniesAnyChangedDeliveryActionOrSourceContext() {
        workingAt(OPENS);
        VpcsNotificationEmailGate.Request changedDelivery = request(arm());
        changedDelivery.deliveryId = 'a01000000000002';
        VpcsNotificationEmailGate.Request changedAction = request(arm());
        changedAction.actionName = 'Lead.New_Lead_Alert_to_Agent_V2';
        VpcsNotificationEmailGate.Request changedSource = request(arm());
        changedSource.recordId = '00Q000000000002';
        VpcsNotificationEmailGate.Request changedRelated = request(arm());
        changedRelated.relatedRecordId = 'a02000000000002';
        VpcsNotificationEmailGate.Request nullRelated = request(arm());
        nullRelated.relatedRecordId = null;
        List<VpcsNotificationEmailGate.Result> results = VpcsNotificationEmailGate.consume(
            new List<VpcsNotificationEmailGate.Request>{changedDelivery, changedAction, changedSource, changedRelated, nullRelated});
        for (VpcsNotificationEmailGate.Result result : results) assertDenied(result);
        assertDenied(consume(request(changedSource.dispatchCapability)));

        VpcsNotificationEmailGate.Request noRelated = request(VpcsNotificationEmailGate.arm(DELIVERY, ACTION, SOURCE, null));
        noRelated.relatedRecordId = null;
        assertAllowed(consume(noRelated));
    }

    @IsTest
    static void aCapabilitySurvivesClosingButIsConsumedEvenWhenDispatchPauses() {
        workingAt(CLOSES.addSeconds(-1));
        String closing = arm();
        VpcsReferralHours.testNow = CLOSES;
        assertAllowed(consume(request(closing)));
        workingAt(OPENS);
        assertDenied(consume(request(closing)));

        String paused = arm();
        VpcsRegionalDispatchControl.testBindings.put('BETH', false);
        assertDeferred(consume(request(paused)));
        workingAt(OPENS);
        assertDenied(consume(request(paused)));

        VpcsReferralHours.testCalendar = null;
        assertAllowed(consume(request(arm())));
        workingAt(OPENS);
        VpcsReferralPolicy.testEnabled = false;
        assertDeferred(consume(request(arm())));
    }

    @IsTest
    static void disarmingClearsUnusedCapabilities() {
        workingAt(OPENS);
        String unused = arm();
        VpcsNotificationEmailGate.disarm(new List<String>{unused});
        assertDenied(consume(request(unused)));
        assertAllowed(consume(request(arm())));
    }

    @IsTest
    static void nativeFlowDeniesDirectLaunchAndReportsAnAuthorizedDeferral() {
        workingAt(CLOSES.addSeconds(-1));
        String valid = arm();
        VpcsRegionalDispatchControl.testBindings.put('BETH', false);
        Invocable.Action flow = Invocable.Action.createCustomAction('flow', 'Vpcs_Referral_Email_Dispatch');
        List<Map<String, Object>> invocations = new List<Map<String, Object>>();
        for (String capability : new List<String>{'unarmed', valid}) {
            invocations.add(new Map<String, Object>{
                'dispatchCapability'=>capability, 'deliveryId'=>String.valueOf(DELIVERY),
                'actionName'=>ACTION, 'recordId'=>SOURCE, 'relatedRecordId'=>RELATED
            });
        }
        flow.setInvocations(invocations);
        List<Invocable.Action.Result> results = flow.invoke();
        Assert.areEqual(2, results.size());
        for (Invocable.Action.Result result : results) {
            Assert.isTrue(result.isSuccess());
            Assert.isFalse((Boolean)result.getOutputParameters().get('handedOff') == true);
        }
        Assert.isFalse((Boolean)results[0].getOutputParameters().get('deferred') == true);
        Assert.isTrue((Boolean)results[1].getOutputParameters().get('deferred') == true);
        Assert.areEqual(0, Limits.getEmailInvocations());
    }

    private static String arm() {
        return VpcsNotificationEmailGate.arm(DELIVERY, ACTION, SOURCE, RELATED);
    }

    private static VpcsNotificationEmailGate.Request request(String capability) {
        VpcsNotificationEmailGate.Request request = new VpcsNotificationEmailGate.Request();
        request.dispatchCapability = capability;
        request.deliveryId = String.valueOf(DELIVERY);
        request.actionName = ACTION;
        request.recordId = SOURCE;
        request.relatedRecordId = RELATED;
        return request;
    }

    private static VpcsNotificationEmailGate.Result consume(VpcsNotificationEmailGate.Request request) {
        return VpcsNotificationEmailGate.consume(new List<VpcsNotificationEmailGate.Request>{request})[0];
    }

    private static void assertAllowed(VpcsNotificationEmailGate.Result result) {
        Assert.isTrue(result.allowed);
        Assert.isFalse(result.deferred);
    }

    private static void assertDenied(VpcsNotificationEmailGate.Result result) {
        Assert.isFalse(result.allowed);
        Assert.isFalse(result.deferred);
    }

    private static void assertDeferred(VpcsNotificationEmailGate.Result result) {
        Assert.isFalse(result.allowed);
        Assert.isTrue(result.deferred);
    }

    private static void workingAt(Datetime now) {
        VpcsReferralPolicy.testEnabled = true;
        VpcsRegionalDispatchControl.testBindings = new Map<String, Boolean>{'BETH'=>true, 'STEPHANIE'=>true};
        VpcsReferralHours.useTestCalendar = true;
        VpcsReferralHours.testCalendar = new TestCalendar();
        VpcsReferralHours.testNow = now;
    }

    private class TestCalendar implements VpcsReferralHours.Calendar {
        public Boolean isWithin(Datetime at) { return at >= OPENS && at < CLOSES; }
        public Datetime nextOpening(Datetime at) { return null; }
        public Datetime addWorking(Datetime startAt, Long durationMs) { return null; }
        public Long workingBetween(Datetime startAt, Datetime endAt) { return null; }
    }
}
