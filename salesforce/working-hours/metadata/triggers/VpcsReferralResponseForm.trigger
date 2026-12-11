trigger VpcsReferralResponseForm on Form__c (before insert, before update) {
    AgentPortalController.guardResponseForms(Trigger.new, Trigger.oldMap);
}
