@IsTest
private class VpcsReferralDeliveryPolicyTest {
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

    private static Lead read(Id id) {
        return [SELECT Agent__c, Referral_Delivery_Policy__c, Referral_Assignment_Sequence__c, Destination_State__c,
            Status, Referral_Initial_Handoff_At__c FROM Lead WHERE Id=:id WITH SYSTEM_MODE];
    }

    @IsTest
    static void firstAssignmentAfterSwitchUsesItsOwnPolicyAcrossSubsequentSwitches() {
        configure();
        VpcsReferralDeliveryPolicy.testPacificAdmission = false;
        List<Account> partners = new List<Account>{agent('First',true), agent('Second',true)};
        insert as system partners;
        Datetime early = Datetime.newInstanceGmt(2026,12,10,14,0,0);
        VpcsReferralHours.testNow = early;
        Lead waiting = referral(), issued = referral();
        update as system new Lead(Id=issued.Id,Agent__c=partners[0].Id);
        Assert.areEqual('Destination', read(issued.Id).Referral_Delivery_Policy__c);
        Assert.areEqual(null, read(waiting.Id).Referral_Delivery_Policy__c);
        VpcsReferralDeliveryPolicy.testPacificAdmission = true;
        update as system new Lead(Id=waiting.Id,Agent__c=partners[0].Id);
        Lead legacy = read(waiting.Id);
        Assert.areEqual('Pacific',legacy.Referral_Delivery_Policy__c);
        Datetime pacificOpening=Datetime.newInstanceGmt(2026,12,10,17,0,0);
        Assert.areEqual(pacificOpening,[SELECT Eligible_At__c FROM SMS_Message_Queue__c WHERE Related_Lead__c=:waiting.Id LIMIT 1].Eligible_At__c);
        String waitingId=String.valueOf(waiting.Id), issuedId=String.valueOf(issued.Id);
        Assert.areEqual(pacificOpening,[SELECT Next_Eligible_At__c FROM Vpcs_Notification_Email__c
            WHERE Notification_Event__r.Source_Record_Id__c=:waitingId AND Notification_Event__r.Kind__c='INITIAL_AGENT' LIMIT 1].Next_Eligible_At__c);
        Assert.areEqual(early,[SELECT Next_Eligible_At__c FROM Vpcs_Notification_Email__c
            WHERE Notification_Event__r.Source_Record_Id__c=:issuedId AND Notification_Event__r.Kind__c='INITIAL_AGENT' LIMIT 1].Next_Eligible_At__c);
        Assert.areEqual('New:_Not_Contacted',legacy.Status);
        Assert.areEqual(1,[SELECT COUNT() FROM SMS_Message_Queue__c WHERE Related_Lead__c=:waiting.Id
            AND Notification_Event__r.Referral_Delivery_Policy__c='Pacific']);
        update as system new Lead(Id=issued.Id,Agent__c=partners[1].Id);
        VpcsReferralDeliveryPolicy.testPacificAdmission = false;
        update as system new Lead(Id=issued.Id,Agent__c=partners[0].Id);
        update as system new Lead(Id=waiting.Id,Agent__c=partners[1].Id,Referral_Delivery_Policy__c='Destination');
        Assert.areEqual('Pacific',read(waiting.Id).Referral_Delivery_Policy__c);
        Assert.areEqual(2,read(waiting.Id).Referral_Assignment_Sequence__c);
        Assert.areEqual('Destination',read(issued.Id).Referral_Delivery_Policy__c);
        Assert.areEqual('Superseded',AgentPortalController.getOfferStatus(issued.Id,partners[0].Id,1));
        Assert.areEqual('Pending',AgentPortalController.getOfferStatus(issued.Id,partners[0].Id,3));
        Datetime winter = Datetime.newInstanceGmt(2026,12,10,14,0,0);
        Assert.isFalse(VpcsReferralDeliveryPolicy.calendar(legacy,null).isWithin(winter));
        Assert.isTrue(VpcsReferralDeliveryPolicy.calendar(read(issued.Id),null).isWithin(winter));
        Assert.isFalse(VpcsReferralDeliveryPolicy.emailOpen(true,winter));
        Assert.isTrue(VpcsReferralDeliveryPolicy.emailOpen(false,winter));
    }

    @IsTest
    static void administrativeHistoryDoesNotChooseTheFirstPartnerPolicy() {
        configure();
        VpcsReferralDeliveryPolicy.testPacificAdmission = true;
        Lead held = referral();
        VpcsNotificationEvent.register(new List<Vpcs_Notification_Event__c>{
            VpcsNotificationEvent.event(held.Id, null, 'ROUTING_EXCEPTION', 'ADMIN', 'Prospect', null, System.now())
        });
        Account partner=agent('Inherited',true);
        insert as system partner;
        update as system new Lead(Id=held.Id,Agent__c=partner.Id);
        Assert.areEqual('Pacific',read(held.Id).Referral_Delivery_Policy__c);
        String sourceId = String.valueOf(held.Id);
        Vpcs_Notification_Event__c admin = [SELECT Referral_Delivery_Policy__c FROM Vpcs_Notification_Event__c
            WHERE Source_Record_Id__c=:sourceId AND Kind__c='ROUTING_EXCEPTION' LIMIT 1];
        Assert.isFalse(VpcsReferralDeliveryPolicy.pacificEvent(admin));
        Assert.areEqual(1,[SELECT COUNT() FROM SMS_Message_Queue__c WHERE Related_Lead__c=:held.Id
            AND Notification_Event__r.Referral_Delivery_Policy__c='Pacific']);
    }

    @IsTest
    static void conversionWithoutAnOfferWaitsForTheFirstOpportunityAssignment() {
        configure();
        VpcsReferralDeliveryPolicy.testPacificAdmission = false;
        Lead unassigned = referral();
        Account customer = new Account(Name='Policy carryover customer');
        Account partner = agent('Later', true);
        insert as system new List<Account>{customer,partner};
        Id customerType = Opportunity.SObjectType.getDescribe().getRecordTypeInfosByDeveloperName().get('Customer').getRecordTypeId();
        Opportunity deal = new Opportunity(AccountId=customer.Id, RecordTypeId=customerType, Name='Future assignment',
            StageName='Tracking', Destination_State__c='CO', CloseDate=Date.today().addDays(10));
        insert as system deal;
        Database.LeadConvert conversion = new Database.LeadConvert();
        conversion.setLeadId(unassigned.Id);
        conversion.setAccountId(customer.Id);
        conversion.setOpportunityId(deal.Id);
        conversion.setOwnerId(UserInfo.getUserId());
        conversion.setConvertedStatus([SELECT ApiName FROM LeadStatus WHERE IsConverted=true WITH SYSTEM_MODE LIMIT 1].ApiName);
        Assert.isTrue(Database.convertLead(conversion).isSuccess());
        Assert.isNull([SELECT Referral_Delivery_Policy__c FROM Opportunity WHERE Id=:deal.Id].Referral_Delivery_Policy__c);
        VpcsReferralDeliveryPolicy.testPacificAdmission = true;
        update as system new Opportunity(Id=deal.Id,Agent__c=partner.Id);
        Assert.areEqual('Pacific',[SELECT Referral_Delivery_Policy__c FROM Opportunity WHERE Id=:deal.Id].Referral_Delivery_Policy__c);
    }

    @IsTest
    static void attachingAnotherChannelKeepsFirstEventPolicyAndDue() {
        configure();
        Lead source=referral();
        Datetime due=Datetime.newInstanceGmt(2026,12,10,14,0,0);
        Vpcs_Notification_Event__c existing=VpcsNotificationEvent.event(source.Id,null,'ORIGINAL_ADMIN','ADMIN','Prospect',null,due);
        existing.Referral_Delivery_Policy__c='Destination';
        VpcsNotificationEvent.register(new List<Vpcs_Notification_Event__c>{existing});
        Vpcs_Notification_Event__c retry=VpcsNotificationEvent.event(source.Id,null,'ORIGINAL_ADMIN','ADMIN','Prospect',null,due);
        retry.Referral_Delivery_Policy__c='Pacific';
        VpcsNotificationEvent.register(new List<Vpcs_Notification_Event__c>{retry});
        Assert.areEqual('Destination',retry.Referral_Delivery_Policy__c);
        Assert.areEqual(1,[SELECT COUNT() FROM Vpcs_Notification_Event__c WHERE Event_Key__c=:retry.Event_Key__c]);
    }

    @IsTest
    static void pacificDashboardPausesBothChannelsAtClosing() {
        Datetime close=Datetime.newInstanceGmt(2026,12,11,1,0,0), nextOpen=close.addHours(16);
        Lead record=new Lead(Referral_Delivery_Policy__c='Pacific',Referral_Clock_Due_At__c=close,Referral_Initial_Handoff_At__c=close.addHours(-1));
        VpcsReferralPortalStatus dashboard=VpcsReferralPortalStatus.forLead(record,VpcsReferralHours.current(),close,null,true);
        Assert.areEqual('Paused',dashboard.status);
        Assert.areEqual(nextOpen,dashboard.nextAt);
        record.Referral_Initial_Handoff_At__c=null;
        VpcsReferralNotificationEvidence.PendingChannels channels=new VpcsReferralNotificationEvidence.PendingChannels();
        channels.emailAt=close.addMinutes(-1);
        dashboard=VpcsReferralPortalStatus.forLead(record,VpcsReferralHours.current(),close.addHours(2),channels,true);
        Assert.areEqual('Queued',dashboard.status);
        Assert.areEqual(nextOpen,dashboard.nextAt);
    }

    @IsTest
    static void earlierPartnerOfferOnAnUnassignedLeadStaysOnItsOriginalPolicy() {
        configure();
        VpcsReferralDeliveryPolicy.testPacificAdmission = true;
        Lead awaiting=referral();
        Account partner=agent('PreviousPartner',true);
        insert as system partner;
        Vpcs_Notification_Event__c earlier=VpcsNotificationEvent.event(awaiting.Id,partner.Id,'INITIAL_AGENT','AGENT','New:_Not_Contacted',null,System.now());
        Map<String,Id> keys=VpcsNotificationEvent.register(new List<Vpcs_Notification_Event__c>{earlier});
        insert as system new Vpcs_Notification_Email__c(Delivery_Key__c=earlier.Event_Key__c+':old',
            Notification_Event__c=keys.get(earlier.Event_Key__c),Action_Name__c='Lead.New_Lead_Alert_to_Agent_V2',
            Action_Record_Id__c=awaiting.Id,Status__c='Accepted',Released_At__c=System.now());
        update as system new Lead(Id=awaiting.Id,Agent__c=partner.Id);
        Assert.areEqual('Destination',read(awaiting.Id).Referral_Delivery_Policy__c);
    }

    @IsTest
    static void runtimeReadsOnlyTheSeparateAdmissionRecord() {
        Vpcs_Referral_Policy__mdt rule = Vpcs_Referral_Policy__mdt.getInstance('Rollback_Admission');
        Assert.areEqual(rule?.Use_Pacific_For_New_Work__c == true,VpcsReferralDeliveryPolicy.admittingPacific());
    }
}
