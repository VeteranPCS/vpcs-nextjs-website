/** Independently collects committed regional queue rows after a producer cannot request a wake. */
public without sharing class VpcsRegionalSmsRecovery implements Schedulable, Database.Batchable<SObject> {
    public static final Integer SCOPE_SIZE = 10;
    private static final String READY_REGIONAL_QUERY = 'SELECT Id FROM SMS_Message_Queue__c' +
        ' WHERE Event_Key__c != null AND Status__c = \'New\' AND Claim_Job_Id__c = null';
    private final Set<Id> requested;
    private final Boolean wakeLegacy;

    public VpcsRegionalSmsRecovery() {
        this(null, false);
    }

    private VpcsRegionalSmsRecovery(Set<Id> requested, Boolean wakeLegacy) {
        this.requested = requested;
        this.wakeLegacy = wakeLegacy;
    }

    public static void launch(Set<Id> requested, Boolean wakeLegacy) {
        if (VpcsRegionalDispatchControl.enabled()) {
            Database.executeBatch(new VpcsRegionalSmsRecovery(requested, wakeLegacy), SCOPE_SIZE);
        } else if (wakeLegacy) {
            SmsMessageQueueBatch.triggerBatchJob();
        }
    }

    public void execute(SchedulableContext context) {
        // Email pickup must not depend on an SMS being queued or a producer having an enqueue slot.
        if (VpcsReferralPolicy.enabled()) {
            try {
                VpcsNotificationEmail.recover();
            } catch (Exception emailRecoveryFailure) {
                System.debug(LoggingLevel.WARN, 'Notification email recovery failed. The next scheduled recovery will retry.');
            }
        }
        // A mixed insert can commit without an enqueue slot. Check legacy New independently
        // and leave the existing dispatcher in charge of legacy claiming and retry behavior.
        if (![
            SELECT Id FROM SMS_Message_Queue__c
            WHERE Event_Key__c = null AND Status__c = 'New' AND Claim_Job_Id__c = null WITH SYSTEM_MODE LIMIT 1
        ].isEmpty()) {
            SmsMessageQueueBatch.triggerBatchJob();
        }
        Datetime now = VpcsReferralHours.now();
        if (!VpcsRegionalDispatchControl.enabled() || Database.queryWithBinds(readyRegionalQuery() + ' LIMIT 1',
            new Map<String, Object>{'now' => now}, AccessLevel.SYSTEM_MODE).isEmpty()) {
            VpcsRegionalSmsWorker.holdExpiredClaims();
            return;
        }
        List<AsyncApexJob> running = [
            SELECT Id FROM AsyncApexJob WHERE ApexClass.Name = 'VpcsRegionalSmsRecovery' AND JobType = 'BatchApex'
            AND Status IN ('Queued','Holding','Preparing','Processing') WITH SYSTEM_MODE LIMIT 1
        ];
        if (running.isEmpty()) {
            launch(null, false);
        }
    }

    public Database.QueryLocator start(Database.BatchableContext context) {
        VpcsRegionalSmsWorker.holdExpiredClaims();
        Datetime now = VpcsReferralHours.now();
        if (!VpcsRegionalDispatchControl.enabled()) {
            return Database.getQueryLocator([SELECT Id FROM SMS_Message_Queue__c WHERE Id = null WITH SYSTEM_MODE]);
        }
        String query = readyRegionalQuery();
        Map<String, Object> parameters = new Map<String, Object>{'now' => now};
        if (requested != null) {
            query += ' AND Id IN :requested';
            parameters.put('requested', requested);
        }
        return Database.getQueryLocatorWithBinds(query + ' ORDER BY CreatedDate, Id',
            parameters, AccessLevel.SYSTEM_MODE);
    }

    public void execute(Database.BatchableContext context, List<SObject> scope) {
        Set<Id> ids = new Map<Id,SObject>(scope).keySet();
        if (VpcsReferralPolicy.enabled()) VpcsReferralSms.resumeEmailOnly(ids);
        VpcsRegionalSmsWorker.claim(ids);
    }

    public void finish(Database.BatchableContext context) {
        if (wakeLegacy) {
            SmsMessageQueueBatch.triggerBatchJob();
        }
    }

    private static String readyRegionalQuery() {
        if (!VpcsReferralPolicy.enabled()) {
            return READY_REGIONAL_QUERY;
        }
        return 'SELECT Id FROM SMS_Message_Queue__c WHERE Event_Key__c != null' +
            ' AND ((Status__c = \'New\' AND Claim_Job_Id__c = null AND (Eligible_At__c = null OR Eligible_At__c <= :now))' +
            ' OR (Status__c = \'Error\' AND Referral_Email_Fallback_Pending__c = true))' +
            ' AND (Notification_Event__c = null OR Related_Lead__c = null OR Related_Lead__r.Referral_Held__c = false)' +
            ' AND (Related_Opportunity__c = null OR Related_Opportunity__r.Referral_Held__c = false)';
    }
}
