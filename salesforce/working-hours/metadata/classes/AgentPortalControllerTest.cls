/**
 * @author KKnapp
 * @description Test class for AgentPortalController.
 */
@IsTest
private class AgentPortalControllerTest {
    private static final Datetime OPEN = Datetime.newInstanceGmt(2026, 11, 28, 17, 0, 0);
    private static final Datetime CLOSE = Datetime.newInstanceGmt(2026, 11, 29, 1, 0, 0);
    private static final Datetime NEXT_OPEN = OPEN.addDays(1);

    @TestSetup
    static void setup() {
        // Agent person account
        RecordType personAccountRT = [
            SELECT Id FROM RecordType
            WHERE SObjectType = 'Account' AND DeveloperName = 'PersonAccountAgent' AND IsPersonType = true
            LIMIT 1
        ];
        Account agent = new Account(
            RecordTypeId = personAccountRT.Id,
            FirstName = 'Test',
            LastName = 'Agent',
            Active_on_Website__pc = true,
            PersonEmail = 'testagent@example.com'
        );
        insert agent;

        Id ownerId = bindRegionalOwner();
        Id customerLeadType = Lead.SObjectType.getDescribe().getRecordTypeInfosByDeveloperName()
            .get('Customer').getRecordTypeId();
        // Leads assigned to agent
        List<Lead> leads = new List<Lead>{
            new Lead(
                RecordTypeId = customerLeadType,
                OwnerId = ownerId,
                Destination_State__c = 'CO',
                FirstName = 'New',
                LastName = 'LeadOne',
                Company = 'VeteranPCS',
                Email = 'newlead@example.com',
                Phone = '5550001111',
                Status = 'New:_Not_Contacted',
                Agent__c = agent.Id,
                Agent_Email__c = 'testagent@example.com'
            ),
            new Lead(
                FirstName = 'Current',
                LastName = 'LeadTwo',
                Company = 'VeteranPCS',
                Email = 'currentlead@example.com',
                Phone = '5550002222',
                Status = 'New: Attempted',
                Agent__c = agent.Id,
                Agent_Email__c = 'testagent@example.com'
            ),
            new Lead(
                FirstName = 'Overdue',
                LastName = 'LeadThree',
                Company = 'VeteranPCS',
                Email = 'overduelead@example.com',
                Phone = '5550003333',
                Status = 'New: Attempted',
                Agent__c = agent.Id,
                Agent_Email__c = 'testagent@example.com',
                Next_Contact_Date__c = Date.today().addDays(-5)
            )
        };
        insert leads;

        // Customer opportunities use regional ownership and bypass the onboarding default owner.
        Id customerType = Opportunity.SObjectType.getDescribe().getRecordTypeInfosByDeveloperName()
            .get('Customer').getRecordTypeId();
        insert as system new List<Opportunity>{
            new Opportunity(
                RecordTypeId = customerType, OwnerId = ownerId, Destination_State__c = 'CO', AccountId = agent.Id,
                Name = 'Test Opp',
                StageName = 'Tracking 6+',
                CloseDate = Date.today().addDays(30),
                Agent__c = agent.Id
            ),
            new Opportunity(
                RecordTypeId = customerType, OwnerId = ownerId, Destination_State__c = 'CO', AccountId = agent.Id,
                Name = 'Overdue Opp',
                StageName = 'Tracking 6+',
                CloseDate = Date.today().addDays(31),
                Agent__c = agent.Id,
                Next_Contact_Date__c = Date.today().addDays(-5)
            )
        };
    }

    @IsTest
    static void missingOrWrongTypePartnerNeverReadsUnassignedCustomers() {
        List<Lead> unassigned = [SELECT Id, Agent__c FROM Lead];
        for (Lead row : unassigned) row.Agent__c = null;
        update unassigned;
        List<Opportunity> clients = [SELECT Id, Agent__c FROM Opportunity];
        for (Opportunity row : clients) row.Agent__c = null;
        update clients;
        Test.startTest();
        for (Id invalid : new List<Id>{null, unassigned[0].Id}) {
            Assert.isNull(AgentPortalController.getAgentName(invalid));
            Assert.isTrue(AgentPortalController.getNewLeads(invalid).isEmpty());
            Assert.isTrue(AgentPortalController.getCurrentLeads(invalid).isEmpty());
            Assert.isTrue(AgentPortalController.getNeedsUpdatingLeads(invalid).isEmpty());
            Assert.isTrue(AgentPortalController.getCurrentClients(invalid).isEmpty());
            Assert.isTrue(AgentPortalController.getNeedsUpdatingClients(invalid).isEmpty());
        }
        Assert.areEqual(0, Limits.getQueries(), 'Reject invalid partner scope before reading CRM records.');
        Test.stopTest();
    }

    @IsTest
    static void testGetNewLeads() {
        Account agent = [SELECT Id FROM Account WHERE LastName = 'Agent' LIMIT 1];
        Test.startTest();
        List<AgentPortalController.LeadWrapper> results = AgentPortalController.getNewLeads(agent.Id);
        Test.stopTest();
        System.assertEquals(1, results.size(), 'Should return exactly 1 new lead');
        System.assertEquals('New LeadOne', results[0].name);
        System.assertEquals(null, results[0].phone, 'Contact info should be gated until the lead is accepted');
        System.assertEquals(null, results[0].email, 'Contact info should be gated until the lead is accepted');
    }

    @IsTest
    static void testGetCurrentLeads() {
        Account agent = [SELECT Id FROM Account WHERE LastName = 'Agent' LIMIT 1];
        Test.startTest();
        List<AgentPortalController.LeadWrapper> results = AgentPortalController.getCurrentLeads(agent.Id);
        Test.stopTest();
        System.assertEquals(1, results.size(), 'Should return exactly 1 current lead');
        System.assertEquals('Current LeadTwo', results[0].name);
        System.assertEquals('5550002222', results[0].phone, 'Current leads should still show contact info');
        System.assertEquals('currentlead@example.com', results[0].email, 'Current leads should still show contact info');
    }

    @IsTest
    static void testGetCurrentClients() {
        Account agent = [SELECT Id FROM Account WHERE LastName = 'Agent' LIMIT 1];
        Id expectedId = opportunityFixtureId(agent.Id, Date.today().addDays(30));
        Test.startTest();
        List<AgentPortalController.OppWrapper> results = AgentPortalController.getCurrentClients(agent.Id);
        Test.stopTest();
        System.assertEquals(1, results.size(), 'Should return exactly 1 current client');
        System.assertEquals(expectedId, results[0].id, 'Overdue clients should be excluded from Current Clients');
    }

    @IsTest
    static void testGetNeedsUpdatingLeads() {
        Account agent = [SELECT Id FROM Account WHERE LastName = 'Agent' LIMIT 1];
        Test.startTest();
        List<AgentPortalController.LeadWrapper> results = AgentPortalController.getNeedsUpdatingLeads(agent.Id);
        Test.stopTest();
        System.assertEquals(1, results.size(), 'Should return exactly 1 overdue lead');
        System.assertEquals('Overdue LeadThree', results[0].name);
    }

    @IsTest
    static void testGetNeedsUpdatingClients() {
        Account agent = [SELECT Id FROM Account WHERE LastName = 'Agent' LIMIT 1];
        Id expectedId = opportunityFixtureId(agent.Id, Date.today().addDays(31));
        Test.startTest();
        List<AgentPortalController.OppWrapper> results = AgentPortalController.getNeedsUpdatingClients(agent.Id);
        Test.stopTest();
        System.assertEquals(1, results.size(), 'Should return exactly 1 overdue client');
        System.assertEquals(expectedId, results[0].id);
    }

    @IsTest
    static void testAcceptLead() {
        configureReferralCapture(OPEN.addMinutes(15));
        Lead newLead = [SELECT Id, Agent__c FROM Lead WHERE LastName = 'LeadOne' LIMIT 1];
        Test.startTest();
        update as system new Account(Id=newLead.Agent__c, Active_on_Website__pc=false);
        Assert.areEqual('AcceptLead', AgentPortalController.acceptLead(newLead.Id, newLead.Agent__c, null, null));
        Assert.areEqual('AcceptLead', AgentPortalController.acceptLead(newLead.Id, newLead.Agent__c, null, null));
        Assert.areEqual('AcceptLead', AgentPortalController.declineLead(newLead.Id, newLead.Agent__c, null, null));
        Assert.areEqual('AcceptLead', AgentPortalController.getOfferStatus(newLead.Id, newLead.Agent__c, 1));
        Assert.areEqual('Superseded', AgentPortalController.getOfferStatus(newLead.Id, newLead.Agent__c, 2));
        Assert.areEqual('Superseded', AgentPortalController.getOfferStatus(newLead.Id, null, 1));
        Test.stopTest();
        assertAcceptedLead(newLead.Id, OPEN.addMinutes(15));
    }

    @IsTest
    static void legacyPortalAcceptsWhileHeldAfterClosingAndReturnsOnlyBaselineFields() {
        configureReferralCapture(CLOSE);
        Id agentId = [SELECT Id FROM Account WHERE LastName = 'Agent' LIMIT 1].Id;
        Id recordTypeId = Lead.SObjectType.getDescribe().getRecordTypeInfosByDeveloperName()
            .get('Customer').getRecordTypeId();
        Lead record = new Lead(
            RecordTypeId = recordTypeId, LastName = 'Synthetic Portal Referral', Company = 'Synthetic',
            Status = 'New:_Not_Contacted', Agent__c = agentId, Destination_State__c = 'CO',
            Email = 'referral@example.test', Phone = '5550001111',
            Referral_Held__c = true, Referral_Held_At__c = CLOSE, Referral_Hold_Reason__c = 'Internal hold details',
            Referral_Clock_Issue__c = 'Internal reconciliation details', Referral_Initial_Handoff_At__c = OPEN
        );
        insert record;

        Assert.areEqual('[]', JSON.serialize(AgentPortalController.getNewLeads(null)));
        Assert.areEqual('[]', JSON.serialize(AgentPortalController.getNewLeads(record.Id)));
        AgentPortalController.LeadWrapper publicLead;
        for (AgentPortalController.LeadWrapper row : AgentPortalController.getNewLeads(agentId)) {
            if (row.id == record.Id) publicLead = row;
        }
        Assert.isNotNull(publicLead, 'The existing Agent link still finds the assigned referral.');
        Assert.isNull(publicLead.phone);
        Assert.isNull(publicLead.email);
        Map<String, Object> publicFields = (Map<String, Object>)JSON.deserializeUntyped(JSON.serialize(publicLead));
        Assert.areEqual(new Set<String>{'id', 'name', 'phone', 'email', 'status', 'currentBase', 'destinationBase',
            'destinationCity', 'destinationState', 'leadNotes', 'additionalComments', 'nextContactDate', 'lastModifiedDate', 'assignmentRevision'},
            publicFields.keySet(), 'The portal may return assignment identity, but no internal hold details.');

        Test.startTest();
        Assert.areEqual('AcceptLead', AgentPortalController.acceptLead(record.Id, agentId, 1, record.Id));
        Test.stopTest();

        assertAcceptedLead(record.Id, CLOSE);
        for (AgentPortalController.LeadWrapper row : AgentPortalController.getNewLeads(agentId)) {
            Assert.areNotEqual(record.Id, row.id, 'Accepted referrals leave the New Leads section.');
        }
    }

    @IsTest
    static void fourthReminderReceiptKeepsOnlyItsOwnUrgentOfferActionable() {
        configureReferralCapture(OPEN);
        Lead lead = [SELECT Id, Agent__c, Routing_Status_Sequence__c FROM Lead WHERE LastName='LeadOne' WITH SYSTEM_MODE LIMIT 1];
        Vpcs_Notification_Event__c fourth = VpcsNotificationEvent.event(lead.Id, lead.Agent__c, 'PORTAL_REMINDER:4', 'AGENT',
            'New:_Not_Contacted', null, OPEN, lead.Routing_Status_Sequence__c, null);
        fourth.First_Released_At__c = OPEN;
        insert as system fourth;
        update as system new Lead(Id=lead.Id, Status='Urgent', Speed_To_Lead_Reminder_Count__c=4, Last_Speed_To_Lead_Reminder__c=OPEN.addSeconds(1));
        Assert.areEqual('Closed', AgentPortalController.getOfferStatus(lead.Id, lead.Agent__c, 1));
        update as system new Lead(Id=lead.Id, Last_Speed_To_Lead_Reminder__c=OPEN);
        Assert.areEqual('Pending', AgentPortalController.getOfferStatus(lead.Id, lead.Agent__c, 1));
        Assert.areEqual(lead.Id, AgentPortalController.getNewLeads(lead.Agent__c)[0].id);
        for (AgentPortalController.LeadWrapper row : AgentPortalController.getNeedsUpdatingLeads(lead.Agent__c)) Assert.areNotEqual(lead.Id, row.id);
        Assert.areEqual('AcceptLead', AgentPortalController.acceptLead(lead.Id, lead.Agent__c, 1, lead.Id));
        Assert.areEqual('AcceptLead', AgentPortalController.acceptLead(lead.Id, lead.Agent__c, 1, lead.Id));
        assertAcceptedLead(lead.Id, OPEN);
        String source = String.valueOf(lead.Id);
        Assert.areEqual(1, [SELECT COUNT() FROM Vpcs_Notification_Event__c WHERE Source_Record_Id__c=:source
            AND Kind__c='PORTAL_REMINDER' WITH SYSTEM_MODE]);
    }

    private static Id opportunityFixtureId(Id agentId, Date closeDate) {
        return [
            SELECT Id FROM Opportunity WHERE Agent__c = :agentId AND CloseDate = :closeDate WITH SYSTEM_MODE
        ].Id;
    }

    @IsTest
    static void staleAndRepeatedNativeScreenResponsesCannotChangeTheOffer() {
        configureReferralCapture(OPEN);
        VpcsRegionalDispatchControl.testBindings = new Map<String, Boolean>{'BETH'=>false, 'STEPHANIE'=>false};
        Lead referral = [SELECT Id, Agent__c, Agent__r.RecordTypeId FROM Lead WHERE LastName='LeadOne' LIMIT 1];
        Id leadId = referral.Id;
        Id formType = Form__c.SObjectType.getDescribe().getRecordTypeInfosByDeveloperName().get('Lead_Update').getRecordTypeId();
        // Represents the native screen's unsaved Form before the owner reassigns the Lead.
        Form__c stale = new Form__c(RecordTypeId=formType, Lead__c=leadId, Lead_Status__c='AcceptLead');
        Account replacement = new Account(RecordTypeId=referral.Agent__r.RecordTypeId, LastName='Replacement',
            PersonEmail='replacement@example.test', Active_on_Website__pc=true);
        insert as system replacement;
        Test.startTest();
        update as system new Lead(Id=leadId, Agent__c=replacement.Id);
        Database.SaveResult rejected = Database.insert(stale, false, AccessLevel.SYSTEM_MODE);
        Assert.isFalse(rejected.isSuccess());
        Assert.isTrue(rejected.getErrors()[0].getMessage().contains('latest referral email'));
        Lead pending = [SELECT Id, Agent__c, Status, Referral_Assignment_Sequence__c, Referral_Offer_Response__c
            FROM Lead WHERE Id=:leadId WITH SYSTEM_MODE];
        Assert.areEqual(replacement.Id, pending.Agent__c);
        Assert.areEqual('New:_Not_Contacted', pending.Status);
        Assert.isNull(pending.Referral_Offer_Response__c);
        Assert.areEqual(0, [SELECT COUNT() FROM Form__c WHERE Lead__c=:leadId WITH SYSTEM_MODE]);
        Integer revision = VpcsReferralAssignment.revision(pending);
        Assert.areEqual('AcceptLead', AgentPortalController.acceptLead(leadId, replacement.Id, revision, leadId));
        Assert.areEqual('AcceptLead', AgentPortalController.acceptLead(leadId, replacement.Id, revision, leadId));
        List<Form__c> attempts = new List<Form__c>{stale, new Form__c(RecordTypeId=formType, Lead__c=leadId,
            Lead_Status__c='DeclineLead')};
        for (Database.SaveResult attempt : Database.insert(attempts, false, AccessLevel.SYSTEM_MODE)) {
            Assert.isFalse(attempt.isSuccess());
            Assert.isTrue(attempt.getErrors()[0].getMessage().contains('latest referral email'));
        }
        Form__c receipt = [SELECT Id FROM Form__c WHERE Lead__c=:leadId WITH SYSTEM_MODE];
        Database.SaveResult altered = Database.update(new Form__c(Id=receipt.Id, Lead_Status__c='DeclineLead'), false, AccessLevel.SYSTEM_MODE);
        Assert.isFalse(altered.isSuccess());
        Assert.isTrue(altered.getErrors()[0].getMessage().contains('latest referral email'));
        Assert.areEqual(1, [SELECT COUNT() FROM Form__c WHERE Lead__c=:leadId AND Lead_Status__c='AcceptLead' WITH SYSTEM_MODE]);
        Assert.areEqual('AcceptLead', [SELECT Referral_Offer_Response__c FROM Lead WHERE Id=:leadId WITH SYSTEM_MODE].Referral_Offer_Response__c);
        Test.stopTest();
    }

    @IsTest
    static void ordinaryCustomerStatusStillUsesTheNativeForm() {
        configureReferralCapture(OPEN);
        Id leadId = [SELECT Id FROM Lead WHERE LastName='LeadOne' LIMIT 1].Id;
        Id formType = Form__c.SObjectType.getDescribe().getRecordTypeInfosByDeveloperName().get('Lead_Update').getRecordTypeId();
        insert as system new Form__c(RecordTypeId=formType, Lead__c=leadId, Lead_Status__c='AttemptedNoResponse');
        Assert.areEqual(1, [SELECT COUNT() FROM Form__c WHERE Lead__c=:leadId AND Lead_Status__c='AttemptedNoResponse' WITH SYSTEM_MODE]);
        Assert.isNull([SELECT Referral_Offer_Response__c FROM Lead WHERE Id=:leadId WITH SYSTEM_MODE].Referral_Offer_Response__c);
    }

    @IsTest
    static void onboardingResponsesAreOutsideTheCustomerFormGuard() {
        configureReferralCapture(OPEN);
        Id agentType = Lead.SObjectType.getDescribe().getRecordTypeInfosByDeveloperName().get('Agent').getRecordTypeId();
        Id formType = Form__c.SObjectType.getDescribe().getRecordTypeInfosByDeveloperName().get('Lead_Update').getRecordTypeId();
        Lead onboarding = new Lead(RecordTypeId=agentType, LastName='Onboarding', Company='Synthetic', Status='New:_Not_Contacted');
        insert as system onboarding;
        Form__c response = new Form__c(RecordTypeId=formType, Lead__c=onboarding.Id, Lead_Status__c='AcceptLead');
        AgentPortalController.guardResponseForms(new List<Form__c>{response}, null);
        Assert.isFalse(response.hasErrors(), 'The referral guard must allow onboarding responses.');
    }

    private static Id bindRegionalOwner() {
        Id ownerId = UserInfo.getUserId();
        VpcsCustomerRouting.testBindings = new Map<String, VpcsCustomerRouting.Binding>{
            'BETH' => new VpcsCustomerRouting.Binding(ownerId, '+17192495359', null, null),
            'STEPHANIE' => new VpcsCustomerRouting.Binding(ownerId, '+17192494757', null, null)
        };
        return ownerId;
    }

    private static void configureReferralCapture(Datetime at) {
        bindRegionalOwner();
        VpcsReferralPolicy.testEnabled = true;
        VpcsReferralPolicy.testCaptureClock = true;
        VpcsRegionalDispatchControl.testBindings = new Map<String, Boolean>{'BETH'=>true, 'STEPHANIE'=>true};
        VpcsNotificationEmail.suppressWake = true;
        VpcsReferralHours.useTestCalendar = true;
        VpcsReferralHours.testCalendar = new PortalCalendar();
        VpcsReferralHours.testNow = at;
    }

    private static void assertAcceptedLead(Id leadId, Datetime nextEligibleAt) {
        List<Form__c> forms = [
            SELECT Id, Lead_Status__c FROM Form__c WHERE Lead__c = :leadId WITH SYSTEM_MODE
        ];
        Assert.areEqual(1, forms.size(), 'Acceptance should persist one Lead Update form.');
        Assert.areEqual('AcceptLead', forms[0].Lead_Status__c);
        Assert.areEqual('New:_Attempted', [SELECT Status FROM Lead WHERE Id = :leadId WITH SYSTEM_MODE].Status);

        String formId = String.valueOf(forms[0].Id);
        String sourceId = String.valueOf(leadId);
        List<Vpcs_Notification_Email__c> notices = [
            SELECT Status__c, Next_Eligible_At__c FROM Vpcs_Notification_Email__c
            WHERE Related_Record_Id__c = :formId
              AND Notification_Event__r.Source_Record_Id__c = :sourceId
              AND Notification_Event__r.Kind__c = 'FORM_ACCEPTED'
            WITH SYSTEM_MODE
        ];
        Assert.areEqual(1, notices.size(), 'The active Form automation should queue one accepted-Lead notice.');
        Assert.areEqual('Pending', notices[0].Status__c);
        Assert.areEqual(nextEligibleAt, notices[0].Next_Eligible_At__c);
    }

    private class PortalCalendar implements VpcsReferralHours.Calendar {
        public Boolean isWithin(Datetime at) {
            return (at >= OPEN && at < CLOSE) || at >= NEXT_OPEN;
        }
        public Datetime nextOpening(Datetime at) {
            return isWithin(at) ? at : (at < OPEN ? OPEN : NEXT_OPEN);
        }
        public Datetime addWorking(Datetime startAt, Long durationMs) {
            return Datetime.newInstance(nextOpening(startAt).getTime() + durationMs);
        }
        public Long workingBetween(Datetime startAt, Datetime endAt) {
            return endAt.getTime() - startAt.getTime();
        }
    }
}
