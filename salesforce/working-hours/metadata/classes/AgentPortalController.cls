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
                   Lead_Notes__c, Additional_Comments__c, Next_Contact_Date__c, Updated_by_Agent_Date__c, Agent__c
            FROM Lead
            WHERE Agent__c = :agentId
              AND Status = 'New:_Not_Contacted'
            ORDER BY CreatedDate ASC
        ];
        return toLeadWrappers(leads, false);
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
                   Lead_Notes__c, Additional_Comments__c, Next_Contact_Date__c, Updated_by_Agent_Date__c, Agent__c
            FROM Lead
            WHERE Agent__c = :agentId
              AND Status NOT IN :TERMINAL_LEAD_STATUSES
              AND (Next_Contact_Date__c < TODAY OR Status = 'Urgent')
            ORDER BY Next_Contact_Date__c ASC NULLS LAST
        ];
        return toLeadWrappers(leads, true);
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

    @AuraEnabled
    public static void acceptLead(Id leadId) {
        Id rtId = [
            SELECT Id FROM RecordType
            WHERE SObjectType = 'Form__c' AND DeveloperName = 'Lead_Update'
            LIMIT 1
        ].Id;
        insert new Form__c(
            RecordTypeId = rtId,
            Lead__c = leadId,
            Lead_Status__c = 'AcceptLead',
            Comments__c = 'Lead accepted via Agent Portal'
        );
    }

    @AuraEnabled
    public static void declineLead(Id leadId) {
        Id rtId = [
            SELECT Id FROM RecordType
            WHERE SObjectType = 'Form__c' AND DeveloperName = 'Lead_Update'
            LIMIT 1
        ].Id;
        insert new Form__c(
            RecordTypeId = rtId,
            Lead__c = leadId,
            Lead_Status__c = 'DeclineLead',
            Comments__c = 'Lead declined via Agent Portal'
        );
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
