@IsTest
private class VpcsRegionalRoutingExceptionsTest {
    private static final String SETUP_SUBJECT = 'Regional routing exception: Routing setup';
    private static final String SMS_SUBJECT = 'Regional routing exception: SMS review';
    private static final String TEST_INBOX = 'tech@veteranpcs.com';

    private static void bind(String email) {
        Id owner = UserInfo.getUserId();
        VpcsCustomerRouting.testBindings = new Map<String, VpcsCustomerRouting.Binding>{
            'BETH' => new VpcsCustomerRouting.Binding(owner, '+17192495359', email, null),
            'STEPHANIE' => new VpcsCustomerRouting.Binding(owner, '+17192494757', email, null)
        };
    }

    private static Lead customer(String state) {
        Id typeId = Lead.SObjectType.getDescribe().getRecordTypeInfosByDeveloperName()
            .get('Customer').getRecordTypeId();
        return new Lead(RecordTypeId = typeId, LastName = 'Synthetic Routing Exception',
            Company = 'Synthetic CRM Fixture', Status = 'Prospect', Destination_State__c = state, WebToLead__c = false);
    }

    private static List<Task> openTasks(Set<Id> customerIds) {
        Set<String> subjects = new Set<String>{SETUP_SUBJECT, SMS_SUBJECT};
        return [
            SELECT Id, OwnerId, WhoId, Subject, Description FROM Task
            WHERE WhoId IN :customerIds AND IsClosed = false AND Subject IN :subjects
            WITH SYSTEM_MODE ORDER BY Subject, Id
        ];
    }

    @IsTest
    static void groupsSetupReasonsAndCustomersInOneAdminSummary() {
        VpcsReferralPolicy.testEnabled = false;
        bind(TEST_INBOX);
        Lead unknown = customer(null);
        Lead known = customer('TX');
        insert as system new List<Lead>{unknown, known};
        VpcsCustomerRouting.Route triageRoute = VpcsCustomerRouting.forLead(unknown);
        VpcsCustomerRouting.Route knownRoute = VpcsCustomerRouting.forLead(known);

        Integer beforeEmails = Limits.getEmailInvocations();
        VpcsRegionalRoutingExceptions.report(new List<VpcsRegionalRoutingExceptions.Issue>{
            new VpcsRegionalRoutingExceptions.Issue(unknown.Id, triageRoute,
                VpcsRegionalRoutingExceptions.Reason.UNKNOWN_DESTINATION),
            new VpcsRegionalRoutingExceptions.Issue(unknown.Id, triageRoute,
                VpcsRegionalRoutingExceptions.Reason.MISSING_AGENT),
            new VpcsRegionalRoutingExceptions.Issue(unknown.Id, triageRoute,
                VpcsRegionalRoutingExceptions.Reason.MISSING_AGENT),
            new VpcsRegionalRoutingExceptions.Issue(known.Id, knownRoute,
                VpcsRegionalRoutingExceptions.Reason.MISSING_LENDER_PHONE)
        });

        List<Task> tasks = openTasks(new Set<Id>{unknown.Id, known.Id});
        System.assertEquals(2, tasks.size(), JSON.serialize(VpcsRegionalRoutingExceptions.testWarnings));
        for (Task task : tasks) {
            System.assertEquals(SETUP_SUBJECT, task.Subject);
            System.assertEquals(UserInfo.getUserId(), task.OwnerId);
            if (task.WhoId == unknown.Id) {
                System.assertEquals('Confirm the assigned agent.\nConfirm the destination state.', task.Description);
            } else {
                System.assertEquals('Confirm the lender SMS phone number.', task.Description);
            }
        }
        System.assertEquals(1, Limits.getEmailInvocations() - beforeEmails);
        System.assertEquals(1, VpcsRegionalRoutingExceptions.testSummaries.size());
        System.assertEquals(2, VpcsRegionalRoutingExceptions.testSummaries.get(TEST_INBOX).size());
    }

    @IsTest
    static void reusesOpenTaskWhenRepeatedAndKeepsSeparateSmsReview() {
        VpcsReferralPolicy.testEnabled = false;
        bind(TEST_INBOX);
        Lead lead = customer('NC');
        insert as system lead;
        VpcsCustomerRouting.Route route = VpcsCustomerRouting.forLead(lead);
        VpcsRegionalRoutingExceptions.Issue setup = new VpcsRegionalRoutingExceptions.Issue(lead.Id, route,
            VpcsRegionalRoutingExceptions.Reason.MISSING_SENDER);
        List<VpcsRegionalRoutingExceptions.Issue> setupOnly = new List<VpcsRegionalRoutingExceptions.Issue>{setup};
        VpcsRegionalRoutingExceptions.report(setupOnly);
        Task original = openTasks(new Set<Id>{lead.Id})[0];
        original.Description += '\nOperator note.';
        update as system original;

        VpcsRegionalRoutingExceptions.Issue portal = new VpcsRegionalRoutingExceptions.Issue(lead.Id, route,
            VpcsRegionalRoutingExceptions.Reason.MISSING_PORTAL);
        VpcsRegionalRoutingExceptions.Issue sms = new VpcsRegionalRoutingExceptions.Issue(lead.Id, route,
            VpcsRegionalRoutingExceptions.Reason.UNCERTAIN_SMS_OUTCOME);
        List<VpcsRegionalRoutingExceptions.Issue> current = new List<VpcsRegionalRoutingExceptions.Issue>{
            setup, portal, sms
        };
        VpcsRegionalRoutingExceptions.report(current);
        List<Task> tasks = openTasks(new Set<Id>{lead.Id});
        System.assertEquals(2, tasks.size());
        System.assertEquals(original.Id, tasks[0].Id);
        System.assertEquals('Verify the regional SMS sender configuration.\nOperator note.\n' +
            'Verify the regional portal link configuration.', tasks[0].Description);
        System.assertEquals(SMS_SUBJECT, tasks[1].Subject);
        System.assert(tasks[1].Description.contains('Confirm whether the previous SMS was delivered'));

        Integer beforeEmails = Limits.getEmailInvocations();
        VpcsRegionalRoutingExceptions.report(current);
        System.assertEquals(2, openTasks(new Set<Id>{lead.Id}).size());
        System.assertEquals(beforeEmails, Limits.getEmailInvocations());
        System.assert(VpcsRegionalRoutingExceptions.testSummaries.isEmpty());
    }

    @IsTest
    static void unboundOwnerLogsExceptionWithoutMisrouting() {
        VpcsReferralPolicy.testEnabled = false;
        VpcsCustomerRouting.testBindings = new Map<String, VpcsCustomerRouting.Binding>();
        Lead lead = customer('AZ');
        insert as system lead;
        VpcsRegionalRoutingExceptions.report(new List<VpcsRegionalRoutingExceptions.Issue>{
            new VpcsRegionalRoutingExceptions.Issue(lead.Id, VpcsCustomerRouting.forLead(lead),
                VpcsRegionalRoutingExceptions.Reason.MISSING_ROUTING_BINDING)
        });
        System.assert(openTasks(new Set<Id>{lead.Id}).isEmpty());
        System.assert(VpcsRegionalRoutingExceptions.testSummaries.isEmpty());
        System.assertEquals(1, VpcsRegionalRoutingExceptions.testWarnings.get(
            'missing-regional-owner-MISSING_ROUTING_BINDING'));
    }

    @IsTest
    static void repeatedRoutingChangesQueueTheCurrentOwnerOncePerSavedTransfer() {
        Id beth = UserInfo.getUserId();
        User stephanie = new User(Alias='vwhroute', LastName='Synthetic Routing Recipient',
            Email='routing.transfer@example.test',
            Username=UserInfo.getOrganizationId()+'.'+System.now().getTime()+'.routing.transfer@example.test',
            ProfileId=UserInfo.getProfileId(), TimeZoneSidKey='America/Los_Angeles', LocaleSidKey='en_US',
            EmailEncodingKey='UTF-8', LanguageLocaleKey='en_US');
        insert as system stephanie;

        System.runAs(new User(Id=beth)) {
            VpcsReferralPolicy.testEnabled = true;
            VpcsNotificationEmail.suppressWake = true;
            VpcsCustomerRouting.testBindings = new Map<String, VpcsCustomerRouting.Binding>{
                'BETH' => new VpcsCustomerRouting.Binding(beth, '+17192495359', TEST_INBOX, null),
                'STEPHANIE' => new VpcsCustomerRouting.Binding(stephanie.Id, '+17192494757', TEST_INBOX, null)
            };
            Lead lead = customer('CO');
            insert as system lead;
            List<VpcsRegionalRoutingExceptions.Issue> issue = new List<VpcsRegionalRoutingExceptions.Issue>{
                new VpcsRegionalRoutingExceptions.Issue(lead.Id, null, VpcsRegionalRoutingExceptions.Reason.MISSING_PORTAL)
            };
            VpcsRegionalRoutingExceptions.report(issue);
            Task task = openTasks(new Set<Id>{lead.Id})[0];
            String relatedId = String.valueOf(task.Id);
            Assert.areEqual(beth, task.OwnerId);
            Assert.areEqual(1, noticeCount(relatedId));
            VpcsRegionalRoutingExceptions.report(issue);
            Assert.areEqual(1, noticeCount(relatedId));

            Integer expected = 1;
            for (String state : new List<String>{'FL', 'CO', 'FL'}) {
                update as system new Lead(Id=lead.Id, Destination_State__c=state);
                VpcsRegionalRoutingExceptions.report(issue);
                expected++;
                List<Task> tasks = openTasks(new Set<Id>{lead.Id});
                Assert.areEqual(1, tasks.size());
                Assert.areEqual(task.Id, tasks[0].Id);
                Assert.areEqual(state == 'FL' ? stephanie.Id : beth, tasks[0].OwnerId);
                Assert.areEqual(expected, noticeCount(relatedId));
                VpcsRegionalRoutingExceptions.report(issue);
                Assert.areEqual(expected, noticeCount(relatedId));
            }
            Set<String> events = new Set<String>();
            Integer canceled = 0;
            Integer pending = 0;
            Map<String, Integer> byAudience = new Map<String, Integer>{'BETH'=>0, 'STEPHANIE'=>0};
            for (Vpcs_Notification_Email__c notice : [
                SELECT Status__c, Summary_Group__c, Notification_Event__r.Event_Key__c FROM Vpcs_Notification_Email__c
                WHERE Related_Record_Id__c=:relatedId WITH SYSTEM_MODE
            ]) {
                events.add(notice.Notification_Event__r.Event_Key__c);
                String audience = notice.Summary_Group__c.substringAfterLast(':');
                byAudience.put(audience, byAudience.get(audience)+1);
                if (notice.Status__c == 'Canceled') canceled++;
                if (notice.Status__c == 'Pending') {
                    pending++;
                    Assert.areEqual('STEPHANIE', audience);
                }
            }
            Assert.areEqual(4, events.size());
            Assert.areEqual(new Map<String, Integer>{'BETH'=>2, 'STEPHANIE'=>2}, byAudience);
            Assert.areEqual(3, canceled);
            Assert.areEqual(1, pending);
        }
    }

    @IsTest
    static void summaryEnrollmentFailurePreservesTaskAndRollsBackPartialOutbox() {
        VpcsReferralPolicy.testEnabled = true;
        VpcsNotificationEmail.suppressWake = true;
        bind(TEST_INBOX);
        Lead lead = customer('CO');
        insert as system lead;
        VpcsRegionalRoutingExceptions.report(new List<VpcsRegionalRoutingExceptions.Issue>{
            new VpcsRegionalRoutingExceptions.Issue(lead.Id, null,
                VpcsRegionalRoutingExceptions.Reason.MISSING_SENDER, true)
        });
        Set<Id> leadIds = new Set<Id>{lead.Id};
        Task task = openTasks(leadIds)[0];
        String relatedId = String.valueOf(task.Id);
        String sourceId = String.valueOf(lead.Id);
        Map<String, Vpcs_Notification_Email__c> original = summariesByAudience(relatedId);
        Assert.areEqual(2, original.size());
        Id priorAccepted = original.get('BETH').Id;
        Id priorPending = original.get('SHARED').Id;
        update as system new Vpcs_Notification_Email__c(Id=priorAccepted, Status__c='Accepted', Released_At__c=System.now());
        task.Description += '\nOperator note.';
        update as system task;

        List<VpcsRegionalRoutingExceptions.Issue> later = new List<VpcsRegionalRoutingExceptions.Issue>{
            new VpcsRegionalRoutingExceptions.Issue(lead.Id, null, VpcsRegionalRoutingExceptions.Reason.MISSING_PORTAL)
        };
        Integer emailCalls = Limits.getEmailInvocations();
        VpcsRegionalRoutingExceptions.testFailAfterNoticeWrites = true;
        VpcsRegionalRoutingExceptions.report(later);
        VpcsRegionalRoutingExceptions.testFailAfterNoticeWrites = false;

        List<Task> marked = openTasks(leadIds);
        Assert.areEqual(1, marked.size());
        Assert.areEqual(task.Id, marked[0].Id);
        String description = 'Verify the regional SMS sender configuration.\nOperator note.\n' +
            'Verify the regional portal link configuration.';
        Assert.areEqual(description + '\n' + VpcsRegionalRoutingExceptions.NOTICE_SHARED_REVIEW, marked[0].Description);
        Assert.areEqual(1, VpcsRegionalRoutingExceptions.testWarnings.get('routing-summary-enrollment-failed'));
        Assert.areEqual(2, noticeCount(relatedId));
        Assert.areEqual(1, routingEventCount(sourceId));
        Set<Id> previousIds = new Set<Id>{priorAccepted, priorPending};
        Map<Id, Vpcs_Notification_Email__c> previous = new Map<Id, Vpcs_Notification_Email__c>([
            SELECT Status__c FROM Vpcs_Notification_Email__c WHERE Id IN :previousIds
            WITH SYSTEM_MODE
        ]);
        Assert.areEqual('Accepted', previous.get(priorAccepted).Status__c);
        Assert.areEqual('Pending', previous.get(priorPending).Status__c);

        VpcsRegionalRoutingExceptions.report(later);
        Assert.areEqual(description, openTasks(leadIds)[0].Description);
        Assert.areEqual(4, noticeCount(relatedId));
        Assert.areEqual(2, routingEventCount(sourceId));
        Set<Id> newPending = new Set<Id>();
        for (Vpcs_Notification_Email__c row : [
            SELECT Status__c, Summary_Group__c FROM Vpcs_Notification_Email__c
            WHERE Related_Record_Id__c=:relatedId WITH SYSTEM_MODE
        ]) {
            if (row.Id == priorAccepted) Assert.areEqual('Accepted', row.Status__c);
            else if (row.Id == priorPending) Assert.areEqual('Canceled', row.Status__c);
            else if (row.Status__c == 'Pending') newPending.add(row.Id);
        }
        Assert.areEqual(2, newPending.size());
        VpcsRegionalRoutingExceptions.report(later);
        Assert.areEqual(4, noticeCount(relatedId));
        Assert.areEqual(2, routingEventCount(sourceId));
        Assert.areEqual(emailCalls, Limits.getEmailInvocations());
    }

    private static Map<String, Vpcs_Notification_Email__c> summariesByAudience(String relatedId) {
        Map<String, Vpcs_Notification_Email__c> audiences = new Map<String, Vpcs_Notification_Email__c>();
        for (Vpcs_Notification_Email__c row : [
            SELECT Summary_Group__c FROM Vpcs_Notification_Email__c
            WHERE Related_Record_Id__c=:relatedId WITH SYSTEM_MODE
        ]) audiences.put(row.Summary_Group__c.substringAfterLast(':'), row);
        return audiences;
    }

    private static Integer routingEventCount(String sourceId) {
        return [SELECT COUNT() FROM Vpcs_Notification_Event__c
            WHERE Source_Record_Id__c=:sourceId AND Kind__c='ROUTING_EXCEPTION' WITH SYSTEM_MODE];
    }

    private static Integer noticeCount(String relatedId) {
        return [SELECT COUNT() FROM Vpcs_Notification_Email__c WHERE Related_Record_Id__c=:relatedId WITH SYSTEM_MODE];
    }
}
