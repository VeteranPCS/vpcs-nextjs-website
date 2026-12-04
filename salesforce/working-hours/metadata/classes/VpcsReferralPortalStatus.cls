/** Read-only status for the first notification and reminder clock on the Lead. */
public inherited sharing class VpcsReferralPortalStatus {
    private static final Long PICKUP_LIMIT_MS = 600000L;

    @AuraEnabled public String status;
    @AuraEnabled public Datetime nextAt;
    @AuraEnabled public Id leadId;
    @AuraEnabled public Boolean held;
    @AuraEnabled public String holdReason;
    @AuraEnabled public String version;

    public static Boolean isPending(Lead record) {
        return record != null && record.Status == 'New:_Not_Contacted'
            && record.Agent__c != null && VpcsCustomerRouting.isOpenCustomer(record)
            && !VpcsCustomerRouting.isSpam(record);
    }

    public static Map<Id, Datetime> queuedInitialEligibility(List<Lead> records) {
        Map<Id, Lead> pending = new Map<Id, Lead>();
        for (Lead record : records) {
            if (isPending(record) && record.Referral_Held__c != true && String.isBlank(record.Referral_Clock_Issue__c) &&
                record.Referral_Initial_Handoff_At__c == null && record.Referral_Clock_Adopted_At__c == null) {
                pending.put(record.Id, record);
            }
        }
        return VpcsReferralNotificationEvidence.queuedInitialEligibility(pending);
    }

    public static VpcsReferralPortalStatus forLead(
        Lead record, VpcsReferralHours.Calendar calendar, Datetime at, Datetime initialEligibleAt, Boolean dispatchEnabled
    ) {
        VpcsReferralPortalStatus result = new VpcsReferralPortalStatus();
        if (record.Referral_Held__c == true) {
            result.status = 'Paused';
        } else if (String.isNotBlank(record.Referral_Clock_Issue__c) || calendar == null) {
            result.status = 'Delivery issue';
        } else if (record.Referral_Initial_Handoff_At__c == null && record.Referral_Clock_Adopted_At__c == null) {
            result.status = 'Queued';
            Datetime eligible = initialEligibleAt == null ? null : calendar.nextOpening(initialEligibleAt);
            if (eligible != null) {
                Boolean open = calendar.isWithin(at);
                if (open && dispatchEnabled && eligible < at && calendar.workingBetween(eligible, at) > PICKUP_LIMIT_MS) {
                    result.status = 'Delivery issue';
                } else {
                    result.nextAt = !open && eligible < at ? calendar.nextOpening(at) : eligible;
                }
            }
        } else {
            result.status = calendar.isWithin(at) ? 'Active' : 'Paused';
            Datetime due = record.Referral_Clock_Due_At__c;
            if (due != null) {
                result.nextAt = due < at && !calendar.isWithin(at) ? calendar.nextOpening(at) : calendar.nextOpening(due);
            }
        }
        return result;
    }
}
