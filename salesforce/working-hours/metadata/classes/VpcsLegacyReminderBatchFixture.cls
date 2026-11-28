/** Selects legacy policy in each independent transaction of the native reminder batch. */
@IsTest
public class VpcsLegacyReminderBatchFixture implements Database.Batchable<SObject> {
    public Database.QueryLocator start(Database.BatchableContext context) {
        VpcsReferralPolicy.testEnabled = false;
        return new AgentPortalReminderBatch().start(context);
    }

    public void execute(Database.BatchableContext context, List<Lead> scope) {
        VpcsReferralPolicy.testEnabled = false;
        new AgentPortalReminderBatch().execute(context, scope);
    }

    public void finish(Database.BatchableContext context) {
        new AgentPortalReminderBatch().finish(context);
    }
}
