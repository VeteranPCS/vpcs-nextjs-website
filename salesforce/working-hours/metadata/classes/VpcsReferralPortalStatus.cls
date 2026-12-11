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
            && record.Agent__c != null && String.isBlank(record.Referral_Offer_Response__c) && VpcsCustomerRouting.isOpenCustomer(record)
            && !VpcsCustomerRouting.isSpam(record);
    }

    public static Map<Id, VpcsReferralNotificationEvidence.PendingChannels> queuedInitialEligibility(List<Lead> records) {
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
        Lead record, VpcsReferralHours.Calendar calendar, Datetime at, VpcsReferralNotificationEvidence.PendingChannels pending, Boolean dispatchEnabled
    ) {
        VpcsReferralPortalStatus result = new VpcsReferralPortalStatus();
        Boolean pacific = VpcsReferralDeliveryPolicy.pacific(record, null);
        if (record.Referral_Held__c == true) {
            result.status = 'Paused';
        } else if (String.isNotBlank(record.Referral_Clock_Issue__c) || calendar == null) {
            result.status = 'Delivery issue';
        } else if (record.Referral_Initial_Handoff_At__c == null && record.Referral_Clock_Adopted_At__c == null) {
            result.status = 'Queued';
            Datetime emailAt = pending?.emailAt;
            Datetime smsAt = pending?.smsAt == null ? null : calendar.nextOpening(pending.smsAt);
            Boolean open = calendar.isWithin(at);
            if (pacific && emailAt != null) emailAt = calendar.nextOpening(emailAt);
            Boolean emailLate = emailAt != null && (pacific
                ? open && emailAt < at && calendar.workingBetween(emailAt, at) > PICKUP_LIMIT_MS
                : at.getTime() - emailAt.getTime() > PICKUP_LIMIT_MS);
            Boolean smsLate = open && smsAt != null && smsAt < at && calendar.workingBetween(smsAt, at) > PICKUP_LIMIT_MS;
            if (dispatchEnabled && (emailLate || smsLate)) {
                result.status = 'Delivery issue';
            } else {
                if (pacific && !open && emailAt != null && emailAt < at) emailAt = calendar.nextOpening(at);
                if (!open && smsAt != null && smsAt < at) smsAt = calendar.nextOpening(at);
                result.nextAt = emailAt == null || (smsAt != null && smsAt < emailAt) ? smsAt : emailAt;
            }
        } else {
            Datetime due = record.Referral_Clock_Due_At__c;
            result.status = calendar.isWithin(at) || (!pacific && due != null && due <= at) ? 'Active' : 'Paused';
            result.nextAt = pacific && due != null ? calendar.nextOpening(due < at ? at : due) : due;
        }
        return result;
    }
}
