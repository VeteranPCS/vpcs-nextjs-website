/** Links existing regional SMS keys to the shared event without changing their identity. */
public without sharing class VpcsReferralSms {
    public static void linkMessages(List<SMS_Message_Queue__c> messages) {
        if (!VpcsReferralPolicy.enabled() || messages.isEmpty()) return;
        Set<Id> leadIds = new Set<Id>(), opportunityIds = new Set<Id>();
        for (SMS_Message_Queue__c row : messages) {
            if (row.Event_Key__c == null) continue;
            if (row.Related_Lead__c != null) leadIds.add(row.Related_Lead__c);
            if (row.Related_Opportunity__c != null) opportunityIds.add(row.Related_Opportunity__c);
        }
        Map<Id, Lead> leads = new Map<Id, Lead>([
            SELECT Id, OwnerId, Destination_State__c, Agent__c, Lender__c, Status, Routing_Status_Sequence__c
            FROM Lead WHERE Id IN :leadIds WITH SYSTEM_MODE
        ]);
        Map<Id, Opportunity> opportunities = new Map<Id, Opportunity>([
            SELECT Id, OwnerId, Destination_State__c, Agent__c, Lender__c, StageName, Routing_Status_Sequence__c
            FROM Opportunity WHERE Id IN :opportunityIds WITH SYSTEM_MODE
        ]);
        List<Vpcs_Notification_Event__c> events = new List<Vpcs_Notification_Event__c>();
        Datetime now = VpcsReferralHours.now();
        VpcsReferralHours.Calendar calendar = VpcsReferralHours.current();
        for (SMS_Message_Queue__c row : messages) {
            if (row.Event_Key__c == null) continue;
            Lead lead = leads.get(row.Related_Lead__c);
            Opportunity opportunity = opportunities.get(row.Related_Opportunity__c);
            if (lead == null && opportunity == null) throw new VpcsNotificationEvent.WriteException('Missing notification source.');
            Datetime originalDue = row.Original_Due_At__c == null ? now : row.Original_Due_At__c;
            List<String> terms = row.Event_Key__c.split(':');
            List<String> token = new List<String>();
            for (Integer i = 1; i < terms.size() - 1; i++) token.add(terms[i]);
            String role = terms[1] == 'INITIAL_LENDER' ? 'LENDER' : 'AGENT';
            Vpcs_Notification_Event__c item = VpcsNotificationEvent.event(
                lead == null ? opportunity.Id : lead.Id, row.Related_Partner__c,
                String.join(token, ':'), role, lead == null ? opportunity.StageName : lead.Status,
                row.Expected_Next_Contact__c, originalDue,
                lead == null ? VpcsRegionalStatusSequence.value(opportunity.Routing_Status_Sequence__c)
                             : VpcsRegionalStatusSequence.value(lead.Routing_Status_Sequence__c),
                lead == null ? VpcsNotificationEvent.assignmentVersion(opportunity) : VpcsNotificationEvent.assignmentVersion(lead)
            );
            events.add(item);
            row.Original_Due_At__c = originalDue;
            row.Eligible_At__c = item.Eligible_At__c;
            if (calendar == null) row.Error_Message__c = VpcsReferralHours.failureReason();
        }
        Map<String, Id> registered = VpcsNotificationEvent.register(events);
        for (SMS_Message_Queue__c row : messages) {
            if (row.Event_Key__c != null) row.Notification_Event__c = registered.get(row.Event_Key__c);
        }
    }

    public static void defer(SMS_Message_Queue__c row, VpcsReferralHours.Calendar calendar, Datetime now) {
        row.Status__c = 'New';
        row.Claim_Job_Id__c = null;
        row.Eligible_At__c = calendar == null ? null : calendar.nextOpening(now);
        row.Retry_Count__c = 0;
        row.Last_Attempt_At__c = null;
        row.Error_Message__c = calendar == null ? VpcsReferralHours.failureReason() : 'Deferred until referral working hours or hold release.';
    }
}
