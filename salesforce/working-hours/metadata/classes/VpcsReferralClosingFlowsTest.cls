@IsTest
private class VpcsReferralClosingFlowsTest {
    private static final Datetime OPENS = Datetime.newInstanceGmt(2026, 11, 29, 17, 0, 0);
    private static final Datetime CLOSED = OPENS.addHours(-1);
    private static final String TRACKING = 'Tracking';
    private static final String TRANSACTION_CLOSED = 'Transaction Closed';

    @IsTest
    static void closingFormsUpdateTheOpportunityAndQueueSeparateAdminNotices() {
        useClosedWindow();
        Opportunity source = newCustomerOpportunity('Closing forms');
        Date firstClose = Date.today().addDays(30);
        Date updatedClose = firstClose.addDays(2);
        Form__c info = new Form__c(
            RecordTypeId=formType('Closing_Info'), Opportunity__c=source.Id, Close_Date__c=firstClose,
            Commission__c=2.5, Sale_Price__c=240000, Property_Address__Street__s='100 Synthetic Test Way',
            Property_Address__City__s='Test City'
        );
        insert as system info;

        Opportunity afterInfo = businessState(source.Id);
        Assert.areEqual(TRACKING, afterInfo.StageName);
        Assert.areEqual(firstClose, afterInfo.Expected_Close_Date__c);
        Assert.areEqual(2.5, afterInfo.Closing_Commission__c);
        Assert.areEqual(240000, afterInfo.Sale_Price__c);
        Assert.isTrue(String.isNotBlank(afterInfo.Property_Address__c) &&
            afterInfo.Property_Address__c.contains('100 Synthetic Test Way'));
        Assert.isNotNull(afterInfo.Closing_Info_Request_Received_Timestamp__c);
        Assert.isNull(afterInfo.Closing_Disclosure_Received_At__c);
        List<Vpcs_Notification_Email__c> infoRows = outbox(source.Id);
        Assert.areEqual(1, infoRows.size());
        assertAdminIntent(infoRows[0], afterInfo, info.Id, 'FORM_CLOSING_INFO',
            'Form__c.New_Closing_Info_Form_Created_Alert');

        // The create-only Flow looks up links by the new Form Id. This DML exercises its no-file path.
        Form__c disclosure = new Form__c(
            RecordTypeId=formType('Closing_Disclosure'), Opportunity__c=source.Id, Close_Date__c=updatedClose,
            Commission__c=2.75, Sale_Price__c=250000
        );
        insert as system disclosure;

        Opportunity afterDisclosure = businessState(source.Id);
        Assert.areEqual(TRACKING, afterDisclosure.StageName);
        Assert.areEqual(updatedClose, afterDisclosure.Expected_Close_Date__c);
        Assert.areEqual(2.75, afterDisclosure.Closing_Commission__c);
        Assert.areEqual(250000, afterDisclosure.Sale_Price__c);
        Assert.areEqual(afterInfo.Property_Address__c, afterDisclosure.Property_Address__c);
        Assert.areEqual(afterInfo.Closing_Info_Request_Received_Timestamp__c,
            afterDisclosure.Closing_Info_Request_Received_Timestamp__c);
        Assert.isNotNull(afterDisclosure.Closing_Disclosure_Received_At__c);
        Set<Id> related = new Set<Id>{disclosure.Id, source.Id};
        Assert.areEqual(0, [
            SELECT COUNT() FROM ContentDocumentLink WHERE LinkedEntityId IN :related WITH SYSTEM_MODE
        ], 'A disclosure without a file does not create a document link.');

        List<Vpcs_Notification_Email__c> both = outbox(source.Id);
        Assert.areEqual(2, both.size());
        Map<String, Vpcs_Notification_Email__c> byKind = new Map<String, Vpcs_Notification_Email__c>();
        for (Vpcs_Notification_Email__c row : both) {
            byKind.put(row.Notification_Event__r.Kind__c, row);
        }
        Assert.areEqual(infoRows[0].Id, byKind.get('FORM_CLOSING_INFO')?.Id);
        assertAdminIntent(byKind.get('FORM_CLOSING_DISCLOSURE'), afterDisclosure, disclosure.Id,
            'FORM_CLOSING_DISCLOSURE', 'Form__c.New_Closing_Disclosure_Form_Created_Alert');
        Assert.areNotEqual(infoRows[0].Notification_Event__c, byKind.get('FORM_CLOSING_DISCLOSURE').Notification_Event__c);
        assertNoSms(source.Id);
    }

    @IsTest
    static void guestClosingFormsQueueForAnOpportunityHiddenBySharing() {
        useClosedWindow();
        Opportunity source = newCustomerOpportunity('Guest closing info');
        User guest = [SELECT Id FROM User WHERE UserType = 'Guest' AND IsActive = true WITH SYSTEM_MODE ORDER BY Id LIMIT 1];
        UserRecordAccess access = [
            SELECT RecordId, HasReadAccess FROM UserRecordAccess WHERE UserId = :guest.Id AND RecordId = :source.Id WITH SYSTEM_MODE
        ];
        Assert.isFalse(access.HasReadAccess, 'The site guest must have no direct read access to this Opportunity.');

        Form__c info = new Form__c(RecordTypeId=formType('Closing_Info'), Opportunity__c=source.Id,
            Close_Date__c=Date.today().addDays(30), Commission__c=2.5, Sale_Price__c=240000);
        Form__c disclosure = new Form__c(RecordTypeId=formType('Closing_Disclosure'), Opportunity__c=source.Id,
            Close_Date__c=Date.today().addDays(32), Commission__c=2.75, Sale_Price__c=250000);
        System.runAs(guest) {
            ClosingScreenSave screen = new ClosingScreenSave();
            screen.save(info);
            screen.save(disclosure);
        }

        Opportunity updated = businessState(source.Id);
        Assert.isNotNull(updated.Closing_Info_Request_Received_Timestamp__c);
        Assert.isNotNull(updated.Closing_Disclosure_Received_At__c);
        List<Vpcs_Notification_Email__c> notices = outbox(source.Id);
        Assert.areEqual(2, notices.size());
        Map<Id, Vpcs_Notification_Email__c> byForm = new Map<Id, Vpcs_Notification_Email__c>();
        for (Vpcs_Notification_Email__c notice : notices) {
            byForm.put(VpcsNotificationEvent.recordId(notice.Related_Record_Id__c), notice);
        }
        assertAdminIntent(byForm.get(info.Id), updated, info.Id, 'FORM_CLOSING_INFO',
            'Form__c.New_Closing_Info_Form_Created_Alert');
        assertAdminIntent(byForm.get(disclosure.Id), updated, disclosure.Id, 'FORM_CLOSING_DISCLOSURE',
            'Form__c.New_Closing_Disclosure_Form_Created_Alert');
    }

    // The public screen saves the Form in system mode without sharing, retaining the site's running user.
    private without sharing class ClosingScreenSave {
        public void save(Form__c form) {
            insert as system form;
        }
    }

    @IsTest
    static void opportunityStatusFormUpdatesStageAndCreatesLinkedNoteAndAdminIntent() {
        useClosedWindow();
        Opportunity source = newCustomerOpportunity('Status form');
        Form_Opp_Stage_Mapping__mdt mapping = adminStatusMapping();
        Form__c change = new Form__c(
            RecordTypeId=formType('Opp_Update'), Opportunity__c=source.Id,
            Opp_Stage__c=mapping.Source_Form_Opp_Stage__c, Comments__c='Synthetic status update'
        );
        insert as system change;

        Opportunity updated = [
            SELECT Id, StageName, Routing_Status_Sequence__c, Updated_by_Agent_Date__c
            FROM Opportunity WHERE Id = :source.Id WITH SYSTEM_MODE
        ];
        Assert.areEqual(mapping.Target_Opp_Stage__c, updated.StageName);
        Assert.areNotEqual(TRACKING, updated.StageName);
        Assert.isNotNull(updated.Updated_by_Agent_Date__c);
        List<ContentDocumentLink> links = [
            SELECT ContentDocumentId FROM ContentDocumentLink WHERE LinkedEntityId = :source.Id WITH SYSTEM_MODE
        ];
        Assert.areEqual(1, links.size(), 'The status Form must link its native enhanced note to the Opportunity.');
        List<ContentNote> notes = [
            SELECT Id, Content FROM ContentNote WHERE Id = :links[0].ContentDocumentId WITH SYSTEM_MODE
        ];
        Assert.areEqual(1, notes.size());
        Assert.isTrue(notes[0].Content.toString().contains('Synthetic status update'));

        List<Vpcs_Notification_Email__c> rows = outbox(source.Id);
        Assert.areEqual(1, rows.size());
        assertAdminIntent(rows[0], updated, change.Id, 'FORM_STATUS', 'EMAIL_SIMPLE');
        Map<String, Object> inputs = payload(rows[0]);
        assertTemplate(inputs);
        Assert.areEqual(true, inputs.get('resolveRegionalAdmin'));
        assertNoSms(source.Id);
    }

    @IsTest
    static void transactionClosedAdminSubflowUsesOnlyTheLatestPartnerFileOrNoAttachment() {
        useClosedWindow();
        Account withFileAgent = newAgent('Linked file');
        Account withoutFileAgent = newAgent('No file');
        Opportunity withFile = newCustomerOpportunity('Closed with file');
        Opportunity withoutFile = newCustomerOpportunity('Closed without file');
        update as system new List<Opportunity>{
            new Opportunity(Id=withFile.Id, Agent__c=withFileAgent.Id, StageName=TRANSACTION_CLOSED),
            new Opportunity(Id=withoutFile.Id, Agent__c=withoutFileAgent.Id, StageName=TRANSACTION_CLOSED)
        };

        ContentVersion first = new ContentVersion(
            Title='Synthetic closing document', PathOnClient='closing.txt', VersionData=Blob.valueOf('Synthetic v1'),
            FirstPublishLocationId=withFileAgent.Id
        );
        insert as system first;
        Id documentId = [
            SELECT ContentDocumentId FROM ContentVersion WHERE Id = :first.Id WITH SYSTEM_MODE
        ].ContentDocumentId;
        ContentVersion latest = new ContentVersion(
            Title='Synthetic closing document', PathOnClient='closing.txt', VersionData=Blob.valueOf('Synthetic v2'),
            ContentDocumentId=documentId
        );
        insert as system latest;
        Assert.areEqual(1, [
            SELECT COUNT() FROM ContentDocumentLink
            WHERE LinkedEntityId = :withFileAgent.Id AND ContentDocumentId = :documentId WITH SYSTEM_MODE
        ]);

        Set<Id> sources = new Set<Id>{withFile.Id, withoutFile.Id};
        Map<Id, Opportunity> closed = new Map<Id, Opportunity>([
            SELECT Id, StageName, Agent__c, Agent__r.Id, Routing_Status_Sequence__c
            FROM Opportunity WHERE Id IN :sources WITH SYSTEM_MODE
        ]);
        runClosedAdmin(closed.get(withFile.Id));
        runClosedAdmin(closed.get(withoutFile.Id));

        List<Vpcs_Notification_Email__c> withRows = outbox(withFile.Id);
        List<Vpcs_Notification_Email__c> withoutRows = outbox(withoutFile.Id);
        Assert.areEqual(1, withRows.size());
        Assert.areEqual(1, withoutRows.size());
        assertAdminIntent(withRows[0], closed.get(withFile.Id), withFile.Id, 'CLOSED_ADMIN', 'EMAIL_SIMPLE');
        assertAdminIntent(withoutRows[0], closed.get(withoutFile.Id), withoutFile.Id, 'CLOSED_ADMIN', 'EMAIL_SIMPLE');
        Map<String, Object> withInputs = payload(withRows[0]);
        Map<String, Object> withoutInputs = payload(withoutRows[0]);
        assertTemplate(withInputs);
        assertTemplate(withoutInputs);
        Assert.areEqual(withInputs.get('templateId'), withoutInputs.get('templateId'));
        Assert.areEqual(withInputs.get('recipientId'), withoutInputs.get('recipientId'));
        Assert.areEqual(new List<Object>{String.valueOf(latest.Id)}, (List<Object>)withInputs.get('attachmentIds'));
        Assert.isFalse(withoutInputs.containsKey('attachmentIds'));
        assertNoSms(withFile.Id);
        assertNoSms(withoutFile.Id);
    }

    private static void runClosedAdmin(Opportunity source) {
        Assert.areEqual(TRANSACTION_CLOSED, source.StageName);
        Flow.Interview.createInterview('sub_Opportunity_TXN_Closed_Send_Alert_to_Admin', new Map<String, Object>{
            'VAR_TriggeringOpportunity' => source, 'VAR_SendEmail' => true
        }).start();
    }

    private static Form_Opp_Stage_Mapping__mdt adminStatusMapping() {
        Set<String> openStages = new Set<String>{'Tracking 6+', 'Tracking 3-6', 'Tracking 1-2', 'Tracking <1', 'Under Contract'};
        Set<String> formValues = new Set<String>();
        for (Schema.PicklistEntry value : Form__c.Opp_Stage__c.getDescribe().getPicklistValues()) {
            if (value.isActive()) {
                formValues.add(value.getValue());
            }
        }
        for (Form_Opp_Stage_Mapping__mdt mapping : [
            SELECT Source_Form_Opp_Stage__c, Target_Opp_Stage__c, Action_On_Opp_Stage__c
            FROM Form_Opp_Stage_Mapping__mdt
            WHERE Send_Admin_Email_c__c = true AND Target_Opp_Stage__c IN :openStages
            WITH SYSTEM_MODE ORDER BY DeveloperName
        ]) {
            if (mapping.Action_On_Opp_Stage__c != 'Preserve_Current' && formValues.contains(mapping.Source_Form_Opp_Stage__c)) {
                return mapping;
            }
        }
        Assert.fail('Expected an active Opportunity status form mapping that changes the stage and notifies the admin.');
        return null;
    }

    private static Id formType(String developerName) {
        return Form__c.SObjectType.getDescribe().getRecordTypeInfosByDeveloperName().get(developerName).getRecordTypeId();
    }

    private static Opportunity newCustomerOpportunity(String label) {
        Id customer = Opportunity.SObjectType.getDescribe().getRecordTypeInfosByDeveloperName().get('Customer').getRecordTypeId();
        Opportunity row = new Opportunity(RecordTypeId=customer, Name='Synthetic quiet hours ' + label,
            StageName=TRACKING, OwnerId=UserInfo.getUserId(), Destination_State__c='CO', CloseDate=Date.today().addDays(60));
        insert as system row;
        return row;
    }

    private static Account newAgent(String suffix) {
        Id agent = Account.SObjectType.getDescribe().getRecordTypeInfosByDeveloperName().get('PersonAccountAgent').getRecordTypeId();
        Account row = new Account(RecordTypeId=agent, FirstName='Synthetic', Active_on_Website__pc=true, LastName='Quiet hours ' + suffix);
        insert as system row;
        return row;
    }

    private static Opportunity businessState(Id source) {
        return [
            SELECT Id, StageName, Routing_Status_Sequence__c, Expected_Close_Date__c, Closing_Commission__c, Sale_Price__c,
                Property_Address__c, Closing_Info_Request_Received_Timestamp__c, Closing_Disclosure_Received_At__c
            FROM Opportunity WHERE Id = :source WITH SYSTEM_MODE
        ];
    }

    private static List<Vpcs_Notification_Email__c> outbox(Id source) {
        String sourceText = String.valueOf(source);
        return [
            SELECT Id, Status__c, Original_Due_At__c, Next_Eligible_At__c, Claim_Job_Id__c, Captured_At__c, Released_At__c,
                Action_Name__c, Action_Record_Id__c, Related_Record_Id__c, Payload__c, Notification_Event__c,
                Notification_Event__r.Kind__c, Notification_Event__r.Source_Record_Id__c,
                Notification_Event__r.Recipient_Role__c, Notification_Event__r.Partner_Record_Id__c,
                Notification_Event__r.Expected_Status__c, Notification_Event__r.Status_Sequence__c,
                Notification_Event__r.Eligible_At__c, Notification_Event__r.First_Captured_At__c,
                Notification_Event__r.First_Released_At__c
            FROM Vpcs_Notification_Email__c WHERE Notification_Event__r.Source_Record_Id__c = :sourceText WITH SYSTEM_MODE
        ];
    }

    private static void assertAdminIntent(
        Vpcs_Notification_Email__c row, Opportunity source, Id context, String kind, String action
    ) {
        Assert.isNotNull(row);
        Vpcs_Notification_Event__c event = row.Notification_Event__r;
        Assert.areEqual(action, row.Action_Name__c);
        Assert.areEqual(source.Id, VpcsNotificationEvent.recordId(row.Action_Record_Id__c));
        Assert.areEqual(context, VpcsNotificationEvent.recordId(row.Related_Record_Id__c));
        Assert.areEqual(source.Id, VpcsNotificationEvent.recordId(event.Source_Record_Id__c));
        Assert.areEqual(kind, event.Kind__c);
        Assert.areEqual('ADMIN', event.Recipient_Role__c);
        Assert.isNull(event.Partner_Record_Id__c);
        Assert.areEqual(source.StageName, event.Expected_Status__c);
        Assert.areEqual(VpcsRegionalStatusSequence.value(source.Routing_Status_Sequence__c), event.Status_Sequence__c);
        Assert.areEqual('Pending', row.Status__c);
        Assert.areEqual(CLOSED, row.Original_Due_At__c);
        Assert.areEqual(CLOSED, row.Next_Eligible_At__c);
        Assert.areEqual(CLOSED, event.Eligible_At__c);
        Assert.isNull(row.Claim_Job_Id__c);
        Assert.isNull(row.Captured_At__c);
        Assert.isNull(row.Released_At__c);
        Assert.isNull(event.First_Captured_At__c);
        Assert.isNull(event.First_Released_At__c);
    }

    private static Map<String, Object> payload(Vpcs_Notification_Email__c row) {
        return (Map<String, Object>)JSON.deserializeUntyped(row.Payload__c);
    }

    private static void assertTemplate(Map<String, Object> inputs) {
        Assert.areEqual(true, inputs.get('useEmailTemplate'));
        String templateId = (String)inputs.get('templateId');
        Assert.isTrue(templateId != null && templateId.startsWith('00X'));
    }

    private static void assertNoSms(Id source) {
        Assert.areEqual(0, [
            SELECT COUNT() FROM SMS_Message_Queue__c WHERE Related_Opportunity__c = :source WITH SYSTEM_MODE
        ]);
    }

    private static void useClosedWindow() {
        VpcsReferralPolicy.testEnabled = true;
        VpcsReferralHours.useTestCalendar = true;
        VpcsReferralHours.testNow = CLOSED;
        VpcsReferralHours.testCalendar = new ClosedWindow();
        VpcsNotificationEmail.suppressWake = true;
        VpcsCustomerRouting.testBindings = new Map<String, VpcsCustomerRouting.Binding>{
            'BETH' => new VpcsCustomerRouting.Binding(UserInfo.getUserId(), '+17195550101',
                'synthetic-admin@example.test', null)
        };
    }

    private class ClosedWindow implements VpcsReferralHours.Calendar {
        public Boolean isWithin(Datetime at) {
            return at >= OPENS && at < OPENS.addHours(8);
        }
        public Datetime nextOpening(Datetime at) {
            return OPENS;
        }
        public Datetime addWorking(Datetime at, Long durationMs) {
            return Datetime.newInstance(at.getTime() + durationMs);
        }
        public Long workingBetween(Datetime fromTime, Datetime toTime) {
            return toTime.getTime() - fromTime.getTime();
        }
    }
}
