/** Reads committed due rows for the existing recovery schedules, using bounded claim scopes. */
public without sharing class VpcsNotificationEmailRecovery implements Database.Batchable<SObject> {
    public Database.QueryLocator start(Database.BatchableContext context) {
        Datetime now = VpcsReferralHours.now();
        if (!VpcsNotificationEmail.windowOpen(VpcsReferralHours.current(), now)) {
            return Database.getQueryLocator([SELECT Id FROM Vpcs_Notification_Email__c WHERE Id = null WITH SYSTEM_MODE]);
        }
        return Database.getQueryLocator([
            SELECT Id FROM Vpcs_Notification_Email__c WHERE Status__c = 'Pending'
            AND Summary_Group__c = null
            AND (Next_Eligible_At__c = null OR Next_Eligible_At__c <= :now)
            WITH SYSTEM_MODE ORDER BY Next_Eligible_At__c ASC NULLS FIRST, CreatedDate, Id
        ]);
    }

    public void execute(Database.BatchableContext context, List<SObject> rows) {
        VpcsNotificationEmail.claim(new Map<Id, SObject>(rows).keySet());
    }

    public void finish(Database.BatchableContext context) {}
}
