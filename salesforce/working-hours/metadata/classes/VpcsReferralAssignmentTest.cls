@IsTest
private class VpcsReferralAssignmentTest {
    private static Id customerLeadType() {
        return Lead.SObjectType.getDescribe().getRecordTypeInfosByDeveloperName().get('Customer').getRecordTypeId();
    }

    private static void configure() {
        VpcsNotificationEmail.testIntroductionLinkReadable = true;
        VpcsReferralPolicy.testEnabled = true;
        VpcsNotificationEmail.suppressWake = true;
        VpcsRegionalDispatchControl.testBindings = new Map<String, Boolean>{'BETH'=>false, 'STEPHANIE'=>false};
        VpcsCustomerRouting.testBindings = new Map<String, VpcsCustomerRouting.Binding>{
            'BETH' => new VpcsCustomerRouting.Binding(UserInfo.getUserId(), '+17192495359', 'beth@example.test',
                'https://example.test/s/agent-portal')
        };
    }

    private static Account agent(String name, Boolean active) {
        Id rt = Account.SObjectType.getDescribe().getRecordTypeInfosByDeveloperName().get('PersonAccountAgent').getRecordTypeId();
        return new Account(RecordTypeId=rt, LastName=name, Active_on_Website__pc=active,
            PersonEmail='referral+' + name + '@example.test', PersonMobilePhone='+17195550100');
    }

    private static Lead referral() {
        Lead lead = new Lead(RecordTypeId=customerLeadType(), LastName='Assignment', Company='Synthetic',
            Destination_State__c='CO', LeadSource='Partner', WebToLead__c=false, Status='Prospect');
        insert as system lead;
        return lead;
    }

    @IsTest
    static void manualFirstReplacementAndReturnIssueOneOfferPerSaveTransition() {
        configure();
        List<Account> agents = new List<Account>{agent('First', true), agent('Second', true), agent('Inactive', false)};
        insert as system agents;
        Lead lead = referral();
        AgentPortalController.LeadWrapper firstView;
        update as system new Lead(Id=lead.Id, Agent__c=agents[0].Id);
        update as system new Lead(Id=lead.Id, Agent__c=agents[0].Id);
        firstView = AgentPortalController.getNewLeads(agents[0].Id)[0];
        Assert.areEqual(1, firstView.assignmentRevision);
        Database.SaveResult rejected = Database.update(new Lead(Id=lead.Id, Agent__c=agents[2].Id), false);
        Assert.isFalse(rejected.isSuccess());
        Assert.isTrue(rejected.getErrors()[0].getMessage().contains('Select an active agent'));
        Assert.areEqual(agents[0].Id, [SELECT Agent__c FROM Lead WHERE Id=:lead.Id WITH SYSTEM_MODE].Agent__c);

        Test.startTest();
        update as system new Lead(Id=lead.Id, Agent__c=agents[1].Id);
        Assert.areEqual('Superseded', AgentPortalController.acceptLead(lead.Id, agents[0].Id, 1, lead.Id));
        update as system new Lead(Id=lead.Id, Agent__c=agents[0].Id);
        Assert.areEqual('Superseded', AgentPortalController.acceptLead(lead.Id, agents[0].Id, null, null));
        Assert.areEqual('Superseded', AgentPortalController.acceptLead(lead.Id, agents[0].Id, firstView.assignmentRevision, lead.Id));
        Assert.areEqual('Superseded', AgentPortalController.declineLead(lead.Id, agents[1].Id, 2, lead.Id));
        Assert.areEqual('Superseded', AgentPortalController.getOfferStatus(lead.Id, agents[1].Id, 2));
        Assert.areEqual('Superseded', AgentPortalController.getOfferStatus(lead.Id, agents[0].Id, 1));
        Assert.areEqual('Pending', AgentPortalController.getOfferStatus(lead.Id, agents[0].Id, 3));
        Set<String> expected = new Set<String>{lead.Id+':INITIAL_AGENT:'+agents[0].Id,
            lead.Id+':INITIAL_AGENT:A2:'+agents[1].Id, lead.Id+':INITIAL_AGENT:A3:'+agents[0].Id};
        Id sourceLeadId = lead.Id;
        Set<String> queued = new Set<String>();
        for (SMS_Message_Queue__c sms : [SELECT Status__c, Event_Key__c, Message__c FROM SMS_Message_Queue__c
             WHERE Related_Lead__c=:sourceLeadId AND Notification_Event__r.Kind__c='INITIAL_AGENT' WITH SYSTEM_MODE]) {
            queued.add(sms.Event_Key__c);
            Boolean current = sms.Event_Key__c.contains(':A3:');
            Assert.areEqual(current ? 'New' : 'Canceled', sms.Status__c);
            if (current) Assert.isTrue(sms.Message__c.contains('&referralId='+lead.Id+'&assignment=3'));
        }
        Assert.areEqual(expected, queued);
        Test.stopTest();
        String source = String.valueOf(lead.Id);
        Assert.areEqual(3, [SELECT COUNT() FROM Vpcs_Notification_Email__c WHERE
            Notification_Event__r.Source_Record_Id__c=:source AND Notification_Event__r.Kind__c='INITIAL_AGENT' WITH SYSTEM_MODE]);
        Assert.areEqual(1, [SELECT COUNT() FROM Vpcs_Notification_Email__c WHERE Status__c='Pending' AND
            Notification_Event__r.Source_Record_Id__c=:source AND Notification_Event__r.Kind__c='INITIAL_AGENT' WITH SYSTEM_MODE]);
        update as system new Account(Id=agents[0].Id, Active_on_Website__pc=false);
        Assert.areEqual('AcceptLead', AgentPortalController.acceptLead(lead.Id, agents[0].Id, 3, lead.Id));
        Assert.areEqual('AcceptLead', AgentPortalController.acceptLead(lead.Id, agents[0].Id, 3, lead.Id));
        Assert.areEqual(1, [SELECT COUNT() FROM Form__c WHERE Lead__c=:lead.Id AND Lead_Status__c='AcceptLead' WITH SYSTEM_MODE]);
        Assert.areEqual(0, [SELECT COUNT() FROM SMS_Message_Queue__c WHERE Related_Lead__c=:lead.Id AND Status__c='New' WITH SYSTEM_MODE]);
    }

    @IsTest
    static void manualAssignmentSuppliesTheNativeAlertRecipientAtHandoff() {
        configure();
        Account partner = agent('ManualRecipient', true);
        insert as system partner;
        Lead lead = referral();
        update as system new Lead(Id=lead.Id, Agent__c=partner.Id);
        Id leadId = lead.Id;
        Lead assigned = [SELECT Agent_Email__c FROM Lead WHERE Id=:leadId WITH SYSTEM_MODE];
        Assert.areEqual(partner.PersonEmail.toLowerCase(), assigned.Agent_Email__c.toLowerCase());
        String sourceId = String.valueOf(lead.Id);
        Vpcs_Notification_Email__c email = [SELECT Id, Action_Name__c FROM Vpcs_Notification_Email__c
            WHERE Notification_Event__r.Source_Record_Id__c=:sourceId AND Notification_Event__r.Kind__c='INITIAL_AGENT'
            WITH SYSTEM_MODE LIMIT 1];
        Assert.areEqual('Lead.New_Lead_Alert_to_Agent_V2', email.Action_Name__c);
        Id job = '707000000000001AAA';
        VpcsRegionalDispatchControl.testBindings = new Map<String, Boolean>{'BETH'=>true, 'STEPHANIE'=>true};
        VpcsNotificationEmail.testOutcomes = new Map<Id,String>{email.Id=>'Captured'};
        Id emailId = email.Id;
        Datetime due = [SELECT Next_Eligible_At__c FROM Vpcs_Notification_Email__c WHERE Id=:emailId WITH SYSTEM_MODE].Next_Eligible_At__c;
        Test.startTest();
        VpcsNotificationEmail.testIntroductionLinkReadable = false;
        Integer beforeJobs = Limits.getQueueableJobs();
        VpcsNotificationEmail.claim(new Set<Id>{emailId});
        Assert.areEqual(beforeJobs, Limits.getQueueableJobs(), 'An incapable worker must leave pickup to the scheduler.');
        update as system new Vpcs_Notification_Email__c(Id=emailId, Status__c='Processing', Claim_Job_Id__c=String.valueOf(job));
        VpcsNotificationEmail.settle(job, new Set<Id>{emailId});
        Vpcs_Notification_Email__c pending = [SELECT Status__c, Claim_Job_Id__c, Result_Reason__c, Next_Eligible_At__c,
            Captured_At__c, Released_At__c FROM Vpcs_Notification_Email__c WHERE Id=:emailId WITH SYSTEM_MODE];
        Assert.areEqual('Pending', pending.Status__c);
        Assert.isNull(pending.Claim_Job_Id__c);
        Assert.isNull(pending.Released_At__c);
        Assert.isNull(pending.Captured_At__c);
        Assert.areEqual(due, pending.Next_Eligible_At__c);
        Assert.isTrue(pending.Result_Reason__c.contains('scheduled email recovery'));
        VpcsNotificationEmail.testIntroductionLinkReadable = true;
        update as system new Vpcs_Notification_Email__c(Id=emailId, Status__c='Processing', Claim_Job_Id__c=String.valueOf(job));
        VpcsNotificationEmail.settle(job, new Set<Id>{emailId});
        Test.stopTest();
        Assert.areEqual('Captured', [SELECT Status__c FROM Vpcs_Notification_Email__c WHERE Id=:emailId WITH SYSTEM_MODE].Status__c);
    }

    @IsTest
    static void originalWebAgentNeverReturnsAfterAStaffAssignmentOrClear() {
        configure();
        List<Account> partners = new List<Account>{agent('WebOriginal',true),agent('StaffReplacement',true)};
        insert as system partners;
        Lead web = new Lead(RecordTypeId=customerLeadType(), LastName='Website assignment', Company='Synthetic',
            Destination_State__c='CO', LeadSource='Contact Agent', WebToLead__c=true,
            WebFormURL__c='https://example.test/contact-agent', Status='New:_Not_Contacted',
            WebFormAgentId__c=String.valueOf(partners[0].Id));
        insert as system web;
        Id leadId = web.Id;
        Lead saved = [SELECT Agent__c, Agent_Email__c FROM Lead WHERE Id=:leadId WITH SYSTEM_MODE];
        Assert.areEqual(partners[0].Id, saved.Agent__c, 'The website selection must still hydrate on intake.');
        Assert.areEqual(partners[0].PersonEmail.toLowerCase(), saved.Agent_Email__c.toLowerCase());
        Test.startTest();
        update as system new Lead(Id=leadId, Agent__c=partners[1].Id);
        update as system new Lead(Id=leadId, Company='Ordinary edit after reassignment');
        saved = [SELECT Agent__c, Agent_Email__c, Referral_Assignment_Sequence__c FROM Lead WHERE Id=:leadId WITH SYSTEM_MODE];
        Assert.areEqual(partners[1].Id, saved.Agent__c);
        Assert.areEqual(partners[1].PersonEmail.toLowerCase(), saved.Agent_Email__c.toLowerCase());
        Assert.areEqual(2, saved.Referral_Assignment_Sequence__c);
        String currentKey = leadId+':INITIAL_AGENT:A2:'+partners[1].Id;
        Assert.areEqual(1, [SELECT COUNT() FROM Vpcs_Notification_Email__c WHERE Notification_Event__r.Event_Key__c=:currentKey
            AND Status__c='Pending' WITH SYSTEM_MODE]);
        update as system new Lead(Id=leadId, Agent__c=null);
        update as system new Lead(Id=leadId, Company='Ordinary edit after clear');
        Test.stopTest();
        saved = [SELECT Agent__c, Agent_Email__c, WebFormAgentId__c, Referral_Assignment_Sequence__c FROM Lead WHERE Id=:leadId WITH SYSTEM_MODE];
        Assert.isNull(saved.Agent__c);
        Assert.isNull(saved.Agent_Email__c);
        Assert.areEqual(String.valueOf(partners[0].Id), saved.WebFormAgentId__c);
        Assert.areEqual(2, saved.Referral_Assignment_Sequence__c);
        Assert.areEqual(1, [SELECT COUNT() FROM Vpcs_Notification_Email__c WHERE Notification_Event__r.Event_Key__c=:currentKey
            AND Status__c='Canceled' WITH SYSTEM_MODE]);
    }

    @IsTest
    static void nativeIntroductionTemplateRendersTheReplacementAssignment() {
        configure();
        List<Account> partners = new List<Account>{agent('RenderOriginal', true), agent('RenderCurrent', true)};
        insert as system partners;
        Lead lead = referral();
        update as system new Lead(Id=lead.Id, Agent__c=partners[0].Id);
        update as system new Lead(Id=lead.Id, Agent__c=partners[1].Id);
        EmailTemplate intro = [SELECT Id FROM EmailTemplate
            WHERE DeveloperName='New_Lead_Alert_to_Assigned_Agent_V2' AND Folder.DeveloperName='Leads'
            WITH SYSTEM_MODE LIMIT 1];
        Test.startTest();
        Messaging.SingleEmailMessage rendered = Messaging.renderStoredEmailTemplate(
            intro.Id, null, lead.Id, Messaging.AttachmentRetrievalOption.NONE, false);
        Pattern portalLink = Pattern.compile('agentId=([a-zA-Z0-9]{15,18})&referralId=([a-zA-Z0-9]{15,18})&assignment=([0-9]+)');
        for (String body : new List<String>{rendered.getHtmlBody(), rendered.getPlainTextBody()}) {
            Assert.isNotNull(body, 'Both introduction formats must contain the actionable referral URL.');
            Matcher link = portalLink.matcher(body.replace('&amp;', '&'));
            Assert.isTrue(link.find(), 'Native rendering must merge all three offer URL fields.');
            Assert.areEqual(partners[1].Id, Id.valueOf(link.group(1)));
            Assert.areEqual(lead.Id, Id.valueOf(link.group(2)));
            Assert.areEqual('2', link.group(3));
        }
        Assert.areEqual(0, Limits.getEmailInvocations());
        Test.stopTest();
    }

    @IsTest
    static void inactiveWebsiteSelectionCannotCreateLeadOrNewOpportunityAssignment() {
        configure();
        Account inactive = agent('Delisted', false);
        insert as system inactive;
        Account lender = new Account(RecordTypeId=Account.SObjectType.getDescribe().getRecordTypeInfosByDeveloperName()
            .get('Person_Account_Lender').getRecordTypeId(), LastName='Listed lender', Active_on_Website__pc=true);
        insert as system lender;
        Lead web = new Lead(RecordTypeId=customerLeadType(), LastName='Website', Company='Synthetic',
            Destination_State__c='CO', LeadSource='Contact Agent', WebToLead__c=true, WebFormURL__c='https://example.test/contact-agent',
            Status='New:_Not_Contacted', Agent__c=inactive.Id);
        Database.SaveResult blocked = Database.insert(web, false);
        Assert.isFalse(blocked.isSuccess());
        Assert.isTrue(blocked.getErrors()[0].getMessage().contains('inactive on the website'));
        web.Agent__c = lender.Id;
        Assert.isFalse(Database.insert(web, false).isSuccess(), 'A listed Lender must not receive an Agent assignment.');
        Id typeId = Opportunity.SObjectType.getDescribe().getRecordTypeInfosByDeveloperName().get('Customer').getRecordTypeId();
        Opportunity deal = new Opportunity(RecordTypeId=typeId, Name='Synthetic Change', Destination_State__c='CO',
            CloseDate=Date.today().addDays(30), StageName='Tracking');
        insert as system deal;
        Assert.isFalse(Database.update(new Opportunity(Id=deal.Id, Agent__c=inactive.Id), false).isSuccess());
        Assert.areEqual(0, [SELECT COUNT() FROM Vpcs_Notification_Event__c WHERE Kind__c='INITIAL_AGENT' WITH SYSTEM_MODE]);
    }
    @IsTest
    static void conversionRetainsPriorAssignmentWhenAgentWasDelistedAfterAcceptance() {
        configure();
        Account assigned = agent('Converted', true);
        insert as system assigned;
        Lead lead = new Lead(RecordTypeId=customerLeadType(), LastName='Conversion', Company='Synthetic Conversion',
            Destination_State__c='CO', Status='New:_Attempted', Agent__c=assigned.Id,
            Referral_Offer_Response__c='AcceptLead', Referral_Held__c=true,
            Referral_Held_At__c=System.now(), Referral_Hold_Reason__c='Synthetic pause');
        insert as system lead;
        update as system new Account(Id=assigned.Id, Active_on_Website__pc=false);
        Database.LeadConvert request = new Database.LeadConvert();
        request.setLeadId(lead.Id);
        request.setOwnerId(UserInfo.getUserId());
        request.setConvertedStatus([SELECT ApiName FROM LeadStatus WHERE IsConverted=true WITH SYSTEM_MODE LIMIT 1].ApiName);
        Account customerAccount = new Account(Name='Synthetic conversion customer');
        insert as system customerAccount;
        Id customer = Opportunity.SObjectType.getDescribe().getRecordTypeInfosByDeveloperName().get('Customer').getRecordTypeId();
        Opportunity target = new Opportunity(AccountId=customerAccount.Id, RecordTypeId=customer, Name='Converted referral',
            StageName='Tracking', Destination_State__c='CO', CloseDate=Date.today().addDays(30));
        insert as system target;
        request.setAccountId(customerAccount.Id);
        request.setOpportunityId(target.Id);
        Test.startTest();
        Database.LeadConvertResult converted = Database.convertLead(request);
        Assert.isTrue(converted.isSuccess());
        Id dealId = converted.getOpportunityId();
        Assert.areEqual(target.Id, dealId);
        Opportunity deal = [SELECT Id, RecordTypeId FROM Opportunity WHERE Id=:dealId WITH SYSTEM_MODE];
        if (deal.RecordTypeId != customer) update as system new Opportunity(Id=dealId, RecordTypeId=customer, StageName='Tracking');
        deal = [SELECT Agent__c, Related_Agent_Email__c, Agent__r.Active_on_Website__pc, Referral_Validated_Agent_Id__c, Referral_Held__c, Referral_Hold_Reason__c FROM Opportunity WHERE Id=:dealId WITH SYSTEM_MODE];
        Assert.areEqual(assigned.Id, deal.Agent__c);
        Assert.areEqual(assigned.PersonEmail.toLowerCase(), deal.Related_Agent_Email__c.toLowerCase());
        Assert.isTrue(VpcsReferralAssignment.eligibleFollowup(deal));
        Assert.isTrue(deal.Referral_Held__c);
        Assert.areEqual('Synthetic pause', deal.Referral_Hold_Reason__c);
        update as system new Opportunity(Id=dealId, Next_Contact_Date__c=Date.today().addDays(2));
        Test.stopTest();
        update as system new Opportunity(Id=dealId, Referral_Held__c=false);
        VpcsNotificationEmail.Request alert = new VpcsNotificationEmail.Request();
        alert.recordId = String.valueOf(dealId);
        alert.actionName = 'Opportunity.Converted_Customer_with_Agent_Alert_to_Agent';
        alert.recipientRole = 'AGENT';
        alert.purpose = 'OPP_ALERT_Converted_Customer_with_Agent_Alert_to_Agent';
        VpcsNotificationEmail.enqueueRequests(new List<VpcsNotificationEmail.Request>{alert});
        String sourceId = String.valueOf(dealId), action = alert.actionName;
        Vpcs_Notification_Email__c notice = [SELECT Id FROM Vpcs_Notification_Email__c WHERE
            Notification_Event__r.Source_Record_Id__c=:sourceId AND Action_Name__c=:action
            AND Status__c='Pending' WITH SYSTEM_MODE LIMIT 1];
        Id job = '707000000000001AAA';
        VpcsRegionalDispatchControl.testBindings = new Map<String, Boolean>{'BETH'=>true, 'STEPHANIE'=>true};
        VpcsNotificationEmail.testOutcomes = new Map<Id,String>{notice.Id=>'Captured'};
        update as system new Vpcs_Notification_Email__c(Id=notice.Id, Status__c='Processing', Claim_Job_Id__c=String.valueOf(job));
        VpcsNotificationEmail.settle(job, new Set<Id>{notice.Id});
        Id noticeId = notice.Id;
        Assert.areEqual('Captured', [SELECT Status__c FROM Vpcs_Notification_Email__c WHERE Id=:noticeId WITH SYSTEM_MODE].Status__c);
    }

    @IsTest
    static void committedSmsClaimFinishesBeforeAcceptanceOrReassignment() {
        configure();
        List<Account> partners = new List<Account>{agent('Claimed',true), agent('Replacement',true)};
        insert as system partners;
        Lead lead = referral();
        Id leadId = lead.Id;
        update as system new Lead(Id=leadId, Agent__c=partners[0].Id);
        SMS_Message_Queue__c sms = [SELECT Id FROM SMS_Message_Queue__c WHERE Related_Lead__c=:leadId
            AND Notification_Event__r.Kind__c='INITIAL_AGENT' WITH SYSTEM_MODE LIMIT 1];
        update as system new SMS_Message_Queue__c(Id=sms.Id, Status__c='Processing', Claim_Job_Id__c='707000000000001AAA');
        Assert.areEqual('Sending', AgentPortalController.acceptLead(leadId, partners[0].Id, 1, leadId));
        Assert.areEqual('Sending', AgentPortalController.declineLead(leadId, partners[0].Id, 1, leadId));
        Database.SaveResult change = Database.update(new Lead(Id=leadId, Agent__c=partners[1].Id), false);
        Assert.isFalse(change.isSuccess());
        Assert.isTrue(change.getErrors()[0].getMessage().contains('being sent'));
        Assert.areEqual(0, [SELECT COUNT() FROM Form__c WHERE Lead__c=:leadId WITH SYSTEM_MODE]);
        update as system new SMS_Message_Queue__c(Id=sms.Id, Status__c='Sent');
        Assert.areEqual('AcceptLead', AgentPortalController.acceptLead(leadId, partners[0].Id, 1, leadId));
        Assert.areEqual('AcceptLead', AgentPortalController.acceptLead(leadId, partners[0].Id, 1, leadId));
        Assert.areEqual(1, [SELECT COUNT() FROM Form__c WHERE Lead__c=:leadId WITH SYSTEM_MODE]);
    }

    @IsTest
    static void inactiveLegacyFollowupsRequireEvidenceOfTheSameEligibleAssignment() {
        configure();
        Account historical = agent('Historical', true);
        insert as system historical;
        VpcsReferralPolicy.testEnabled = false;
        Lead legacy = new Lead(RecordTypeId=customerLeadType(), LastName='Legacy', Company='Synthetic',
            Destination_State__c='CO', Agent__c=historical.Id, Agent_Email__c='historical-review@example.test', Status='New:_Attempted');
        insert as system legacy;
        VpcsReferralPolicy.testEnabled = true;
        update as system new Account(Id=historical.Id, Active_on_Website__pc=false);
        Id leadId = legacy.Id;
        Lead old = [SELECT Agent__c, Agent__r.Active_on_Website__pc, Referral_Validated_Agent_Id__c
            FROM Lead WHERE Id=:leadId WITH SYSTEM_MODE];
        Assert.isFalse(VpcsReferralAssignment.eligibleFollowup(old));
        Database.SaveResult invalid = Database.update(new Lead(Id=leadId, Referral_Validated_Agent_Id__c=String.valueOf(historical.Id)), false);
        Assert.isFalse(invalid.isSuccess(), 'An unverified inactive assignment cannot self-attest.');
        update as system new Account(Id=historical.Id, Active_on_Website__pc=true);
        update as system new Lead(Id=leadId, Referral_Validated_Agent_Id__c=String.valueOf(historical.Id));
        update as system new Account(Id=historical.Id, Active_on_Website__pc=false);
        Lead verified = [SELECT Agent__c, Agent_Email__c, Agent__r.Active_on_Website__pc, Referral_Validated_Agent_Id__c
            FROM Lead WHERE Id=:leadId WITH SYSTEM_MODE];
        Assert.isTrue(VpcsReferralAssignment.eligibleFollowup(verified));
        Assert.areEqual('historical-review@example.test', verified.Agent_Email__c, 'Proof adoption preserves a historical recipient for review.');
        Assert.areEqual(0, [SELECT COUNT() FROM SMS_Message_Queue__c WHERE Related_Lead__c=:leadId WITH SYSTEM_MODE]);
    }

}
