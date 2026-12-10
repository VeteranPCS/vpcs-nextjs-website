/** Reads queue state for Leads already authorized by the owner panel or Agent Portal. */
public without sharing class VpcsReferralNotificationEvidence {
    /** Call only after authorizing and locking the Lead. Queue claims are privately owned. */
    public static Boolean hasInFlightNotification(Id leadId) {
        String sourceId = String.valueOf(leadId);
        if (leadId.getSObjectType() == Opportunity.SObjectType) {
            return ![SELECT Id FROM SMS_Message_Queue__c WHERE Related_Opportunity__c=:leadId AND Status__c='Processing'
                AND Notification_Event__c!=null WITH SYSTEM_MODE LIMIT 1].isEmpty() ||
                ![SELECT Id FROM Vpcs_Notification_Email__c WHERE Notification_Event__r.Source_Record_Id__c=:sourceId
                AND Status__c='Processing' AND Notification_Event__r.Recipient_Role__c IN ('AGENT','LENDER')
                WITH SYSTEM_MODE LIMIT 1].isEmpty();
        }
        return ![
            SELECT Id FROM Vpcs_Notification_Email__c WHERE Status__c = 'Processing'
            AND Notification_Event__r.Source_Record_Id__c = :sourceId WITH SYSTEM_MODE LIMIT 1
        ].isEmpty() || ![
            SELECT Id FROM SMS_Message_Queue__c WHERE Status__c = 'Processing'
            AND Related_Lead__c = :leadId AND Notification_Event__c != null
            WITH SYSTEM_MODE LIMIT 1
        ].isEmpty();
    }

    public class PendingChannels {
        public Datetime emailAt;
        public Datetime smsAt;
    }

    public static Map<Id, PendingChannels> queuedInitialEligibility(Map<Id, Lead> pending) {
        Map<Id, PendingChannels> earliestByLead = new Map<Id, PendingChannels>();
        if (pending.isEmpty()) return earliestByLead;
        Set<String> sourceIds = new Set<String>();
        for (Id leadId : pending.keySet()) {
            sourceIds.add(String.valueOf(leadId));
        }
        for (Vpcs_Notification_Event__c item : [
            SELECT Event_Key__c, Source_Record_Id__c, Partner_Record_Id__c, Kind__c, Recipient_Role__c, Expected_Status__c, Expected_Next_Contact__c,
                   Status_Sequence__c, Assignment_Version__c, Eligible_At__c,
                   (SELECT Next_Eligible_At__c FROM VPCS_Notification_Emails__r WHERE Status__c IN ('Pending', 'Processing')
                    ORDER BY Next_Eligible_At__c ASC NULLS FIRST LIMIT 1),
                   (SELECT Eligible_At__c FROM VPCS_Notification_Texts__r WHERE Status__c IN ('New', 'Processing')
                    ORDER BY Eligible_At__c ASC NULLS FIRST LIMIT 1)
            FROM Vpcs_Notification_Event__c
            WHERE Source_Record_Id__c IN :sourceIds AND Kind__c = 'INITIAL_AGENT' AND Recipient_Role__c = 'AGENT'
                AND First_Released_At__c = null AND First_Captured_At__c = null AND Reconciliation_Required__c = false
            WITH SYSTEM_MODE
        ]) {
            Id sourceId = VpcsNotificationEvent.recordId(item.Source_Record_Id__c);
            if (!VpcsNotificationEvent.isCurrentClockEvent(item, pending.get(sourceId))) continue;
            PendingChannels stored = earliestByLead.get(sourceId);
            if (stored == null) stored = new PendingChannels();
            if (!item.VPCS_Notification_Emails__r.isEmpty()) {
                stored.emailAt = earlier(stored.emailAt, item.VPCS_Notification_Emails__r[0].Next_Eligible_At__c);
            }
            if (!item.VPCS_Notification_Texts__r.isEmpty()) {
                stored.smsAt = earlier(stored.smsAt, item.VPCS_Notification_Texts__r[0].Eligible_At__c);
            }
            if (stored.emailAt != null || stored.smsAt != null) earliestByLead.put(sourceId, stored);
        }
        return earliestByLead;
    }

    private static Datetime earlier(Datetime left, Datetime right) {
        return left == null || (right != null && right < left) ? right : left;
    }

}
