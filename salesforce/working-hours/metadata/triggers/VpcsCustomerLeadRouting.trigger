trigger VpcsCustomerLeadRouting on Lead (before insert, before update, after insert, after update) {
    if (Trigger.isBefore) {
        VpcsCustomerRouting.assignLeads(Trigger.new, Trigger.oldMap);
        VpcsReferralAssignment.beforeLeads(Trigger.new, Trigger.oldMap);
        VpcsRegionalStatusSequence.beforeLeads(Trigger.new, Trigger.oldMap);
    } else {
        if (Trigger.isInsert) VpcsRegionalLeadIntake.afterInsert(Trigger.new);
        VpcsReferralAssignment.afterLeads(Trigger.new, Trigger.oldMap);
    }
}
