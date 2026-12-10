@IsTest
private class VpcsQuoReceiptTest {
    private static final String KEY = 'AC123abc';
    private class Readback implements HttpCalloutMock {
        String id, status;
        Readback(String id, String status) { this.id = id; this.status = status; }
        public HttpResponse respond(HttpRequest req) {
            Assert.areEqual('GET', req.getMethod());
            Assert.areEqual('callout:OpenPhone/v1/messages/' + KEY, req.getEndpoint());
            HttpResponse reply = new HttpResponse();
            reply.setStatusCode(200);
            reply.setBody(JSON.serialize(new Map<String, Object>{'data'=>new Map<String,Object>{
                'id'=>id, 'direction'=>'outgoing', 'status'=>status
            }}));
            return reply;
        }
    }

    @TestSetup
    static void fixture() {
        VpcsReferralPolicy.testEnabled = false;
        VpcsCustomerRouting.testBindings = new Map<String,VpcsCustomerRouting.Binding>{
            'BETH'=>new VpcsCustomerRouting.Binding(UserInfo.getUserId(), '+17192495359', 'tech@veteranpcs.com', null)
        };
        Id typeId = Lead.SObjectType.getDescribe().getRecordTypeInfosByDeveloperName().get('Customer').getRecordTypeId();
        Lead lead = new Lead(RecordTypeId=typeId, LastName='Synthetic receipt', Company='Synthetic', Status='Prospect',
            Destination_State__c='CO');
        insert as system lead;
        SMS_Message_Queue__c message = new SMS_Message_Queue__c(Status__c='Sent', Event_Key__c=lead.Id+':RECEIPT:TEST',
            Related_Lead__c=lead.Id, Message__c='Synthetic', To_Phone_Number__c='+17195550100',
            From_Phone_Number__c='+17192495359', Message_Id__c=KEY, Provider_Status__c='queued');
        insert as system message;
    }

    @IsTest
    static void delayedCallbackAndReplayPreserveDeliveryReceipt() {
        VpcsQuoReceipt.testEnabled = true;
        Test.setMock(HttpCalloutMock.class, new Readback(KEY, 'delivered'));
        Test.startTest();
        VpcsQuoReceipt.reconcile(new Set<String>{'ACunknown'});
        Assert.areEqual(0, Limits.getCallouts());
        VpcsQuoReceipt.reconcile(new Set<String>{KEY});
        VpcsQuoReceipt.reconcile(new Set<String>{KEY});
        Assert.areEqual(1, Limits.getCallouts());
        SMS_Message_Queue__c row = [SELECT Status__c, Provider_Status__c, Quo_Receipt_Checked_At__c
            FROM SMS_Message_Queue__c WHERE Message_Id__c=:KEY WITH SYSTEM_MODE];
        Assert.areEqual('Sent', row.Status__c);
        Assert.areEqual('delivered', row.Provider_Status__c);
        Assert.isNotNull(row.Quo_Receipt_Checked_At__c);
        Test.stopTest();
    }

    @IsTest
    static void missedCallbackPollVerifiesExactReturnedId() {
        VpcsQuoReceipt.testEnabled = true;
        Test.setMock(HttpCalloutMock.class, new Readback('ACdifferent','delivered'));
        Test.startTest();
        new VpcsQuoReceipt.Poll().execute(null);
        Test.stopTest();
        SMS_Message_Queue__c row = [SELECT Quo_Receipt_Result__c, Provider_Status__c FROM SMS_Message_Queue__c WHERE Message_Id__c=:KEY WITH SYSTEM_MODE];
        Assert.areEqual('Invalid response', row.Quo_Receipt_Result__c);
        Assert.areEqual('queued', row.Provider_Status__c);
    }

    @IsTest
    static void confirmedFailureSurfacesOnceWithoutChangingTheOriginalHandoff() {
        VpcsQuoReceipt.testEnabled = true;
        VpcsReferralPolicy.testEnabled = false;
        VpcsCustomerRouting.testBindings = new Map<String, VpcsCustomerRouting.Binding>{
            'BETH'=>new VpcsCustomerRouting.Binding(UserInfo.getUserId(), '+17192495359', 'tech@veteranpcs.com', null)
        };
        Test.setMock(HttpCalloutMock.class, new Readback(KEY, 'undelivered'));
        Test.startTest();
        VpcsQuoReceipt.reconcile(new Set<String>{KEY});
        VpcsQuoReceipt.reconcile(new Set<String>{KEY});
        Assert.areEqual(1, Limits.getCallouts());
        SMS_Message_Queue__c row = [SELECT Status__c, Provider_Status__c FROM SMS_Message_Queue__c WHERE Message_Id__c=:KEY WITH SYSTEM_MODE];
        Assert.areEqual('undelivered', row.Provider_Status__c);
        Assert.areEqual('Sent', row.Status__c);
        Assert.areEqual(1, [SELECT COUNT() FROM Task WHERE Subject='Regional routing exception: SMS review' WITH SYSTEM_MODE]);
        Test.stopTest();
    }

    @IsTest
    static void inboundRouteRequiresDedicatedPermission() {
        RestContext.request = new RestRequest(); RestContext.response = new RestResponse();
        RestContext.request.requestBody = Blob.valueOf('{"messageId":"AC123abc"}');
        VpcsQuoReceipt.notifyReceipt();
        Assert.areEqual(403, RestContext.response.statusCode);
        Assert.areEqual(0, Limits.getCallouts());
    }
    @IsTest
    static void authorizedRestCallbackRetriedAfterRollbackSettlesOnlyOnce() {
        User receiver = new User(Alias='qorecv', LastName='Synthetic receipt integration', Email='receipt@example.test',
            Username='receipt.'+String.valueOf(Crypto.getRandomLong())+'@example.test', ProfileId=UserInfo.getProfileId(),
            TimeZoneSidKey='America/Los_Angeles', LocaleSidKey='en_US', EmailEncodingKey='UTF-8', LanguageLocaleKey='en_US');
        insert receiver;
        Id permission = [SELECT Id FROM PermissionSet WHERE Name='VPCS_Quo_Receipt_Integration' LIMIT 1].Id;
        insert new PermissionSetAssignment(AssigneeId=receiver.Id, PermissionSetId=permission);
        System.runAs(receiver) {
            RestContext.request = new RestRequest();
            RestContext.request.httpMethod = 'POST';
            RestContext.request.requestUri = '/services/apexrest/vpcs/quo/receipt';
            RestContext.request.requestBody = Blob.valueOf(JSON.serialize(new Map<String,String>{'messageId'=>KEY}));
            RestContext.response = new RestResponse();
            Test.setMock(HttpCalloutMock.class, new Readback(KEY, 'delivered'));
            Test.startTest();
            VpcsQuoReceipt.testEnabled = false;
            VpcsQuoReceipt.notifyReceipt();
            Assert.areEqual(503, RestContext.response.statusCode);
            Assert.areEqual(0, Limits.getCallouts());
            VpcsQuoReceipt.testEnabled = true;
            VpcsQuoReceipt.notifyReceipt();
            Assert.areEqual(204, RestContext.response.statusCode);
            VpcsQuoReceipt.notifyReceipt();
            Assert.areEqual(204, RestContext.response.statusCode);
            Assert.areEqual(1, Limits.getCallouts());
            SMS_Message_Queue__c row = [SELECT Status__c, Provider_Status__c FROM SMS_Message_Queue__c
                WHERE Message_Id__c=:KEY WITH SYSTEM_MODE];
            Assert.areEqual('Sent', row.Status__c);
            Assert.areEqual('delivered', row.Provider_Status__c);
            Test.stopTest();
        }
    }

    @IsTest
    static void delayedInitialFailureCancelsOnlyUnclaimedRemindersForThatEpoch() {
        VpcsQuoReceipt.testEnabled = true;
        VpcsReferralPolicy.testEnabled = false;
        VpcsCustomerRouting.testBindings = new Map<String,VpcsCustomerRouting.Binding>{
            'BETH'=>new VpcsCustomerRouting.Binding(UserInfo.getUserId(), '+17192495359', 'tech@veteranpcs.com', null)
        };
        SMS_Message_Queue__c initial = [SELECT Id, Related_Lead__c FROM SMS_Message_Queue__c WHERE Message_Id__c=:KEY WITH SYSTEM_MODE];
        Id leadId = initial.Related_Lead__c;
        Id partner = '001000000000001AAA';
        List<Vpcs_Notification_Event__c> events = new List<Vpcs_Notification_Event__c>();
        for (String purpose : new List<String>{'INITIAL_AGENT:A2','PORTAL_REMINDER:1:A2','PORTAL_REMINDER:1:A3'}) {
            events.add(VpcsNotificationEvent.event(leadId, partner, purpose, 'AGENT', 'New:_Not_Contacted', null, null));
        }
        insert as system events;
        update as system new SMS_Message_Queue__c(Id=initial.Id, Event_Key__c=events[0].Event_Key__c, Notification_Event__c=events[0].Id);
        List<SMS_Message_Queue__c> repeats = new List<SMS_Message_Queue__c>();
        for(Integer n=1; n<events.size(); n++) {
            repeats.add(new SMS_Message_Queue__c(Status__c='New', Related_Lead__c=leadId, Event_Key__c=events[n].Event_Key__c,
                Notification_Event__c=events[n].Id, Message__c='Synthetic reminder', To_Phone_Number__c='+17195550100', From_Phone_Number__c='+17192495359'));
        }
        insert as system repeats;
        Test.setMock(HttpCalloutMock.class, new Readback(KEY,'failed'));
        Test.startTest();
        VpcsQuoReceipt.reconcile(new Set<String>{KEY});
        VpcsQuoReceipt.reconcile(new Set<String>{KEY});
        Test.stopTest();
        Set<Id> repeatIds = new Map<Id,SMS_Message_Queue__c>(repeats).keySet();
        Map<Id,SMS_Message_Queue__c> states = new Map<Id,SMS_Message_Queue__c>([SELECT Status__c FROM SMS_Message_Queue__c
            WHERE Id IN :repeatIds WITH SYSTEM_MODE]);
        Assert.areEqual('Canceled', states.get(repeats[0].Id).Status__c);
        Assert.areEqual('New', states.get(repeats[1].Id).Status__c);
    }

    @IsTest
    static void schedulerRecoversAnEarlyCallbackAfterTheSendingTransactionCommits() {
        VpcsQuoReceipt.testEnabled = true;
        Test.setMock(HttpCalloutMock.class, new Readback(KEY,'delivered'));
        SMS_Message_Queue__c row = [SELECT Id FROM SMS_Message_Queue__c WHERE Message_Id__c=:KEY WITH SYSTEM_MODE LIMIT 1];
        update as system new SMS_Message_Queue__c(Id=row.Id, Message_Id__c=null);
        VpcsQuoReceipt.reconcile(new Set<String>{KEY});
        Assert.areEqual(0, Limits.getCallouts(), 'A callback before the outbound ID commits must not read arbitrary messages.');
        update as system new SMS_Message_Queue__c(Id=row.Id, Message_Id__c=KEY);
        Test.startTest();
        new VpcsQuoReceipt.Poll().execute(null);
        Assert.areEqual('delivered', [SELECT Provider_Status__c FROM SMS_Message_Queue__c WHERE Message_Id__c=:KEY WITH SYSTEM_MODE LIMIT 1].Provider_Status__c);
        VpcsQuoReceipt.testEnabled = false;
        new VpcsQuoReceiptRecovery().execute(null);
        Assert.areEqual(0, Limits.getQueueableJobs());
        VpcsQuoReceipt.testEnabled = true;
        new VpcsQuoReceiptRecovery().execute(null);
        Assert.areEqual(1, Limits.getQueueableJobs());
        Test.stopTest();
    }

}
