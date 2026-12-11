/** Read-only Quo lookup. Provider readbacks annotate handoffs without sending or re-queuing SMS. */
@RestResource(urlMapping='/vpcs/quo/receipt')
global without sharing class VpcsQuoReceipt {
    private static final Set<String> TERMINAL = new Set<String>{'delivered', 'failed', 'undelivered'};
    @TestVisible private static Boolean testEnabled;

    public static Boolean enabled() {
        if (Test.isRunningTest() && testEnabled != null) return testEnabled;
        Vpcs_Referral_Policy__mdt policy = Vpcs_Referral_Policy__mdt.getInstance('Default');
        return policy?.Track_Quo_Receipts__c == true && ![SELECT IsSandbox FROM Organization WITH SYSTEM_MODE LIMIT 1].IsSandbox;
    }

    @HttpPost
    global static void notifyReceipt() {
        RestResponse res = RestContext.response;
        if (!FeatureManagement.checkPermission('VPCS_Reconcile_Quo_Receipt')) {
            res.statusCode = 403;
            return;
        }
        if (!enabled()) { res.statusCode = 503; return; }
        Blob body = RestContext.request.requestBody;
        if (body == null || body.size() > 256) { res.statusCode = 400; return; }
        String messageId;
        try {
            Map<String, Object> fields = (Map<String, Object>)JSON.deserializeUntyped(body.toString());
            if (fields != null && fields.size() == 1) messageId = (String)fields.get('messageId');
        } catch (Exception malformed) {
            res.statusCode = 400;
            return;
        }
        if (!validId(messageId)) { res.statusCode = 400; return; }
        reconcile(new Set<String>{messageId});
        res.statusCode = 204;
    }

    private static Boolean validId(String value) {
        return value != null && Pattern.matches('AC[A-Za-z0-9_-]{1,96}', value);
    }

    // Store no addresses, message text, headers, provider response bodies or delivery payloads.
    private static String lookup(String messageId) {
        HttpRequest req = new HttpRequest();
        req.setMethod('GET');
        req.setEndpoint('callout:OpenPhone/v1/messages/' + messageId);
        req.setTimeout(4000);
        try {
            HttpResponse response = new Http().send(req);
            if (response.getStatusCode() != 200) return 'HTTP ' + response.getStatusCode();
            if (response.getBodyAsBlob().size() > 131072) return 'Invalid response';
            Map<String, Object> envelope = (Map<String, Object>)JSON.deserializeUntyped(response.getBody());
            Map<String, Object> data = (Map<String, Object>)envelope.get('data');
            if (data == null || !messageId.equals(data.get('id')) || !'outgoing'.equals(data.get('direction'))) return 'Invalid response';
            String status = (String)data.get('status');
            return TERMINAL.contains(status) ? status : 'Awaiting final receipt';
        } catch (Exception unavailable) {
            return 'Readback unavailable';
        }
    }

    @TestVisible
    private static void reconcile(Set<String> requested) {
        if (requested.isEmpty() || requested.size() > 8 || !enabled()) return;
        Map<String, Integer> counts = new Map<String, Integer>();
        Map<String, SMS_Message_Queue__c> candidates = new Map<String, SMS_Message_Queue__c>();
        for (SMS_Message_Queue__c row : [SELECT Id, Message_Id__c, Provider_Status__c, Status__c, Event_Key__c, Related_Lead__c, Related_Opportunity__c
            FROM SMS_Message_Queue__c WHERE Message_Id__c IN :requested WITH SYSTEM_MODE]) {
            String key = row.Message_Id__c;
            if (!requested.contains(key)) continue;
            counts.put(key, counts.containsKey(key) ? counts.get(key) + 1 : 1);
            if (row.Event_Key__c != null && (row.Status__c == 'Sent' || row.Status__c == 'Held') &&
                !TERMINAL.contains(row.Provider_Status__c)) candidates.put(key, row);
        }
        Map<Id, String> results = new Map<Id, String>();
        Map<Id, String> ids = new Map<Id, String>();
        Set<Id> leadIds = new Set<Id>(), dealIds = new Set<Id>();
        for (String key : candidates.keySet()) {
            SMS_Message_Queue__c candidate = candidates.get(key);
            results.put(candidate.Id, !validId(key) ? 'Invalid provider ID' : (counts.get(key) == 1 ? lookup(key) : 'Ambiguous provider ID'));
            ids.put(candidate.Id, key);
            if (candidate.Related_Lead__c != null) leadIds.add(candidate.Related_Lead__c);
            if (candidate.Related_Opportunity__c != null) dealIds.add(candidate.Related_Opportunity__c);
        }
        if (results.isEmpty()) return;
        // Callouts release Salesforce locks. Acquire source locks only after the last readback,
        // in the same source-then-queue order as offer mutations and SMS reservation.
        if (!leadIds.isEmpty()) {
            List<Lead> locked = [SELECT Id FROM Lead WHERE Id IN :leadIds WITH SYSTEM_MODE FOR UPDATE];
        }
        if (!dealIds.isEmpty()) {
            List<Opportunity> locked = [SELECT Id FROM Opportunity WHERE Id IN :dealIds WITH SYSTEM_MODE FOR UPDATE];
        }
        Set<String> obsoleteReminderKeys = new Set<String>();
        List<SMS_Message_Queue__c> updates = new List<SMS_Message_Queue__c>();
        List<VpcsRegionalRoutingExceptions.Issue> issues = new List<VpcsRegionalRoutingExceptions.Issue>();
        Set<Id> eventIds = new Set<Id>(), rowIds = results.keySet();
        for (SMS_Message_Queue__c row : [SELECT Id, Message_Id__c, Status__c, Provider_Status__c, Event_Key__c,
            Notification_Event__c, Notification_Event__r.Kind__c, Related_Lead__c, Related_Lead__r.Destination_State__c,
            Related_Opportunity__c, Related_Opportunity__r.Destination_State__c
            FROM SMS_Message_Queue__c WHERE Id IN :rowIds WITH SYSTEM_MODE FOR UPDATE]) {
            if (!ids.get(row.Id).equals(row.Message_Id__c) || TERMINAL.contains(row.Provider_Status__c) ||
                row.Event_Key__c == null || (row.Status__c != 'Sent' && row.Status__c != 'Held')) continue;
            String result = results.get(row.Id);
            SMS_Message_Queue__c updateRow = new SMS_Message_Queue__c(Id=row.Id, Quo_Receipt_Checked_At__c=System.now(),
                Quo_Receipt_Result__c=result);
            if (TERMINAL.contains(result)) updateRow.Provider_Status__c = result;
            if (result == 'failed' || result == 'undelivered') {
                if (row.Notification_Event__c != null) eventIds.add(row.Notification_Event__c);
                if (row.Notification_Event__r?.Kind__c == 'INITIAL_AGENT') {
                    for (Integer n = 1; n <= VpcsReferralClock.MAX_REMINDERS; n++) {
                        obsoleteReminderKeys.add(row.Event_Key__c.replace(':INITIAL_AGENT:', ':PORTAL_REMINDER:' + n + ':'));
                    }
                }
                Id source = row.Related_Lead__c != null ? row.Related_Lead__c : row.Related_Opportunity__c;
                if (source != null) {
                    VpcsCustomerRouting.Route route = row.Related_Lead__c == null ?
                        VpcsCustomerRouting.forOpportunity(row.Related_Opportunity__r) : VpcsCustomerRouting.forLead(row.Related_Lead__r);
                    issues.add(new VpcsRegionalRoutingExceptions.Issue(source, route, VpcsRegionalRoutingExceptions.Reason.SMS_DELIVERY_FAILURE));
                }
            }
            updates.add(updateRow);
        }
        if (!obsoleteReminderKeys.isEmpty()) {
            for (SMS_Message_Queue__c reminder : [SELECT Id FROM SMS_Message_Queue__c
                WHERE Event_Key__c IN :obsoleteReminderKeys AND Status__c='New' AND Claim_Job_Id__c=null
                AND Notification_Event__r.Kind__c='PORTAL_REMINDER' WITH SYSTEM_MODE FOR UPDATE]) {
                updates.add(new SMS_Message_Queue__c(Id=reminder.Id, Status__c='Canceled',
                    Error_Message__c='Initial SMS delivery failed. This assignment continues by email.'));
            }
        }
        if (!updates.isEmpty()) update as system updates;
        if (!eventIds.isEmpty()) {
            List<Vpcs_Notification_Event__c> events = new List<Vpcs_Notification_Event__c>();
            for (Id eventId : eventIds) events.add(new Vpcs_Notification_Event__c(Id=eventId, Delivery_Issue__c=true));
            update as system events;
        }
        VpcsRegionalRoutingExceptions.report(issues);
    }

    public class Poll implements Queueable, Database.AllowsCallouts {
        public void execute(QueueableContext context) {
            if (!enabled()) return;
            Datetime cutoff = System.now().addMinutes(-30);
            Set<String> ids = new Set<String>();
            for (SMS_Message_Queue__c row : [SELECT Message_Id__c FROM SMS_Message_Queue__c
                WHERE Event_Key__c != null AND Message_Id__c != null AND Status__c IN ('Sent','Held')
                AND (Provider_Status__c = null OR Provider_Status__c NOT IN :TERMINAL)
                AND (Quo_Receipt_Checked_At__c = null OR Quo_Receipt_Checked_At__c < :cutoff)
                WITH SYSTEM_MODE ORDER BY Quo_Receipt_Checked_At__c NULLS FIRST, CreatedDate, Id LIMIT 8]) {
                ids.add(row.Message_Id__c);
            }
            reconcile(ids);
        }
    }
}
