/**
 * @author KKnapp
 * @description Apex controller for the Agent Portal LWC. Uses without sharing so
 *              the Experience Cloud guest user can read assigned leads and opportunities.
 */
public without sharing class AgentPortalController {

    private static final Set<String> TERMINAL_LEAD_STATUSES = new Set<String>{
        'Prospect',
        'New:_Not_Contacted',
        'Closed: Converted',
        'Closed: Disqualified',
        'Closed: Duplicate',
        'Ready to Close',
        'Ready to Convert'
    };

    private static final Set<String> CLOSED_OPP_STAGES = new Set<String>{
        'Closed Won',
        'Closed - Lost',
        'Paid - Complete'
    };

    public class LeadWrapper {
        @AuraEnabled public Id id;
        @AuraEnabled public String name;
        @AuraEnabled public String phone;
        @AuraEnabled public String email;
        @AuraEnabled public String status;
        @AuraEnabled public String currentBase;
        @AuraEnabled public String destinationBase;
        @AuraEnabled public String destinationCity;
        @AuraEnabled public String destinationState;
        @AuraEnabled public Integer assignmentRevision;
        @AuraEnabled public String leadNotes;
        @AuraEnabled public String additionalComments;
        @AuraEnabled public Date nextContactDate;
        @AuraEnabled public Datetime lastModifiedDate;
    }

    public class OppWrapper {
        @AuraEnabled public Id id;
        @AuraEnabled public String name;
        @AuraEnabled public String phone;
        @AuraEnabled public String personAccountEmail;
        @AuraEnabled public String personAccountFirstName;
        @AuraEnabled public String stageName;
        @AuraEnabled public String currentBase;
        @AuraEnabled public String destinationCity;
        @AuraEnabled public String destinationState;
        @AuraEnabled public Date nextContactDate;
        @AuraEnabled public Datetime lastModifiedDate;
    }

    @AuraEnabled(cacheable=true)
    public static String getAgentName(Id agentId) {
        if (!isAccountId(agentId)) return null;
        Account agent = [SELECT Name FROM Account WHERE Id = :agentId LIMIT 1];
        return agent.Name;
    }

    @AuraEnabled(cacheable=true)
    public static List<LeadWrapper> getNewLeads(Id agentId) {
        if (!isAccountId(agentId)) return new List<LeadWrapper>();
        List<Lead> leads = [
            SELECT Id, Name, Phone, MobilePhone, Email, Status,
                   Current_Base__c, Destination_Base__c,
                   Destination_City__c, Destination_State__c,
                   Lead_Notes__c, Additional_Comments__c, Next_Contact_Date__c, Updated_by_Agent_Date__c, Agent__c, Referral_Assignment_Sequence__c,
                   Referral_Offer_Response__c, Routing_Status_Sequence__c, Last_Speed_To_Lead_Reminder__c, Speed_To_Lead_Reminder_Count__c
            FROM Lead
            WHERE Agent__c = :agentId
              AND (Status = 'New:_Not_Contacted' OR (Status='Urgent' AND Speed_To_Lead_Reminder_Count__c=4))
              AND Referral_Offer_Response__c = null AND IsConverted=false
            ORDER BY CreatedDate ASC
        ];
        Set<Id> escalatedOffers = unansweredEscalations(leads);
        List<Lead> open = new List<Lead>();
        for (Lead lead : leads) {
            if (lead.Status != 'Urgent' || escalatedOffers.contains(lead.Id)) open.add(lead);
        }
        return toLeadWrappers(open, false);
    }

    @AuraEnabled(cacheable=true)
    public static List<LeadWrapper> getCurrentLeads(Id agentId) {
        if (!isAccountId(agentId)) return new List<LeadWrapper>();
        List<Lead> leads = [
            SELECT Id, Name, Phone, MobilePhone, Email, Status,
                   Current_Base__c, Destination_Base__c,
                   Destination_City__c, Destination_State__c,
                   Lead_Notes__c, Additional_Comments__c, Next_Contact_Date__c, Updated_by_Agent_Date__c, Agent__c
            FROM Lead
            WHERE Agent__c = :agentId
              AND Status NOT IN :TERMINAL_LEAD_STATUSES
              AND Status != 'Urgent'
              AND (Next_Contact_Date__c = null OR Next_Contact_Date__c >= TODAY)
            ORDER BY Next_Contact_Date__c ASC NULLS LAST
        ];
        return toLeadWrappers(leads, true);
    }

    @AuraEnabled(cacheable=true)
    public static List<LeadWrapper> getNeedsUpdatingLeads(Id agentId) {
        if (!isAccountId(agentId)) return new List<LeadWrapper>();
        List<Lead> leads = [
            SELECT Id, Name, Phone, MobilePhone, Email, Status,
                   Current_Base__c, Destination_Base__c,
                   Destination_City__c, Destination_State__c,
                   Lead_Notes__c, Additional_Comments__c, Next_Contact_Date__c, Updated_by_Agent_Date__c, Agent__c,
                   Referral_Assignment_Sequence__c, Referral_Offer_Response__c, Routing_Status_Sequence__c,
                   Last_Speed_To_Lead_Reminder__c, Speed_To_Lead_Reminder_Count__c
            FROM Lead
            WHERE Agent__c = :agentId
              AND Status NOT IN :TERMINAL_LEAD_STATUSES
              AND (Next_Contact_Date__c < TODAY OR Status = 'Urgent')
            ORDER BY Next_Contact_Date__c ASC NULLS LAST
        ];
        Set<Id> escalatedOffers = unansweredEscalations(leads);
        List<Lead> current = new List<Lead>();
        for (Lead lead : leads) {
            if (!escalatedOffers.contains(lead.Id)) current.add(lead);
        }
        return toLeadWrappers(current, true);
    }

    @AuraEnabled(cacheable=true)
    public static List<OppWrapper> getCurrentClients(Id agentId) {
        if (!isAccountId(agentId)) return new List<OppWrapper>();
        List<Opportunity> opps = [
            SELECT Id, Name, StageName,
                   Person_Account_Email__c, Person_Account_First_Name__c,
                   Person_Account_Full_Name__c,
                   Current_Base__c, Destination_City__c, Destination_State__c,
                   Next_Contact_Date__c, Updated_by_Agent_Date__c, Agent__c,
                   Account.Phone, Account.PersonMobilePhone
            FROM Opportunity
            WHERE Agent__c = :agentId
              AND StageName NOT IN :CLOSED_OPP_STAGES
              AND (Next_Contact_Date__c = null OR Next_Contact_Date__c >= TODAY)
            ORDER BY Next_Contact_Date__c ASC NULLS LAST
        ];
        return toOppWrappers(opps);
    }

    @AuraEnabled(cacheable=true)
    public static List<OppWrapper> getNeedsUpdatingClients(Id agentId) {
        if (!isAccountId(agentId)) return new List<OppWrapper>();
        List<Opportunity> opps = [
            SELECT Id, Name, StageName,
                   Person_Account_Email__c, Person_Account_First_Name__c,
                   Person_Account_Full_Name__c,
                   Current_Base__c, Destination_City__c, Destination_State__c,
                   Next_Contact_Date__c, Updated_by_Agent_Date__c, Agent__c,
                   Account.Phone, Account.PersonMobilePhone
            FROM Opportunity
            WHERE Agent__c = :agentId
              AND StageName NOT IN :CLOSED_OPP_STAGES
              AND Next_Contact_Date__c < TODAY
            ORDER BY Next_Contact_Date__c ASC NULLS LAST
        ];
        return toOppWrappers(opps);
    }

    // An Urgent status alone does not reopen a referral. The handoff receipt must prove
    // that the fourth reminder moved this exact, still-unanswered assignment to Urgent.
    private static Set<Id> unansweredEscalations(List<Lead> leads) {
        Map<String, Lead> candidates = new Map<String, Lead>();
        Set<Id> open = new Set<Id>();
        for (Lead lead : leads) {
            if (lead.Status == 'Urgent' && lead.Referral_Offer_Response__c == null && lead.Agent__c != null &&
                lead.Speed_To_Lead_Reminder_Count__c == VpcsReferralClock.MAX_REMINDERS && lead.Last_Speed_To_Lead_Reminder__c != null) {
                String token = VpcsReferralAssignment.token('PORTAL_REMINDER:4', lead);
                candidates.put(lead.Id + ':' + token + ':' + lead.Agent__c, lead);
            }
        }
        if (candidates.isEmpty()) return open;
        Set<String> keys = candidates.keySet();
        for (Vpcs_Notification_Event__c event : [SELECT Event_Key__c, Status_Sequence__c, First_Released_At__c, First_Captured_At__c
            FROM Vpcs_Notification_Event__c WHERE Event_Key__c IN :keys AND Expected_Status__c='New:_Not_Contacted'
            AND Kind__c='PORTAL_REMINDER' WITH SYSTEM_MODE]) {
            Lead lead = candidates.get(event.Event_Key__c);
            if (event.Status_Sequence__c != null && lead.Routing_Status_Sequence__c == event.Status_Sequence__c + 1 &&
                (lead.Last_Speed_To_Lead_Reminder__c == event.First_Released_At__c ||
                 lead.Last_Speed_To_Lead_Reminder__c == event.First_Captured_At__c)) open.add(lead.Id);
        }
        return open;
    }

    /** A scoped link needs a current result even when its card has left New Leads. */
    @AuraEnabled
    public static String getOfferStatus(Id referralId, Id agentId, Integer assignment) {
        if (referralId == null || referralId.getSObjectType() != Lead.SObjectType ||
            !isAccountId(agentId) || assignment == null || assignment < 1) return 'Superseded';
        List<Lead> matches = [SELECT Id, Agent__c, Status, IsConverted, Referral_Assignment_Sequence__c,
            Referral_Offer_Response__c, Routing_Status_Sequence__c, Last_Speed_To_Lead_Reminder__c,
            Speed_To_Lead_Reminder_Count__c, Description, Additional_Comments__c FROM Lead
            WHERE Id=:referralId AND Agent__c=:agentId WITH SYSTEM_MODE LIMIT 1];
        if (matches.isEmpty() || VpcsReferralAssignment.revision(matches[0]) != assignment) return 'Superseded';
        return offerStatus(matches[0]);
    }

    private static String offerStatus(Lead lead) {
        if (VpcsCustomerRouting.isSpam(lead)) return 'Closed';
        if (lead.Referral_Offer_Response__c != null) return lead.Referral_Offer_Response__c;
        if (lead.IsConverted) return 'Closed';
        if (lead.Status == 'New:_Not_Contacted') return 'Pending';
        return unansweredEscalations(new List<Lead>{lead}).contains(lead.Id) ? 'Pending' : 'Closed';
    }

    @AuraEnabled
    public static String acceptLead(Id leadId, Id agentId, Integer assignment, Id referralId) {
        return respond(leadId, agentId, assignment, referralId, 'AcceptLead');
    }

    @AuraEnabled
    public static String declineLead(Id leadId, Id agentId, Integer assignment, Id referralId) {
        return respond(leadId, agentId, assignment, referralId, 'DeclineLead');
    }

    private static String respond(Id leadId, Id agentId, Integer assignment, Id referralId, String response) {
        if (!isAccountId(agentId) || leadId == null || leadId.getSObjectType() != Lead.SObjectType ||
            (referralId != null && referralId != leadId)) return 'Superseded';
        List<Lead> matches = [SELECT Id, Agent__c, Status, IsConverted, RecordTypeId,
            Referral_Assignment_Sequence__c, Referral_Offer_Response__c, Routing_Status_Sequence__c, Last_Speed_To_Lead_Reminder__c,
            Speed_To_Lead_Reminder_Count__c, Description, Additional_Comments__c
            FROM Lead WHERE Id = :leadId WITH SYSTEM_MODE FOR UPDATE];
        if (matches.isEmpty()) return 'Superseded';
        Lead lead = matches[0];
        Integer revision = VpcsReferralAssignment.revision(lead);
        if (lead.Agent__c != agentId || (referralId == null
            ? revision != 1 || assignment != null : assignment != revision)) return 'Superseded';
        String status = offerStatus(lead);
        if (status != 'Pending') return status;

        if (VpcsReferralAssignment.sending(new Map<Id, Lead>{lead.Id => lead}).contains(lead.Id)) return 'Sending';
        Id rtId = Form__c.SObjectType.getDescribe().getRecordTypeInfosByDeveloperName().get('Lead_Update').getRecordTypeId();
        update as system new Lead(Id=lead.Id, Referral_Offer_Response__c=response);
        Form__c answer = new Form__c(RecordTypeId=rtId, Lead__c=lead.Id, Lead_Status__c=response,
            Comments__c=response == 'AcceptLead' ? 'Lead accepted via Agent Portal' : 'Lead declined via Agent Portal');
        // Only this locked, revision-checked response can create its native Form.
        pendingAnswer = answer;
        try {
            insert as system answer;
        } finally {
            pendingAnswer = null;
        }
        return response;
    }

    private static Form__c pendingAnswer;

    // The native status screen also inserts Lead_Update Forms. Only the portal
    // response operation has established the current partner, revision and Lead lock.
    public static void guardResponseForms(List<Form__c> records, Map<Id, Form__c> previous) {
        if (!VpcsReferralPolicy.enabled()) return;
        Id typeId = Form__c.SObjectType.getDescribe().getRecordTypeInfosByDeveloperName().get('Lead_Update').getRecordTypeId();
        Set<Id> leadIds = new Set<Id>();
        List<Form__c> candidates = new List<Form__c>();
        for (Form__c current : records) {
            Form__c old = previous?.get(current.Id);
            if (old != null && current.RecordTypeId == old.RecordTypeId && current.Lead__c == old.Lead__c &&
                current.Lead_Status__c == old.Lead_Status__c) continue;
            Boolean newResponse = isResponseForm(current, typeId);
            Boolean oldResponse = isResponseForm(old, typeId);
            if (newResponse || oldResponse) {
                candidates.add(current);
                if (newResponse) leadIds.add(current.Lead__c);
                if (oldResponse) leadIds.add(old.Lead__c);
            }
        }
        if (candidates.isEmpty()) return;
        Set<Id> customers = new Set<Id>();
        for (Lead lead : [SELECT Id, RecordTypeId FROM Lead WHERE Id IN :leadIds WITH SYSTEM_MODE]) {
            if (VpcsCustomerRouting.isCustomer(lead)) customers.add(lead.Id);
        }
        for (Form__c current : candidates) {
            Form__c old = previous?.get(current.Id);
            if (!(isResponseForm(current,typeId) && customers.contains(current.Lead__c)) &&
                !(isResponseForm(old,typeId) && customers.contains(old.Lead__c))) continue;
            if (previous == null && pendingAnswer != null && current.Lead__c == pendingAnswer.Lead__c &&
                current.Lead_Status__c == pendingAnswer.Lead_Status__c && current.RecordTypeId == pendingAnswer.RecordTypeId) {
                pendingAnswer = null; // Consume before native after-save automations can insert another Form.
            } else {
                current.addError('To accept or decline this referral, open the latest referral email or text and respond in the Agent Portal.');
            }
        }
    }

    private static Boolean isResponseForm(Form__c form, Id typeId) {
        return form != null && form.Lead__c != null && form.RecordTypeId == typeId &&
            (form.Lead_Status__c == 'AcceptLead' || form.Lead_Status__c == 'DeclineLead');
    }

    private static Boolean isAccountId(Id candidate) {
        return candidate != null && candidate.getSObjectType() == Account.SObjectType;
    }

    private static List<LeadWrapper> toLeadWrappers(List<Lead> leads, Boolean includeContactInfo) {
        Map<String, String> statusLabels = picklistLabelMap(
            Lead.Status.getDescribe().getPicklistValues()
        );
        List<LeadWrapper> result = new List<LeadWrapper>();
        for (Lead l : leads) {
            LeadWrapper w = new LeadWrapper();
            w.id = l.Id;
            w.name = l.Name;
            if (!includeContactInfo) w.assignmentRevision = VpcsReferralAssignment.revision(l);
            if (includeContactInfo) {
                w.phone = l.Phone != null ? l.Phone : l.MobilePhone;
                w.email = l.Email;
            }
            w.status = statusLabels.containsKey(l.Status) ? statusLabels.get(l.Status) : l.Status;
            w.currentBase = l.Current_Base__c;
            w.destinationBase = l.Destination_Base__c;
            w.destinationCity = l.Destination_City__c;
            w.destinationState = l.Destination_State__c;
            w.leadNotes = l.Lead_Notes__c;
            w.additionalComments = l.Additional_Comments__c;
            w.nextContactDate = l.Next_Contact_Date__c;
            w.lastModifiedDate = l.Updated_by_Agent_Date__c;
            result.add(w);
        }
        return result;
    }

    private static List<OppWrapper> toOppWrappers(List<Opportunity> opps) {
        Map<String, String> stageLabels = picklistLabelMap(
            Opportunity.StageName.getDescribe().getPicklistValues()
        );
        List<OppWrapper> result = new List<OppWrapper>();
        for (Opportunity o : opps) {
            OppWrapper w = new OppWrapper();
            w.id = o.Id;
            w.name = o.Person_Account_Full_Name__c != null ? o.Person_Account_Full_Name__c : o.Name;
            w.phone = o.Account?.Phone != null ? o.Account.Phone : o.Account?.PersonMobilePhone;
            w.personAccountEmail = o.Person_Account_Email__c;
            w.personAccountFirstName = o.Person_Account_First_Name__c;
            w.stageName = stageLabels.containsKey(o.StageName) ? stageLabels.get(o.StageName) : o.StageName;
            w.currentBase = o.Current_Base__c;
            w.destinationCity = o.Destination_City__c;
            w.destinationState = o.Destination_State__c;
            w.nextContactDate = o.Next_Contact_Date__c;
            w.lastModifiedDate = o.Updated_by_Agent_Date__c;
            result.add(w);
        }
        return result;
    }

    private static Map<String, String> picklistLabelMap(List<Schema.PicklistEntry> entries) {
        Map<String, String> labelMap = new Map<String, String>();
        for (Schema.PicklistEntry e : entries) {
            labelMap.put(e.getValue(), e.getLabel());
        }
        return labelMap;
    }
}
