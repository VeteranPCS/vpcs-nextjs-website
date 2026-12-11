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
            SELECT Id, OwnerId, Referral_Delivery_Policy__c, Destination_State__c, Agent__c, Lender__c, Status, Routing_Status_Sequence__c
            FROM Lead WHERE Id IN :leadIds WITH SYSTEM_MODE
        ]);
        Map<Id, Opportunity> opportunities = new Map<Id, Opportunity>([
            SELECT Id, OwnerId, Referral_Delivery_Policy__c, Destination_State__c, Agent__c, Lender__c, StageName, Routing_Status_Sequence__c
            FROM Opportunity WHERE Id IN :opportunityIds WITH SYSTEM_MODE
        ]);
        List<Vpcs_Notification_Event__c> events = new List<Vpcs_Notification_Event__c>();
        Map<String,Vpcs_Notification_Event__c> byKey = new Map<String,Vpcs_Notification_Event__c>();
        Datetime now = VpcsReferralHours.now();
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
            item.Referral_Delivery_Policy__c = VpcsReferralDeliveryPolicy.forNewEvent(lead, opportunity);
            events.add(item);
            byKey.put(item.Event_Key__c, item);
            row.Original_Due_At__c = originalDue;
        }
        Map<String, Id> registered = VpcsNotificationEvent.register(events);
        for (SMS_Message_Queue__c row : messages) {
            if (row.Event_Key__c == null) continue;
            row.Notification_Event__c = registered.get(row.Event_Key__c);
            Lead lead = leads.get(row.Related_Lead__c);
            Opportunity deal = opportunities.get(row.Related_Opportunity__c);
            VpcsReferralHours.Calendar calendar = VpcsReferralDeliveryPolicy.eventCalendar(byKey.get(row.Event_Key__c),
                lead == null ? deal.Destination_State__c : lead.Destination_State__c);
            row.Eligible_At__c = calendar?.nextOpening(row.Original_Due_At__c);
            if (calendar == null) row.Error_Message__c = VpcsReferralHours.failureReason();
        }
    }

    public static Set<String> rejectedInitials(Set<String> initialKeys) {
        Set<String> rejected = new Set<String>();
        for (SMS_Message_Queue__c initial : [SELECT Event_Key__c FROM SMS_Message_Queue__c
            WHERE Event_Key__c IN :initialKeys AND ((Status__c = 'Error' AND Provider_Status__c IN ('rejected','failed','undelivered')) OR
                (Status__c = 'Sent' AND Provider_Status__c IN ('failed','undelivered'))) WITH SYSTEM_MODE]) {
            rejected.add(initial.Event_Key__c);
        }
        return rejected;
    }

    /** Caller has a committed rejection. The same operation can run after a missed callback.
     * Never treat an uncertain outcome as an email-only handoff or retry its text. */
    public static void resumeEmailOnly(Set<Id> ids) {
        List<SMS_Message_Queue__c> rejected = [
            SELECT Id, Related_Lead__c, Notification_Event__c FROM SMS_Message_Queue__c
            WHERE Id IN :ids AND Status__c = 'Error' AND Referral_Email_Fallback_Pending__c = true WITH SYSTEM_MODE
        ];
        if (rejected.isEmpty()) return;
        Set<Id> leadIds = new Set<Id>();
        Set<Id> eventIds = new Set<Id>();
        for (SMS_Message_Queue__c sms : rejected) {
            leadIds.add(sms.Related_Lead__c);
            eventIds.add(sms.Notification_Event__c);
        }
        Map<Id, Lead> leads = VpcsNotificationEvent.lockLeads(leadIds);
        Map<Id, Vpcs_Notification_Event__c> events = new Map<Id, Vpcs_Notification_Event__c>([
            SELECT Id, Event_Key__c, Kind__c, Referral_Delivery_Policy__c, Partner_Record_Id__c, Expected_Status__c, Status_Sequence__c,
                Assignment_Version__c, Expected_Next_Contact__c, Reconciliation_Required__c,
                (SELECT Released_At__c, Captured_At__c, Status__c FROM VPCS_Notification_Emails__r
                 WHERE Status__c IN ('Accepted', 'Captured') ORDER BY CreatedDate LIMIT 1)
            FROM Vpcs_Notification_Event__c WHERE Id IN :eventIds WITH SYSTEM_MODE
        ]);
        Boolean simulate = VpcsReferralPolicy.captureClockEnabled();
        List<SMS_Message_Queue__c> settled = new List<SMS_Message_Queue__c>();
        Map<Id, Lead> changes = new Map<Id, Lead>();
        for (SMS_Message_Queue__c sms : [
            SELECT Id, Related_Lead__c, Event_Key__c, Notification_Event__c, Last_Attempt_At__c FROM SMS_Message_Queue__c
            WHERE Id IN :ids AND Status__c = 'Error' AND Referral_Email_Fallback_Pending__c = true WITH SYSTEM_MODE FOR UPDATE
        ]) {
            Lead lead = leads.get(sms.Related_Lead__c);
            Vpcs_Notification_Event__c event = events.get(sms.Notification_Event__c);
            if (event == null || event.Kind__c != 'INITIAL_AGENT' || event.Event_Key__c != sms.Event_Key__c ||
                event.Reconciliation_Required__c == true || sms.Last_Attempt_At__c == null) continue;
            if (VpcsNotificationEvent.isCurrentClockEvent(event, lead) &&
                lead.Referral_Initial_Handoff_At__c == null && lead.Referral_Clock_Adopted_At__c == null) {
                if (lead.Referral_Held__c == true || event.VPCS_Notification_Emails__r.isEmpty()) continue;
                Vpcs_Notification_Email__c email = event.VPCS_Notification_Emails__r[0];
                Datetime emailed = email.Status__c == 'Accepted' ? email.Released_At__c :
                    (simulate ? email.Captured_At__c : null);
                if (emailed == null) continue;
                Datetime anchor = sms.Last_Attempt_At__c > emailed ? sms.Last_Attempt_At__c : emailed;
                VpcsReferralHours.Calendar calendar = VpcsReferralDeliveryPolicy.eventCalendar(event, lead.Destination_State__c);
                if (!VpcsReferralClock.recordInitialHandoff(lead, calendar, anchor)) continue;
                // The initial handoff was the email. Calculate the first deadline from the later
                // failed attempt without recording that attempt as successful SMS delivery.
                changes.put(lead.Id, new Lead(Id=lead.Id, Referral_Initial_Handoff_At__c=emailed,
                    Last_Speed_To_Lead_Reminder__c=emailed, Referral_Clock_Due_At__c=lead.Referral_Clock_Due_At__c,
                    Referral_Clock_Issue__c='Initial SMS rejected. Continuing acceptance reminders by email.'));
            }
            settled.add(new SMS_Message_Queue__c(Id=sms.Id, Referral_Email_Fallback_Pending__c=false));
        }
        if (!changes.isEmpty()) {
            List<Lead> updates = changes.values();
            update as system updates;
        }
        if (!settled.isEmpty()) update as system settled;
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
