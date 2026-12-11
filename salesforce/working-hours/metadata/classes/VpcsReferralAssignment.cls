/** Save-time eligibility and durable identity of each Customer referral offer. */
public without sharing class VpcsReferralAssignment {
    private static final String NEW_STATUS = 'New:_Not_Contacted';
    private static final String INACTIVE = 'This agent is inactive on the website. Select an active agent to assign this referral.';

    public static Integer revision(Lead lead) {
        return lead.Referral_Assignment_Sequence__c == null ? 1 : lead.Referral_Assignment_Sequence__c.intValue();
    }

    public static String token(String purpose, Lead lead) {
        Integer epoch = revision(lead);
        return epoch <= 1 ? purpose : purpose + ':A' + epoch;
    }

    public static String portalLink(Lead lead, String baseLink) {
        return String.isBlank(baseLink) ? null : baseLink + '&referralId=' + lead.Id + '&assignment=' + revision(lead);
    }

    public static Boolean eligibleFollowup(Lead lead) {
        return lead != null && lead.Agent__c != null && (String.valueOf(lead.Agent__c).equals(lead.Referral_Validated_Agent_Id__c) ||
            lead.Agent__r?.Active_on_Website__pc == true);
    }

    public static Boolean eligibleFollowup(Opportunity deal) {
        return deal != null && deal.Agent__c != null && (String.valueOf(deal.Agent__c).equals(deal.Referral_Validated_Agent_Id__c) ||
            deal.Agent__r?.Active_on_Website__pc == true);
    }

    private static Map<Id, Account> activeAgents(Set<Id> candidates) {
        if (candidates.isEmpty()) return new Map<Id, Account>();
        return new Map<Id, Account>([SELECT Id, PersonEmail FROM Account WHERE Id IN :candidates AND isAgent__pc = true AND Active_on_Website__pc = true
            WITH SYSTEM_MODE FOR UPDATE]);
    }

    public static void beforeLeads(List<Lead> records, Map<Id, Lead> previous) {
        if (!VpcsReferralPolicy.enabled()) return;
        VpcsReferralDeliveryPolicy.classifyLeads(records, previous);
        guardPendingHandoffs(records, previous);
        Set<Id> candidates = new Set<Id>();
        List<Lead> assignments = new List<Lead>();
        for (Lead lead : records) {
            if (!VpcsCustomerRouting.isCustomer(lead)) continue;
            Lead old = previous?.get(lead.Id);
            lead.Referral_Assignment_Sequence__c = old?.Referral_Assignment_Sequence__c;
            if (old?.Agent__c == lead.Agent__c && (old == null || VpcsCustomerRouting.isCustomer(old))) {
                if (lead.Referral_Validated_Agent_Id__c != old?.Referral_Validated_Agent_Id__c) {
                    if (lead.Agent__c == null || !String.valueOf(lead.Agent__c).equals(lead.Referral_Validated_Agent_Id__c)) {
                        lead.Referral_Validated_Agent_Id__c.addError('Assignment evidence must match the current agent.');
                    } else {
                        candidates.add(lead.Agent__c);
                        assignments.add(lead);
                    }
                }
                continue;
            }
            lead.Referral_Validated_Agent_Id__c = null;
            if (lead.Agent__c != null) {
                candidates.add(lead.Agent__c);
                assignments.add(lead);
                Integer priorEpoch = old == null || !VpcsCustomerRouting.isCustomer(old) || (old.Agent__c == null && old.Referral_Assignment_Sequence__c == null)
                    ? 0 : revision(old);
                lead.Referral_Assignment_Sequence__c = priorEpoch + 1;
                if (old != null && lead.Status == old.Status && (lead.Status == 'Prospect' ||
                    (lead.Status == 'Urgent' && VpcsReferralClock.reminderCount(old) == VpcsReferralClock.MAX_REMINDERS))) {
                    lead.Status = NEW_STATUS;
                }
            } else if (old != null && old.Agent__c != null) {
                lead.Agent_Email__c = null;
                lead.Referral_Assignment_Sequence__c = revision(old);
            }
            if (old != null) {
                lead.Referral_Offer_Response__c = null;
                lead.Referral_Initial_Handoff_At__c = null;
                lead.Referral_Clock_Adopted_At__c = null;
                lead.Referral_Clock_Due_At__c = null;
                lead.Referral_Clock_Remaining_Ms__c = null;
                lead.Referral_Clock_Issue__c = null;
                lead.Last_Speed_To_Lead_Reminder__c = null;
                lead.Speed_To_Lead_Reminder_Count__c = 0;
            }
        }
        Map<Id, Account> active = activeAgents(candidates);
        for (Lead lead : assignments) {
            Account partner = active.get(lead.Agent__c);
            if (partner == null) {
                lead.Agent__c.addError(INACTIVE);
                continue;
            }
            lead.Referral_Validated_Agent_Id__c = String.valueOf(partner.Id);
            Lead old = previous?.get(lead.Id);
            // Adopting existing evidence must preserve an address that still requires staff review.
            if (old == null || old.Agent__c != partner.Id || !VpcsCustomerRouting.isCustomer(old)) {
                lead.Agent_Email__c = partner.PersonEmail;
            }
        }
    }

    private static void guardPendingHandoffs(List<Lead> records, Map<Id, Lead> previous) {
        if (previous == null) return;
        Map<Id, Lead> offers = new Map<Id, Lead>();
        for (Lead lead : records) {
            Lead old = previous.get(lead.Id);
            if (VpcsCustomerRouting.isCustomer(old) && old.Agent__c != null &&
                (lead.Agent__c != old.Agent__c || (old.Status == NEW_STATUS && lead.Status != old.Status &&
                  !(lead.Status == 'Urgent' && VpcsReferralClock.reminderCount(lead) == VpcsReferralClock.MAX_REMINDERS)) ||
                 lead.Referral_Offer_Response__c != old.Referral_Offer_Response__c)) offers.put(lead.Id, old);
        }
        if (offers.isEmpty()) return;
        Set<Id> busy = sending(offers);
        for (Lead lead : records) {
            if (busy.contains(lead.Id)) lead.addError('A referral text is being sent. Wait for delivery processing to finish, then save again.');
        }
    }

    /** Claims are committed under the same Lead lock used by the portal and normal Lead DML. */
    public static Set<Id> sending(Map<Id, Lead> offers) {
        Set<Id> ids = offers.keySet(), busy = new Set<Id>();
        for (SMS_Message_Queue__c row : [SELECT Related_Lead__c, Related_Partner__c,
            Notification_Event__r.Kind__c, Notification_Event__r.Event_Key__c
            FROM SMS_Message_Queue__c WHERE Related_Lead__c IN :ids AND Status__c='Processing'
            AND Notification_Event__r.Kind__c IN ('INITIAL_AGENT','PORTAL_REMINDER') WITH SYSTEM_MODE]) {
            Lead old = offers.get(row.Related_Lead__c);
            if (old.Agent__c == row.Related_Partner__c && VpcsNotificationEvent.matchesAssignment(row.Notification_Event__r, old)) {
                busy.add(old.Id);
            }
        }
        return busy;
    }

    public static void beforeOpportunities(List<Opportunity> records, Map<Id, Opportunity> previous) {
        if (!VpcsReferralPolicy.enabled()) return;
        Map<Id, String> converted = carriedPolicies.clone();
        Map<Id, Id> inherited = carryOnCustomerTypeChange(records, previous, converted);
        VpcsReferralDeliveryPolicy.classifyOpportunities(records, previous, converted);
        Set<Id> candidates = new Set<Id>();
        List<Opportunity> assignments = new List<Opportunity>();
        for (Opportunity deal : records) {
            if (!VpcsCustomerRouting.isCustomer(deal)) continue;
            Opportunity old = previous?.get(deal.Id);
            if (deal.Agent__c == null) {
                deal.Referral_Validated_Agent_Id__c = null;
                continue;
            }
            Boolean changed = deal.Agent__c != old?.Agent__c || (old != null && !VpcsCustomerRouting.isCustomer(old));
            Boolean proofChanged = deal.Referral_Validated_Agent_Id__c != old?.Referral_Validated_Agent_Id__c;
            if (changed || proofChanged) {
                if (!changed && !String.valueOf(deal.Agent__c).equals(deal.Referral_Validated_Agent_Id__c)) {
                    deal.Referral_Validated_Agent_Id__c.addError('Assignment evidence must match the current agent.');
                } else {
                    assignments.add(deal);
                    candidates.add(deal.Agent__c);
                }
            }
        }
        Set<Id> active = activeAgents(candidates).keySet();
        for (Opportunity deal : assignments) {
            if (active.contains(deal.Agent__c)) {
                deal.Referral_Validated_Agent_Id__c = String.valueOf(deal.Agent__c);
            } else if (carriedAssignments.get(deal.Id) != deal.Agent__c && inherited.get(deal.Id) != deal.Agent__c) {
                deal.Agent__c.addError(INACTIVE);
            }
        }
    }

    // The converting user's default Opportunity type may differ from Customer. Use the
    // immutable platform conversion link if staff subsequently selects the Customer type.
    private static Map<Id, Id> carryOnCustomerTypeChange(List<Opportunity> records, Map<Id, Opportunity> previous, Map<Id,String> converted) {
        Map<Id, Opportunity> changed = new Map<Id, Opportunity>();
        if (previous != null) {
            for (Opportunity deal : records) {
                Opportunity old = previous.get(deal.Id);
                if (VpcsCustomerRouting.isCustomer(deal) && !VpcsCustomerRouting.isCustomer(old) &&
                    old.Referral_Conversion_Adopted__c != true) changed.put(deal.Id, deal);
            }
        }
        Map<Id, Id> inherited = new Map<Id, Id>();
        if (changed.isEmpty()) return inherited;
        Set<Id> dealIds = changed.keySet();
        for (Lead lead : [SELECT ConvertedOpportunityId, Referral_Delivery_Policy__c, RecordTypeId, Agent__c, Agent__r.PersonEmail, Referral_Validated_Agent_Id__c, Referral_Held__c, Referral_Hold_Reason__c
            FROM Lead WHERE IsConverted=true AND ConvertedOpportunityId IN :dealIds WITH SYSTEM_MODE]) {
            if (!VpcsCustomerRouting.isCustomer(lead)) continue;
            Opportunity deal = changed.get(lead.ConvertedOpportunityId);
            converted.put(deal.Id, lead.Referral_Delivery_Policy__c);
            deal.Referral_Conversion_Adopted__c = true;
            if (deal.Agent__c == null && lead.Agent__c != null) {
                deal.Agent__c = lead.Agent__c;
                deal.Related_Agent_Email__c = lead.Agent__r.PersonEmail;
            }
            if (deal.Agent__c == lead.Agent__c) {
                inherited.put(deal.Id, lead.Agent__c);
                deal.Referral_Validated_Agent_Id__c = lead.Referral_Validated_Agent_Id__c;
            }
            if (lead.Referral_Held__c) {
                deal.Referral_Held__c = true;
                deal.Referral_Hold_Reason__c = lead.Referral_Hold_Reason__c;
            }
        }
        return inherited;
    }

    private static Map<Id, String> carriedPolicies = new Map<Id, String>();
    private static Map<Id, Id> carriedAssignments = new Map<Id, Id>();

    public static void afterLeads(List<Lead> records, Map<Id, Lead> previous) {
        if (!VpcsReferralPolicy.enabled()) return;
        Map<Id, Lead> obsolete = new Map<Id, Lead>(), conversions = new Map<Id, Lead>();
        List<Lead> offers = new List<Lead>();
        Set<Id> released = new Set<Id>();
        for (Lead lead : records) {
            if (!VpcsCustomerRouting.isCustomer(lead)) continue;
            Lead old = previous?.get(lead.Id);
            Boolean changed = lead.Agent__c != old?.Agent__c || (old != null && !VpcsCustomerRouting.isCustomer(old));
            if (old != null) {
                if (old.Referral_Held__c && !lead.Referral_Held__c) released.add(lead.Id);
                if (!old.IsConverted && lead.IsConverted && lead.ConvertedOpportunityId != null) {
                    conversions.put(lead.ConvertedOpportunityId, lead);
                }
                // The fourth reminder advances the status itself. Its paired channel still owns that attempt.
                Boolean finalPair = lead.Status == 'Urgent' && old.Status == NEW_STATUS &&
                    VpcsReferralClock.reminderCount(lead) == VpcsReferralClock.MAX_REMINDERS &&
                    VpcsReferralClock.reminderCount(old) == VpcsReferralClock.MAX_REMINDERS - 1;
                if (changed || (!old.IsConverted && lead.IsConverted) ||
                    (old.Status == NEW_STATUS && lead.Status != NEW_STATUS && !finalPair) ||
                    (lead.Referral_Offer_Response__c != null && old.Referral_Offer_Response__c == null)) {
                    obsolete.put(lead.Id, old);
                }
            }
            if (changed && lead.Agent__c != null && lead.Status == NEW_STATUS && !lead.IsConverted &&
                !VpcsCustomerRouting.isSpam(lead) && (old != null || !lead.WebToLead__c)) {
                offers.add(lead);
            }
        }
        cancelUnclaimed(obsolete);
        if (!offers.isEmpty()) VpcsRegionalLeadIntake.assignmentOffers(offers, previous == null);
        if (!released.isEmpty()) VpcsNotificationEmail.resumePartnerEmails(released);
        if (!conversions.isEmpty()) carryConvertedAssignments(conversions);
    }

    private static void cancelUnclaimed(Map<Id, Lead> obsolete) {
        if (obsolete.isEmpty()) return;
        Set<Id> leadIds = obsolete.keySet();
        Set<String> sourceIds = new Set<String>();
        for (Id leadId : leadIds) sourceIds.add(String.valueOf(leadId));
        List<SMS_Message_Queue__c> sms = new List<SMS_Message_Queue__c>();
        for (SMS_Message_Queue__c row : [SELECT Id, Related_Lead__c, Related_Partner__c FROM SMS_Message_Queue__c
            WHERE Related_Lead__c IN :leadIds AND Status__c = 'New' AND Claim_Job_Id__c = null
            AND Notification_Event__r.Kind__c IN ('INITIAL_AGENT','PORTAL_REMINDER') WITH SYSTEM_MODE FOR UPDATE]) {
            if (row.Related_Partner__c != obsolete.get(row.Related_Lead__c).Agent__c) continue;
            sms.add(new SMS_Message_Queue__c(Id=row.Id, Status__c='Canceled', Error_Message__c='Referral offer closed.'));
        }
        if (!sms.isEmpty()) update as system sms;
        List<Vpcs_Notification_Email__c> emails = new List<Vpcs_Notification_Email__c>();
        for (Vpcs_Notification_Email__c row : [SELECT Id, Notification_Event__r.Source_Record_Id__c,
            Notification_Event__r.Partner_Record_Id__c FROM Vpcs_Notification_Email__c
            WHERE Notification_Event__r.Source_Record_Id__c IN :sourceIds AND Status__c = 'Pending'
            AND Notification_Event__r.Kind__c IN ('INITIAL_AGENT','PORTAL_REMINDER') WITH SYSTEM_MODE FOR UPDATE]) {
            Lead old = obsolete.get((Id)row.Notification_Event__r.Source_Record_Id__c);
            if (old.Agent__c != (Id)row.Notification_Event__r.Partner_Record_Id__c) continue;
            emails.add(new Vpcs_Notification_Email__c(Id=row.Id, Status__c='Canceled', Payload__c=null,
                Result_Reason__c='Referral offer closed.'));
        }
        if (!emails.isEmpty()) update as system emails;
    }

    private static void carryConvertedAssignments(Map<Id, Lead> conversions) {
        Set<Id> conversionIds = conversions.keySet();
        List<Opportunity> updates = new List<Opportunity>();
        for (Opportunity deal : [SELECT Id, RecordTypeId, Agent__c FROM Opportunity
            WHERE Id IN :conversionIds WITH SYSTEM_MODE FOR UPDATE]) {
            Lead lead = conversions.get(deal.Id);
            if (!VpcsCustomerRouting.isCustomer(deal)) continue;
            carriedPolicies.put(deal.Id, lead.Referral_Delivery_Policy__c);
            Opportunity edit = new Opportunity(Id=deal.Id, Referral_Conversion_Adopted__c=true);
            Boolean assignAgent = lead.Agent__c != null && deal.Agent__c == null;
            if (assignAgent) {
                carriedAssignments.put(deal.Id, lead.Agent__c);
                edit.Agent__c = lead.Agent__c;
                edit.Referral_Validated_Agent_Id__c = lead.Referral_Validated_Agent_Id__c;
            }
            if (lead.Referral_Held__c) {
                edit.Referral_Held__c = true;
                edit.Referral_Hold_Reason__c = lead.Referral_Hold_Reason__c;
            }
            updates.add(edit);
        }
        try {
            if (!updates.isEmpty()) update as system updates;
        } finally {
            for (Id opportunityId : conversions.keySet()) {
                carriedAssignments.remove(opportunityId);
                carriedPolicies.remove(opportunityId);
            }
        }
    }
}
