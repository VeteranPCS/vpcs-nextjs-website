/** Picks up routing-exception summary groups alongside the ordinary email sweep. */
public without sharing class VpcsRoutingSummaryRecovery implements Database.Batchable<String> {
    public static void recover(Datetime now) {
        if (![
            SELECT Id FROM Vpcs_Notification_Email__c WHERE Status__c='Pending' AND Summary_Group__c!=null
            AND (Next_Eligible_At__c = null OR Next_Eligible_At__c <= :now) WITH SYSTEM_MODE LIMIT 1
        ].isEmpty() && [
            SELECT Id FROM AsyncApexJob WHERE ApexClass.Name = 'VpcsRoutingSummaryRecovery'
            AND JobType = 'BatchApex' AND Status IN ('Queued','Holding','Preparing','Processing')
            WITH SYSTEM_MODE LIMIT 1
        ].isEmpty()) {
            Database.executeBatch(new VpcsRoutingSummaryRecovery(), 1);
        }
    }

    public Iterable<String> start(Database.BatchableContext context) {
        List<String> groups = new List<String>();
        Datetime now = VpcsReferralHours.now();
        if (VpcsNotificationEmail.windowOpen(VpcsReferralHours.current(), now)) {
            for (AggregateResult result : [
                SELECT Summary_Group__c FROM Vpcs_Notification_Email__c WHERE Status__c='Pending'
                AND Summary_Group__c!=null AND (Next_Eligible_At__c = null OR Next_Eligible_At__c <= :now)
                WITH SYSTEM_MODE GROUP BY Summary_Group__c ORDER BY MIN(CreatedDate) LIMIT 200
            ]) {
                groups.add((String) result.get('Summary_Group__c'));
            }
        }
        return groups;
    }

    public void execute(Database.BatchableContext context, List<String> groups) {
        if (groups.size() == 1) {
            VpcsNotificationEmail.claimSummary(groups[0]);
        }
    }

    public void finish(Database.BatchableContext context) {}
}
