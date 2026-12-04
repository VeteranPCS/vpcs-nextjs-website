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
        Lead newLead = [SELECT Id FROM Lead WHERE LastName = 'LeadOne' LIMIT 1];
        Test.startTest();
        AgentPortalController.acceptLead(newLead.Id);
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
            'destinationCity', 'destinationState', 'leadNotes', 'additionalComments', 'nextContactDate', 'lastModifiedDate'},
            publicFields.keySet(), 'Only the legacy public Lead payload may be serialized.');

        Test.startTest();
        AgentPortalController.acceptLead(record.Id);
        Test.stopTest();

        assertAcceptedLead(record.Id, NEXT_OPEN);
        for (AgentPortalController.LeadWrapper row : AgentPortalController.getNewLeads(agentId)) {
            Assert.areNotEqual(record.Id, row.id, 'Accepted referrals leave the New Leads section.');
        }
    }

    private static Id opportunityFixtureId(Id agentId, Date closeDate) {
        return [
            SELECT Id FROM Opportunity WHERE Agent__c = :agentId AND CloseDate = :closeDate WITH SYSTEM_MODE
        ].Id;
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
