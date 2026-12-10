/** Governed Apex producers; native Flow email actions retain their templates in the dispatcher. */
public without sharing class VpcsReferralProducers {
    @TestVisible private static Messaging.SingleEmailMessage testRenderedEmail;
    public static void reminders(List<Lead> records) {
        if (records.isEmpty()) return;
        Datetime now = VpcsReferralHours.now();
        List<VpcsNotificationEmail.Request> emails = new List<VpcsNotificationEmail.Request>();
        List<SMS_Message_Queue__c> sms = new List<SMS_Message_Queue__c>();
        List<VpcsRegionalRoutingExceptions.Issue> issues = new List<VpcsRegionalRoutingExceptions.Issue>();
        Set<String> initialKeys = new Set<String>();
        for (Lead lead : records) {
            initialKeys.add(lead.Id + ':' + VpcsReferralAssignment.token('INITIAL_AGENT', lead) + ':' + lead.Agent__c);
        }
        Set<String> rejected = VpcsReferralSms.rejectedInitials(initialKeys);
        for (Lead lead : records) {
            if (!VpcsCustomerRouting.isOpenCustomer(lead) || VpcsCustomerRouting.isSpam(lead) ||
                lead.Status != 'New:_Not_Contacted' || String.isNotBlank(lead.Referral_Offer_Response__c) || !VpcsReferralClock.hasDueClock(lead, now) ||
                !VpcsReferralDeliveryPolicy.emailOpen(VpcsReferralDeliveryPolicy.pacific(lead, null), now)) continue;
            VpcsCustomerRouting.Route route = VpcsCustomerRouting.forLead(lead);
            if (!VpcsReferralAssignment.eligibleFollowup(lead)) {
                issues.add(new VpcsRegionalRoutingExceptions.Issue(lead.Id, route, VpcsRegionalRoutingExceptions.Reason.UNVERIFIED_AGENT_ASSIGNMENT));
                continue;
            }
            String portal = VpcsReferralAssignment.portalLink(lead, route.portalLink(lead.Agent__c));
            String token = VpcsReferralAssignment.token('PORTAL_REMINDER:' + (VpcsReferralClock.reminderCount(lead) + 1), lead);
            if (portal != null && !String.isBlank(lead.Agent_Email__c)) {
                VpcsNotificationEmail.Request email = request(lead.Id, 'PORTAL_REMINDER', 'AGENT', 'PORTAL_REMINDER', token);
                email.dueAt = lead.Referral_Clock_Due_At__c;
                emails.add(email);
            }
            if (rejected.contains(lead.Id + ':' + VpcsReferralAssignment.token('INITIAL_AGENT', lead) + ':' + lead.Agent__c)) continue;
            String phone = VpcsRegionalSms.phone(lead.Agent__r?.PersonMobilePhone, lead.Agent__r?.Phone);
            SMS_Message_Queue__c message = VpcsRegionalSms.message(lead.Id, lead.Agent__c, token, phone,
                VpcsRegionalLeadIntake.agentPortalSms(portal, VpcsReferralDeliveryPolicy.pacific(lead, null)), route);
            if (message != null && portal != null) {
                message.Original_Due_At__c = lead.Referral_Clock_Due_At__c;
                sms.add(message);
            }
            else issues.add(new VpcsRegionalRoutingExceptions.Issue(lead.Id, route,
                portal == null ? VpcsRegionalRoutingExceptions.Reason.MISSING_PORTAL : VpcsRegionalRoutingExceptions.Reason.MISSING_AGENT_PHONE));
        }
        VpcsNotificationEmail.enqueueRequests(emails);
        VpcsRegionalSms.enqueue(sms);
        VpcsRegionalRoutingExceptions.report(issues);
    }

    public static void urgent(List<Lead> records) {
        List<VpcsNotificationEmail.Request> emails = new List<VpcsNotificationEmail.Request>();
        for (Lead lead : records) {
            emails.add(request(lead.Id, 'PORTAL_ESCALATION', 'ADMIN', 'PORTAL_ESCALATION',
                VpcsReferralAssignment.token('PORTAL_ESCALATION:' + VpcsReferralClock.reminderCount(lead), lead)));
        }
        VpcsNotificationEmail.enqueueRequests(emails);
    }

    public static VpcsNotificationEmail.Request request(Id source, String action, String role, String purpose, String key) {
        VpcsNotificationEmail.Request request = new VpcsNotificationEmail.Request();
        request.recordId = String.valueOf(source);
        request.actionName = action;
        request.recipientRole = role;
        request.purpose = purpose;
        request.eventKey = key;
        return request;
    }

    /** Run once after the daily Flow's existing next-contact-date update, not within its loop. */
    public static void daily(Set<Id> leadIds, Set<Id> opportunityIds) {
        List<VpcsRegionalRoutingExceptions.Issue> issues = new List<VpcsRegionalRoutingExceptions.Issue>();
        List<VpcsNotificationEmail.Request> emails = new List<VpcsNotificationEmail.Request>();
        for (Lead lead : [
            SELECT Id, RecordTypeId, IsConverted, Status, Description, Additional_Comments__c,
                OwnerId, Referral_Delivery_Policy__c, Destination_State__c, Agent__c, Referral_Validated_Agent_Id__c, Agent__r.PersonEmail, Agent__r.FirstName, Agent__r.Active_on_Website__pc,
                Routing_Status_Sequence__c, Next_Contact_Date__c
            FROM Lead WHERE Id IN :leadIds WITH SYSTEM_MODE
        ]) {
            if (!VpcsCustomerRouting.isOpenCustomer(lead) || VpcsCustomerRouting.isSpam(lead) ||
                lead.Agent__c == null) continue;
            if (!VpcsReferralAssignment.eligibleFollowup(lead)) {
                issues.add(new VpcsRegionalRoutingExceptions.Issue(lead.Id, VpcsCustomerRouting.forLead(lead), VpcsRegionalRoutingExceptions.Reason.UNVERIFIED_AGENT_ASSIGNMENT));
                continue;
            }
            VpcsNotificationEmail.Request row = dailyRequest(lead.Id, lead.Routing_Status_Sequence__c,
                lead.Next_Contact_Date__c, lead.Agent__r.PersonEmail);
            emails.add(row);
        }
        for (Opportunity opportunity : [
            SELECT Id, RecordTypeId, IsClosed, StageName, OwnerId, Referral_Delivery_Policy__c, Destination_State__c, Referral_Validated_Agent_Id__c, Agent__c, Agent__r.PersonEmail, Agent__r.Active_on_Website__pc,
                Routing_Status_Sequence__c, Next_Contact_Date__c
            FROM Opportunity WHERE Id IN :opportunityIds WITH SYSTEM_MODE
        ]) {
            if (!VpcsCustomerRouting.isOpenCustomer(opportunity) || opportunity.Agent__c == null) continue;
            if (!VpcsReferralAssignment.eligibleFollowup(opportunity)) {
                issues.add(new VpcsRegionalRoutingExceptions.Issue(opportunity.Id, VpcsCustomerRouting.forOpportunity(opportunity), VpcsRegionalRoutingExceptions.Reason.UNVERIFIED_AGENT_ASSIGNMENT));
                continue;
            }
            emails.add(dailyRequest(opportunity.Id, opportunity.Routing_Status_Sequence__c,
                opportunity.Next_Contact_Date__c, opportunity.Agent__r.PersonEmail));
        }
        VpcsNotificationEmail.enqueueRequests(emails);
        VpcsRegionalRoutingExceptions.report(issues);
    }

    private static VpcsNotificationEmail.Request dailyRequest(Id source, Decimal sequence, Date nextContact, String email) {
        VpcsNotificationEmail.Request row = request(source, 'DAILY_STATUS', 'AGENT', 'STATUS',
            VpcsRegionalStatusSequence.eventKey(sequence, Date.today()));
        row.expectedNextContact = VpcsRegionalStatusMessages.nextContactSnapshot(nextContact);
        row.emailAddresses = email;
        return row;
    }

    /** Native Salesforce acceptance is distinct from mailbox arrival. Tests replace only the transport. */
    public static String dispatchEmail(String action, Lead lead, Opportunity opportunity, String payloadJson) {
        return dispatchEmail(action, lead, opportunity, payloadJson, VpcsReferralDeliveryPolicy.pacific(lead, opportunity));
    }

    public static String dispatchEmail(String action, Lead lead, Opportunity opportunity, String payloadJson, Boolean pacific) {
        if (!VpcsReferralPolicy.enabled() || !VpcsRegionalDispatchControl.enabled() ||
            !VpcsReferralDeliveryPolicy.emailOpen(pacific, VpcsReferralHours.now())) return 'Deferred';
        if ((action == 'PORTAL_REMINDER' || action == 'DAILY_STATUS') &&
            !(lead != null ? VpcsReferralAssignment.eligibleFollowup(lead) : VpcsReferralAssignment.eligibleFollowup(opportunity))) return 'Held';
        Id orgWide = AgentPortalReminderBatch.getAdminOrgWideEmailAddressId();
        Messaging.SingleEmailMessage message;
        if (action == 'PORTAL_REMINDER' && lead != null) {
            VpcsCustomerRouting.Route route = VpcsCustomerRouting.forLead(lead);
            String portal = VpcsReferralAssignment.portalLink(lead, route.portalLink(lead.Agent__c));
            if (portal == null || String.isBlank(lead.Agent_Email__c)) return 'Held';
            message = AgentPortalReminderBatch.buildReminderEmail(lead, orgWide, portal);
            message.setHtmlBody(message.getHtmlBody().replace('every hour until', VpcsReferralDeliveryPolicy.pacific(lead, null) ? 'every working hour (9 a.m.–5 p.m. Pacific, daily) until' : 'every working hour (6 a.m.–8 p.m. in the referral destination, daily) until'));
        } else if (action == 'PORTAL_ESCALATION' && lead != null && lead.Status == 'Urgent') {
            String recipient = VpcsCustomerRouting.forLead(lead).binding?.notificationEmail;
            if (String.isBlank(recipient)) return 'Held';
            message = AgentPortalReminderBatch.buildAdminEscalationEmail(lead, orgWide, recipient);
        } else if (action == 'DAILY_STATUS') {
            String email = lead == null ? opportunity?.Agent__r?.PersonEmail : lead.Agent__r?.PersonEmail;
            if (String.isBlank(email)) return 'Held';
            Id source = lead == null ? opportunity.Id : lead.Id;
            String name = lead == null ? opportunity.Name : lead.Name;
            String first = lead == null ? opportunity.Agent__r?.FirstName : lead.Agent__r?.FirstName;
            VpcsCustomerRouting.Route route = lead == null ? VpcsCustomerRouting.forOpportunity(opportunity) : VpcsCustomerRouting.forLead(lead);
            String portal = route.portalLink(lead == null ? opportunity.Agent__c : lead.Agent__c);
            if (portal == null) return 'Held';
            String base = portal.substringBefore('/s/agent-portal');
            message = new Messaging.SingleEmailMessage();
            message.setToAddresses(new List<String>{email});
            message.setSubject('(Update Needed) ' + name + ' - VeteranPCS');
            message.setHtmlBody('<p>Hello ' + String.valueOf(first).escapeHtml4() + ', Please update the status of ' +
                name.escapeHtml4() + ' by following the link below. Thank you.</p><p>' + base + '/s/lead-update?' +
                (lead == null ? 'oppId=' : 'leadId=') + source + '</p>');
            if (orgWide != null) message.setOrgWideEmailAddressId(orgWide);
        } else if (action == 'ROUTING_EXCEPTION') {
            Map<String,Object> payload = (Map<String,Object>)JSON.deserializeUntyped(payloadJson);
            VpcsCustomerRouting.Route route = lead == null ? VpcsCustomerRouting.forOpportunity(opportunity) : VpcsCustomerRouting.forLead(lead);
            String recipient = route.binding?.notificationEmail;
            if (String.isBlank(recipient)) return 'Held';
            Id taskId = VpcsNotificationEvent.recordId((String)payload.get('relatedRecordId'));
            Id sourceId = lead == null ? opportunity.Id : lead.Id;
            List<Task> currentTasks = [SELECT Id, Subject, OwnerId, WhoId, WhatId, IsClosed
                FROM Task WHERE Id=:taskId WITH SYSTEM_MODE];
            if (currentTasks.size()!=1 || currentTasks[0].IsClosed || currentTasks[0].OwnerId!=route.binding.ownerId ||
                (lead == null ? currentTasks[0].WhatId!=sourceId : currentTasks[0].WhoId!=sourceId)) return 'Canceled';
            message = new Messaging.SingleEmailMessage();
            message.setToAddresses(new List<String>{recipient});
            if (payload.get('ccAddresses') == 'info@veteranpcs.com') message.setCcAddresses(new List<String>{'info@veteranpcs.com'});
            message.setSubject('Regional routing exceptions');
            message.setPlainTextBody(currentTasks[0].Subject + ' | ' + URL.getOrgDomainUrl().toExternalForm() + '/' + taskId);
            message.setSaveAsActivity(false);
        } else return 'Held';
        if (Test.isRunningTest()) testRenderedEmail = message;
        if (action == 'PORTAL_REMINDER' || action == 'DAILY_STATUS') {
            Id partnerId = lead == null ? opportunity?.Agent__c : lead.Agent__c;
            List<Account> currentPartners = [SELECT PersonEmail FROM Account WHERE Id=:partnerId WITH SYSTEM_MODE];
            List<String> renderedRecipients = message.getToAddresses();
            if (currentPartners.size() != 1 || String.isBlank(currentPartners[0].PersonEmail) ||
                renderedRecipients == null || renderedRecipients.size() != 1 ||
                !currentPartners[0].PersonEmail.trim().equalsIgnoreCase(renderedRecipients[0].trim())) return 'Held';
        }
        // Recheck the dispatch pause after rendering and before transport.
        if (!VpcsReferralPolicy.enabled() || !VpcsRegionalDispatchControl.enabled() ||
            !VpcsReferralDeliveryPolicy.emailOpen(pacific, VpcsReferralHours.now())) return 'Deferred';
        if (VpcsReferralPolicy.captureClockEnabled()) return 'Captured';
        // Native email is transactional. No external SMS callout can follow this send.
        Messaging.SendEmailResult[] results = Messaging.sendEmail(new Messaging.SingleEmailMessage[]{message}, false);
        return results.size() == 1 && results[0].isSuccess() ? 'Accepted' : 'Held';
    }

    /** The outbox revalidates each Task immediately before this grouped native handoff. */
    public static String dispatchRoutingSummary(String recipient, List<Task> tasks) {
        return dispatchRoutingSummary(recipient, tasks, false);
    }

    public static String dispatchRoutingSummary(String recipient, List<Task> tasks, Boolean pacific) {
        if (tasks == null || tasks.isEmpty() || tasks.size() > 200 || String.isBlank(recipient)) return 'Held';
        Set<String> allowed = new Set<String>{
            VpcsCustomerRouting.forLead(new Lead(Destination_State__c='CO')).binding?.notificationEmail,
            VpcsCustomerRouting.forLead(new Lead(Destination_State__c='FL')).binding?.notificationEmail,
            'info@veteranpcs.com'
        };
        if (!allowed.contains(recipient)) return 'Held';
        List<String> lines = new List<String>();
        Set<Id> included = new Set<Id>();
        String baseUrl = URL.getOrgDomainUrl().toExternalForm() + '/';
        for (Task task : tasks) {
            if (task.Id == null || task.IsClosed || String.isBlank(task.Subject) || !included.add(task.Id)) return 'Held';
            lines.add(task.Subject + ' | ' + baseUrl + task.Id);
        }
        Messaging.SingleEmailMessage message = new Messaging.SingleEmailMessage();
        message.setToAddresses(new List<String>{recipient});
        message.setSubject('Regional routing exceptions');
        message.setPlainTextBody(String.join(lines, '\n'));
        message.setSaveAsActivity(false);
        if (Test.isRunningTest()) testRenderedEmail = message;
        if (!VpcsReferralPolicy.enabled() || !VpcsRegionalDispatchControl.enabled() ||
            !VpcsReferralDeliveryPolicy.emailOpen(pacific, VpcsReferralHours.now())) return 'Deferred';
        if (VpcsReferralPolicy.captureClockEnabled()) return 'Captured';
        Messaging.SendEmailResult[] results = Messaging.sendEmail(new Messaging.SingleEmailMessage[]{message}, false);
        return results.size()==1 && results[0].isSuccess() ? 'Accepted' : 'Held';
    }
}
