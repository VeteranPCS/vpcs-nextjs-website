/** A source keeps the policy it first acquired. Existing issued work defaults to the installed policy. */
public without sharing class VpcsReferralDeliveryPolicy {
    public static final String DESTINATION = 'Destination';
    public static final String PACIFIC = 'Pacific';
    @TestVisible private static Boolean testPacificAdmission;

    public static Boolean admittingPacific() {
        if (Test.isRunningTest() && testPacificAdmission != null) return testPacificAdmission;
        return Vpcs_Referral_Policy__mdt.getInstance('Rollback_Admission')?.Use_Pacific_For_New_Work__c == true;
    }

    public static Boolean pacific(Lead lead, Opportunity deal) {
        return (lead == null ? deal?.Referral_Delivery_Policy__c : lead.Referral_Delivery_Policy__c) == PACIFIC;
    }

    public static VpcsReferralHours.Calendar calendar(Lead lead, Opportunity deal) {
        return pacific(lead, deal) ? VpcsReferralHours.current() :
            VpcsReferralHours.forDestination(lead == null ? deal?.Destination_State__c : lead.Destination_State__c);
    }

    public static String forNewEvent(Lead lead, Opportunity deal) {
        String sourcePolicy = lead == null ? deal?.Referral_Delivery_Policy__c : lead.Referral_Delivery_Policy__c;
        if (sourcePolicy != null) return sourcePolicy;
        // Historical assigned sources have already been released under the destination policy.
        if (lead?.Agent__c != null || lead?.Lender__c != null || deal?.Agent__c != null || deal?.Lender__c != null) return DESTINATION;
        return admittingPacific() ? PACIFIC : DESTINATION;
    }

    public static Boolean pacificEvent(Vpcs_Notification_Event__c event) {
        // Events written before the compatible transition keep their original destination policy.
        return event?.Referral_Delivery_Policy__c == PACIFIC;
    }

    public static VpcsReferralHours.Calendar eventCalendar(Vpcs_Notification_Event__c event, String destination) {
        return pacificEvent(event) ? VpcsReferralHours.current() : VpcsReferralHours.forDestination(destination);
    }

    public static Boolean emailOpen(Boolean pacific, Datetime at) {
        return !pacific || VpcsReferralHours.current()?.isWithin(at) == true;
    }

    // A source can have an outstanding or terminal event even after an agent has been cleared.
    private static Set<String> previouslyIssued(Set<String> ids) {
        Set<String> found = new Set<String>();
        if (!ids.isEmpty()) {
            for (AggregateResult row : [SELECT Source_Record_Id__c source FROM Vpcs_Notification_Event__c
                WHERE Source_Record_Id__c IN :ids AND Partner_Record_Id__c != null
                AND Recipient_Role__c IN ('AGENT','LENDER') WITH SYSTEM_MODE GROUP BY Source_Record_Id__c]) {
                found.add((String)row.get('source'));
            }
        }
        Set<Id> leads = new Set<Id>(), deals = new Set<Id>();
        for (String value : ids) {
            Id source = (Id)value;
            if (source.getSObjectType() == Lead.SObjectType) leads.add(source);
            else deals.add(source);
        }
        // Pre-event regional handoffs can survive after the original partner has been cleared.
        if (!leads.isEmpty()) {
            for (AggregateResult row : [SELECT Related_Lead__c source FROM SMS_Message_Queue__c
                WHERE Related_Lead__c IN :leads AND Related_Partner__c != null AND Event_Key__c != null
                WITH SYSTEM_MODE GROUP BY Related_Lead__c]) found.add(String.valueOf(row.get('source')));
        }
        if (!deals.isEmpty()) {
            for (AggregateResult row : [SELECT Related_Opportunity__c source FROM SMS_Message_Queue__c
                WHERE Related_Opportunity__c IN :deals AND Related_Partner__c != null AND Event_Key__c != null
                WITH SYSTEM_MODE GROUP BY Related_Opportunity__c]) found.add(String.valueOf(row.get('source')));
        }
        return found;
    }

    public static void classifyLeads(List<Lead> records, Map<Id,Lead> previous) {
        Boolean usePacific = admittingPacific();
        List<Lead> newlyAssigned = new List<Lead>();
        Set<String> ids = new Set<String>();
        for (Lead row : records) {
            Lead old = previous?.get(row.Id);
            row.Referral_Delivery_Policy__c = old?.Referral_Delivery_Policy__c;
            if (!VpcsCustomerRouting.isCustomer(row) || row.Referral_Delivery_Policy__c != null) continue;
            if (old != null && (old.Agent__c != null || old.Lender__c != null || old.Referral_Assignment_Sequence__c != null ||
                old.Referral_Initial_Handoff_At__c != null || old.Referral_Clock_Adopted_At__c != null)) {
                row.Referral_Delivery_Policy__c = DESTINATION;
            } else if (row.Agent__c != null || row.Lender__c != null) {
                newlyAssigned.add(row);
                if (usePacific && row.Id != null) ids.add(String.valueOf(row.Id));
            }
        }
        Set<String> issued = previouslyIssued(ids);
        for (Lead row : newlyAssigned) row.Referral_Delivery_Policy__c =
            usePacific && !issued.contains(String.valueOf(row.Id)) ? PACIFIC : DESTINATION;
    }

    public static void classifyOpportunities(List<Opportunity> records, Map<Id,Opportunity> previous, Map<Id,String> converted) {
        Boolean usePacific = admittingPacific();
        List<Opportunity> newlyAssigned = new List<Opportunity>();
        Set<String> ids = new Set<String>();
        for (Opportunity row : records) {
            Opportunity old = previous?.get(row.Id);
            row.Referral_Delivery_Policy__c = old?.Referral_Delivery_Policy__c ?? converted.get(row.Id);
            if (!VpcsCustomerRouting.isCustomer(row) || row.Referral_Delivery_Policy__c != null) continue;
            if (old?.Agent__c != null || old?.Lender__c != null) row.Referral_Delivery_Policy__c = DESTINATION;
            else if (row.Agent__c != null || row.Lender__c != null) {
                newlyAssigned.add(row);
                if (usePacific && row.Id != null) ids.add(String.valueOf(row.Id));
            }
        }
        Set<String> issued = previouslyIssued(ids);
        for (Opportunity row : newlyAssigned) row.Referral_Delivery_Policy__c =
            usePacific && !issued.contains(String.valueOf(row.Id)) ? PACIFIC : DESTINATION;
    }
}
