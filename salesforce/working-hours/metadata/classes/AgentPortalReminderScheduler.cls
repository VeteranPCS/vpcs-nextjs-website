/** Starts the existing reminder batch for eligible Customer or legacy work. */
public without sharing class AgentPortalReminderScheduler implements Schedulable {
    public void execute(SchedulableContext context) {
        Id customerType = AgentPortalReminderBatch.governedCustomerType();
        if (AgentPortalReminderBatch.hasDueCustomerClock(customerType) || hasLegacyWork(customerType)) {
            Database.executeBatch(new AgentPortalReminderBatch(), 50);
        }
    }

    private static Boolean hasLegacyWork(Id governedCustomerType) {
        return ![
            SELECT Id FROM Lead
            WHERE Status = 'New:_Not_Contacted'
              AND Agent__c != null AND Agent_Email__c != null
              AND (RecordTypeId = null OR RecordTypeId != :governedCustomerType)
            WITH SYSTEM_MODE LIMIT 1
        ].isEmpty();
    }
}
