/**
 * @author KKnapp
 * @description Test class for AgentPortalReminderScheduler.
 */
@IsTest
private class AgentPortalReminderSchedulerTest {

    @IsTest
    static void testSchedulerEnqueuesBatchWhenLeadsExist() {
        VpcsReferralPolicy.testEnabled = false;
        RecordType personAccountRT = [
            SELECT Id FROM RecordType
            WHERE SObjectType = 'Account' AND IsPersonType = true
            LIMIT 1
        ];
        Account agent = new Account(
            RecordTypeId = personAccountRT.Id,
            FirstName = 'Test',
            LastName = 'Agent',
            PersonEmail = 'testagent@example.com'
        );
        insert agent;

        Id legacyType = Lead.SObjectType.getDescribe().getRecordTypeInfosByDeveloperName().get('Agent').getRecordTypeId();
        insert new Lead(
            RecordTypeId = legacyType,
            FirstName = 'New',
            LastName = 'LeadOne',
            Company = 'VeteranPCS',
            Email = 'newlead@example.com',
            Phone = '5550001111',
            Status = 'New:_Not_Contacted',
            Agent__c = agent.Id,
            Agent_Email__c = 'testagent@example.com'
        );

        Test.startTest();
        String cron = '0 0 8 * * ?';
        System.schedule('Test STL Reminder', cron, new AgentPortalReminderScheduler());
        Test.stopTest();
    }

    @IsTest
    static void testSchedulerSkipsBatchWhenNoLeads() {
        VpcsReferralPolicy.testEnabled = false;
        Test.startTest();
        String cron = '0 0 9 * * ?';
        System.schedule('Test STL Reminder No Leads', cron, new AgentPortalReminderScheduler());
        Test.stopTest();
    }

    @IsTest
    static void schedulerStartsNativeBatchForDueSmsOnlyCustomerWhenOpen() {
        VpcsReferralPolicy.testEnabled = true;
        VpcsReferralHours.useTestCalendar = true;
        Datetime opens = Datetime.newInstanceGmt(2026, 11, 28, 17, 0, 0);
        Datetime due = opens.addHours(1);
        VpcsReferralHours.testCalendar = new FixtureCalendar(opens);
        Id agentType = Account.SObjectType.getDescribe().getRecordTypeInfosByDeveloperName()
            .get('PersonAccountAgent').getRecordTypeId();
        Account partner = new Account(RecordTypeId=agentType, FirstName='Synthetic', LastName='SMS Only Reminder',
            PersonMobilePhone='+17195550100');
        insert as system partner;
        Id customer = Lead.SObjectType.getDescribe().getRecordTypeInfosByDeveloperName().get('Customer').getRecordTypeId();
        Lead lead = new Lead(RecordTypeId=customer, LastName='Synthetic SMS Only Reminder', Company='Synthetic',
            Agent__c=partner.Id, Destination_State__c='CO', Status='New:_Not_Contacted',
            Referral_Initial_Handoff_At__c=opens, Referral_Clock_Due_At__c=due);
        insert as system lead;
        System.assertEquals(null, [SELECT Agent_Email__c FROM Lead WHERE Id=:lead.Id WITH SYSTEM_MODE].Agent_Email__c);

        Test.startTest();
        AgentPortalReminderScheduler scheduler = new AgentPortalReminderScheduler();
        VpcsReferralHours.testNow = opens.addHours(8);
        scheduler.execute(null);
        System.assertEquals(0, submittedBatches(), 'Closing must not enqueue the Customer batch.');
        VpcsReferralHours.testNow = due.addSeconds(-1);
        scheduler.execute(null);
        System.assertEquals(0, submittedBatches(), 'A future clock must not enqueue the Customer batch.');
        VpcsReferralHours.testNow = due;
        update as system new Lead(Id=lead.Id, Referral_Held__c=true);
        scheduler.execute(null);
        System.assertEquals(0, submittedBatches(), 'A held clock must not enqueue the Customer batch.');
        update as system new Lead(Id=lead.Id, Referral_Held__c=false);
        scheduler.execute(null);
        System.assertEquals(1, submittedBatches(), 'The scheduler must submit real batch work without an email channel.');
        Test.stopTest();
    }

    private static Integer submittedBatches() {
        return [SELECT COUNT() FROM AsyncApexJob WHERE ApexClass.Name='AgentPortalReminderBatch'
            AND JobType='BatchApex' WITH SYSTEM_MODE];
    }

    private class FixtureCalendar implements VpcsReferralHours.Calendar {
        private final Datetime opens;

        private FixtureCalendar(Datetime opens) { this.opens = opens; }
        public Boolean isWithin(Datetime at) { return at >= opens && at < opens.addHours(8); }
        public Datetime nextOpening(Datetime at) { return isWithin(at) ? at : opens.addDays(1); }
        public Datetime addWorking(Datetime at, Long durationMs) {
            return Datetime.newInstance(nextOpening(at).getTime() + durationMs);
        }
        public Long workingBetween(Datetime startAt, Datetime endAt) { return endAt.getTime() - startAt.getTime(); }
    }
}
