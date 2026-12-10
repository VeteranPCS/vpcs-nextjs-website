/** Claims and hands off durable Customer email through its existing native email action. */
public without sharing class VpcsNotificationEmail implements Queueable, Finalizer {
    private static final Integer SCOPE_SIZE = 8;
    private static final Integer SUMMARY_LIMIT = 200;
    private static final Integer SUMMARY_LEAD_READ_SIZE = 20;
    private static final String ROUTING_EXCEPTION = 'ROUTING_EXCEPTION';
    private static final String PARTNER_HOLD = 'Partner email paused by the regional owner.';
    private static final String SHARED_AUDIENCE = 'SHARED';
    private static final String SHARED_INBOX = 'info@veteranpcs.com';
    private static final String DISPATCH_FLOW = 'Vpcs_Referral_Email_Dispatch';
    public static final String SUPERSEDED_ROUTING_SUMMARY = 'A newer routing Task notification superseded this summary.';
    private static final Set<String> APEX_ACTIONS = new Set<String>{
        'PORTAL_REMINDER', 'PORTAL_ESCALATION', 'ROUTING_EXCEPTION', 'DAILY_STATUS'
    };
    private static final Set<String> LEAD_STATUS_EMAIL = new Set<String>{
        'New:_Not_Contacted', 'New:_Attempted', 'Contacted:_Interviewing', 'Contacted:_Future Lead'
    };
    private static final Set<String> OPPORTUNITY_STATUS_EMAIL = new Set<String>{
        'Tracking 6+', 'Tracking 3-6', 'Tracking 1-2', 'Tracking <1', 'Under Contract'
    };
    private static final Map<String, String> CLOSING_FORM_ACTIONS = new Map<String, String>{
        'Form__c.New_Closing_Info_Form_Created_Alert' => 'Closing_Info',
        'Form__c.New_Closing_Disclosure_Form_Created_Alert' => 'Closing_Disclosure'
    };
    @TestVisible private static Boolean suppressWake = false;
    @TestVisible private static Boolean testIntroductionLinkReadable;
    private static Id introductionTemplateId;
    private static final Pattern INTRO_LINK = Pattern.compile(
        'agentId=([A-Za-z0-9]{15,18})&referralId=([A-Za-z0-9]{15,18})&assignment=([0-9]+)');
    @TestVisible private static Map<Id, String> testOutcomes;
    @TestVisible private static Map<Id, String> testRefreshedPartnerEmails;
    @TestVisible private static Map<String, String> testSummaryOutcomes;
    @TestVisible private static Map<String, List<Id>> testSummaryTasks;
    private static Boolean wakeRequested = false;
    private final Set<Id> deliveryIds;
    private final Boolean summaryJob;

    private VpcsNotificationEmail(Set<Id> deliveryIds) {
        this(deliveryIds, false);
    }

    private VpcsNotificationEmail(Set<Id> deliveryIds, Boolean summaryJob) {
        this.deliveryIds = deliveryIds;
        this.summaryJob = summaryJob;
    }

    public class Request {
        public Request() {}

        @InvocableVariable(required=true) public String actionName;
        @InvocableVariable(required=true) public String recordId;
        @InvocableVariable(required=true) public String recipientRole;
        @InvocableVariable(required=true) public String purpose;
        @InvocableVariable public String eventKey;
        @InvocableVariable public String summaryGroup;
        @InvocableVariable public String partnerId;
        @InvocableVariable public String expectedStatus;
        @InvocableVariable public String expectedNextContact;
        @InvocableVariable public Datetime dueAt;
        @InvocableVariable public String relatedRecordId;
        @InvocableVariable public String templateId;
        @InvocableVariable public String recipientId;
        @InvocableVariable public String emailAddresses;
        @InvocableVariable public String ccAddresses;
        @InvocableVariable public String bccAddresses;
        @InvocableVariable public String subject;
        @InvocableVariable public String htmlBody;
        @InvocableVariable public String attachmentId;
        @InvocableVariable public List<String> attachmentIds;
        @InvocableVariable public String senderType;
        @InvocableVariable public String senderAddress;
        @InvocableVariable public Boolean useEmailTemplate;
        @InvocableVariable public Boolean sendRichBody;
        @InvocableVariable public Boolean composeEmailContent;
        @InvocableVariable public Boolean resolveRegionalAdmin;
        @InvocableVariable public String operationalCopy;
    }

    public class Result {
        @InvocableVariable public Boolean queued = false;
    }

    private class Sources {
        Map<Id, Lead> leads;
        Map<Id, Opportunity> opportunities;
        Map<Id, Form__c> forms = new Map<Id, Form__c>();
        Map<Id, Task> routingTasks = new Map<Id, Task>();

        Sources(Set<Id> ids, Boolean lockRecords) {
            this(ids, lockRecords, false);
        }

        Sources(Set<Id> ids, Boolean lockRecords, Boolean summary) {
            Set<Id> leadIds = new Set<Id>();
            Set<Id> opportunityIds = new Set<Id>();
            for (Id id : ids) {
                if (id.getSObjectType() == Lead.SObjectType) {
                    leadIds.add(id);
                } else if (id.getSObjectType() == Opportunity.SObjectType) {
                    opportunityIds.add(id);
                }
            }
            leads = summary ? loadSummaryLeads(leadIds, lockRecords) :
                VpcsNotificationEvent.loadLeads(leadIds, lockRecords);
            opportunities = loadOpportunities(opportunityIds, lockRecords);
        }
    }

    // Run this internal lookup in the service's sharing context, including for site guest submissions.
    private static Map<Id, Opportunity> loadOpportunities(Set<Id> opportunityIds, Boolean lockRecords) {
        if (opportunityIds.isEmpty()) {
            return new Map<Id, Opportunity>();
        }
        String query = 'SELECT Id, RecordTypeId, OwnerId, Referral_Delivery_Policy__c, Destination_State__c, Agent__c, Lender__c,' +
            ' Agent__r.PersonEmail, Lender__r.PersonEmail, Agent__r.FirstName, Agent__r.Active_on_Website__pc, Referral_Validated_Agent_Id__c,' +
            ' Name, StageName, IsClosed, Referral_Held__c,' +
            ' Related_Agent_Email__c, Related_Lender_Email__c, Next_Contact_Date__c, Routing_Status_Sequence__c,' +
            ' Closing_Disclosure_Sent_At__c, Closing_Disclosure_Received_At__c,' +
            ' Closing_Info_Request_Sent_Timestamp__c, Closing_Info_Request_Received_Timestamp__c' +
            ' FROM Opportunity WHERE Id IN :opportunityIds';
        return new Map<Id, Opportunity>((List<Opportunity>) Database.queryWithBinds(
            query + (lockRecords ? ' FOR UPDATE' : ''),
            new Map<String, Object>{ 'opportunityIds' => opportunityIds }, AccessLevel.SYSTEM_MODE));
    }

    private static Map<Id, Lead> loadSummaryLeads(Set<Id> ids, Boolean lockRecords) {
        Map<Id, Lead> leads = new Map<Id, Lead>();
        List<Id> sourceIds = new List<Id>(ids);
        sourceIds.sort();
        for (Integer offset=0; offset<sourceIds.size(); offset+=SUMMARY_LEAD_READ_SIZE) {
            Set<Id> slice = new Set<Id>();
            for (Integer index=offset; index<Math.min(offset + SUMMARY_LEAD_READ_SIZE, sourceIds.size()); index++) {
                slice.add(sourceIds[index]);
            }
            // Keep eligibility evidence and discard long inbound text before reading the next slice.
            for (Lead lead : VpcsNotificationEvent.loadLeads(slice, lockRecords).values()) {
                lead.Description = VpcsCustomerRouting.isSpam(lead) ? '[SPAM-SUSPECTED]' : null;
                lead.Additional_Comments__c = null;
                leads.put(lead.Id, lead);
            }
        }
        return leads;
    }

    @InvocableMethod(label='Queue Customer notification email')
    public static List<Result> enqueueRequests(List<Request> requests) {
        List<Result> outputs = new List<Result>();
        if (requests.isEmpty()) {
            return outputs;
        }
        Set<Id> sourceIds = new Set<Id>();
        Boolean includesSummary = false;
        for (Request request : requests) {
            outputs.add(new Result());
            Id sourceId = request == null ? null : VpcsNotificationEvent.recordId(request.recordId);
            if (sourceId != null) {
                sourceIds.add(sourceId);
                includesSummary = includesSummary || request.actionName == ROUTING_EXCEPTION;
            }
        }
        if (!VpcsReferralPolicy.enabled()) {
            return outputs;
        }
        Sources sources = new Sources(sourceIds, false, includesSummary);
        List<Vpcs_Notification_Event__c> events = new List<Vpcs_Notification_Event__c>();
        List<Request> accepted = new List<Request>();
        Map<String, Set<String>> summaryIntents = new Map<String, Set<String>>();
        Datetime now = VpcsReferralHours.now();
        for (Integer index = 0; index < requests.size(); index++) {
            Request request = requests[index];
            if (request == null) {
                continue;
            }
            Id sourceId = VpcsNotificationEvent.recordId(request.recordId);
            Lead lead = sources.leads.get(sourceId);
            Opportunity opportunity = sources.opportunities.get(sourceId);
            if (lead == null && opportunity == null) {
                throw new VpcsNotificationEvent.WriteException('The email source is no longer available.');
            }
            if ((lead == null || !VpcsCustomerRouting.isCustomer(lead)) &&
                (opportunity == null || !VpcsCustomerRouting.isCustomer(opportunity))) {
                continue;
            }
            if (String.isBlank(request.actionName) || String.isBlank(request.purpose) ||
                String.isBlank(request.recipientRole)) {
                throw new VpcsNotificationEvent.WriteException('A governed email requires its action, purpose, and recipient role.');
            }
            if (request.actionName == ROUTING_EXCEPTION && (request.recipientRole != 'ADMIN' ||
                request.purpose != ROUTING_EXCEPTION || String.isBlank(request.summaryGroup) ||
                !Pattern.matches('[a-zA-Z0-9_-]{1,64}', request.summaryGroup))) {
                throw new VpcsNotificationEvent.WriteException('A routing exception email requires its bounded producer summary group.');
            }
            outputs[index].queued = true; // Suppress the legacy path for a blocked Customer.
            if (lead != null && (lead.IsConverted || VpcsCustomerRouting.isSpam(lead) ||
                (!VpcsCustomerRouting.isOpenCustomer(lead) && request.purpose != 'FORM_STATUS'))) {
                continue;
            }
            Decimal sequence = VpcsRegionalStatusSequence.value(lead == null
                ? opportunity.Routing_Status_Sequence__c : lead.Routing_Status_Sequence__c);
            String role = request.recipientRole.toUpperCase();
            Id partner = VpcsNotificationEvent.recordId(request.partnerId);
            if (partner == null) {
                partner = relatedPartner(role, lead, opportunity);
            }
            String status = request.expectedStatus;
            String currentStatus = lead == null ? opportunity.StageName : lead.Status;
            if (String.isBlank(status)) {
                status = currentStatus;
            } else if (status != currentStatus) {
                // Form notifications are enqueued just before the same transaction applies this transition.
                sequence += 1;
            }
            String token = request.eventKey;
            if (String.isBlank(token)) {
                token = request.purpose + ':' + String.valueOf(sequence.longValue());
                if (request.relatedRecordId != null) {
                    token += ':' + request.relatedRecordId;
                }
            }
            if (lead != null && token == VpcsNotificationEvent.INITIAL_AGENT) {
                token = VpcsReferralAssignment.token(token, lead);
            }
            String assignment = lead == null
                ? VpcsNotificationEvent.assignmentVersion(opportunity) : VpcsNotificationEvent.assignmentVersion(lead);
            Vpcs_Notification_Event__c item = VpcsNotificationEvent.event(sourceId, partner, token, role, status,
                request.expectedNextContact, request.dueAt == null ? now : request.dueAt, sequence, assignment);
            if (request.actionName == ROUTING_EXCEPTION) {
                VpcsCustomerRouting.Route route = routingRoute(sources, sourceId);
                countSummaryIntent(summaryIntents, request.summaryGroup + ':' + route.admin, item.Event_Key__c);
                if (request.ccAddresses == SHARED_INBOX) {
                    countSummaryIntent(summaryIntents, request.summaryGroup + ':' + SHARED_AUDIENCE, item.Event_Key__c);
                }
            }
            item.Referral_Delivery_Policy__c = VpcsReferralDeliveryPolicy.forNewEvent(lead, opportunity);
            events.add(item);
            accepted.add(request);
        }

        Map<String, Id> eventIds = VpcsNotificationEvent.register(events);
        if (eventIds.isEmpty()) {
            return outputs;
        }
        Map<String, Vpcs_Notification_Email__c> deliveries = new Map<String, Vpcs_Notification_Email__c>();
        Boolean ordinary = false;
        for (Integer index = 0; index < accepted.size(); index++) {
            Request request = accepted[index];
            Id eventId = eventIds.get(events[index].Event_Key__c);
            String key = eventId + ':' + request.actionName;
            if (deliveries.containsKey(key)) {
                continue;
            }
            Datetime due = events[index].Original_Due_At__c;
            Vpcs_Notification_Email__c delivery = new Vpcs_Notification_Email__c(
                Delivery_Key__c = key,
                Notification_Event__c = eventId,
                Action_Name__c = request.actionName,
                Action_Record_Id__c = request.recordId,
                Related_Record_Id__c = request.relatedRecordId,
                Status__c = 'Pending',
                Original_Due_At__c = due,
                Next_Eligible_At__c = VpcsReferralDeliveryPolicy.pacificEvent(events[index])
                    ? VpcsReferralHours.current()?.nextOpening(due) ?? due : due,
                Payload__c = request.actionName == ROUTING_EXCEPTION ? null : JSON.serialize(payload(request))
            );
            deliveries.put(key, delivery);
            if (request.actionName == ROUTING_EXCEPTION) {
                VpcsCustomerRouting.Route route = routingRoute(sources, VpcsNotificationEvent.recordId(request.recordId));
                delivery.Summary_Group__c = request.summaryGroup + ':' + route.admin;
                if (request.ccAddresses == SHARED_INBOX) {
                    Vpcs_Notification_Email__c shared = delivery.clone(false, false, false, false);
                    shared.Delivery_Key__c = key + ':' + SHARED_AUDIENCE;
                    shared.Summary_Group__c = request.summaryGroup + ':' + SHARED_AUDIENCE;
                    deliveries.put(shared.Delivery_Key__c, shared);
                }
            } else {
                ordinary = true;
            }
        }
        attachDeliveries(deliveries);
        if (ordinary) {
            requestWake();
        }
        return outputs;
    }

    private static void countSummaryIntent(Map<String, Set<String>> groups, String key, String eventKey) {
        if (!groups.containsKey(key)) {
            groups.put(key, new Set<String>());
        }
        Set<String> intents = groups.get(key);
        intents.add(eventKey);
        if (intents.size() > SUMMARY_LIMIT) {
            throw new VpcsNotificationEvent.WriteException('A routing summary exceeded 200 intents before outreach.');
        }
    }

    private static VpcsCustomerRouting.Route routingRoute(Sources sources, Id sourceId) {
        Lead lead = sources.leads.get(sourceId);
        return lead == null ? VpcsCustomerRouting.forOpportunity(sources.opportunities.get(sourceId))
            : VpcsCustomerRouting.forLead(lead);
    }

    private static void attachDeliveries(Map<String, Vpcs_Notification_Email__c> deliveries) {
        Set<String> keys = deliveries.keySet();
        Set<String> existingKeys = new Set<String>();
        for (Vpcs_Notification_Email__c existing : [
            SELECT Delivery_Key__c FROM Vpcs_Notification_Email__c WHERE Delivery_Key__c IN :keys WITH SYSTEM_MODE
        ]) {
            existingKeys.add(existing.Delivery_Key__c);
        }
        List<Vpcs_Notification_Email__c> missing = new List<Vpcs_Notification_Email__c>();
        for (String key : keys) {
            if (!existingKeys.contains(key)) {
                missing.add(deliveries.get(key));
            }
        }
        if (!missing.isEmpty()) {
            for (Database.SaveResult result : Database.insert(missing, false, AccessLevel.SYSTEM_MODE)) {
                if (!result.isSuccess()) {
                    VpcsNotificationEvent.assertOnlyDuplicate(result, 'Notification email');
                }
            }
        }
    }

    private static Map<String, Object> payload(Request request) {
        List<String> attachments = request.attachmentIds == null
            ? new List<String>() : new List<String>(request.attachmentIds);
        if (!String.isBlank(request.attachmentId) && !attachments.contains(request.attachmentId)) {
            attachments.add(request.attachmentId);
        }
        Map<String, Object> payload = new Map<String, Object>{
            'relatedRecordId' => request.relatedRecordId, 'templateId' => request.templateId,
            'recipientId' => request.recipientId, 'emailAddresses' => request.emailAddresses,
            'ccAddresses' => request.ccAddresses, 'bccAddresses' => request.bccAddresses,
            'subject' => request.subject, 'htmlBody' => request.htmlBody,
            'attachmentIds' => attachments.isEmpty() ? null : attachments,
            'senderType' => request.senderType, 'senderAddress' => request.senderAddress,
            'useEmailTemplate' => request.useEmailTemplate, 'sendRichBody' => request.sendRichBody,
            'composeEmailContent' => request.composeEmailContent, 'resolveRegionalAdmin' => request.resolveRegionalAdmin,
            'operationalCopy' => request.operationalCopy
        };
        for (String name : new Set<String>(payload.keySet())) {
            if (payload.get(name) == null) {
                payload.remove(name);
            }
        }
        return payload;
    }

    private static Id relatedPartner(String role, Lead lead, Opportunity opportunity) {
        if (role == 'AGENT') {
            return lead == null ? opportunity.Agent__c : lead.Agent__c;
        }
        if (role == 'LENDER') {
            return lead == null ? opportunity.Lender__c : lead.Lender__c;
        }
        return null;
    }

    private static void requestWake() {
        if (suppressWake || wakeRequested || !dispatchEnabled() || System.isQueueable() ||
            Limits.getQueueableJobs() >= Limits.getLimitQueueableJobs()) {
            return;
        }
        AsyncOptions options = new AsyncOptions();
        options.MaximumQueueableStackDepth = 2;
        System.enqueueJob(new VpcsNotificationEmail(null), options);
        wakeRequested = true;
    }

    /** Called by the Lead update path. Terminal receipts and committed claims stay with their worker. */
    public static void resumePartnerEmails(Set<Id> sourceIds) {
        if (sourceIds.isEmpty()) return;
        Set<String> sources = new Set<String>();
        for (Id sourceId : sourceIds) sources.add(String.valueOf(sourceId));
        List<Vpcs_Notification_Email__c> rows = [
            SELECT Original_Due_At__c FROM Vpcs_Notification_Email__c
            WHERE Notification_Event__r.Source_Record_Id__c IN :sources
            AND Status__c = 'Pending' AND Claim_Job_Id__c = null AND Result_Reason__c = :PARTNER_HOLD
            WITH SYSTEM_MODE FOR UPDATE
        ];
        for (Vpcs_Notification_Email__c row : rows) {
            row.Next_Eligible_At__c = row.Original_Due_At__c;
            row.Result_Reason__c = null;
        }
        updateRows(rows);
        requestWake();
    }

    /** Invoked from the existing five-minute recovery schedules independently of SMS availability. */
    public static void recover() {
        holdExpiredClaims();
        Datetime now = VpcsReferralHours.now();
        if (!dispatchEnabled()) {
            return;
        }
        if (![
            SELECT Id FROM Vpcs_Notification_Email__c WHERE Status__c = 'Pending'
            AND Summary_Group__c = null
            AND (Next_Eligible_At__c = null OR Next_Eligible_At__c <= :now) WITH SYSTEM_MODE LIMIT 1
        ].isEmpty() && [
            SELECT Id FROM AsyncApexJob WHERE ApexClass.Name = 'VpcsNotificationEmailRecovery'
            AND JobType = 'BatchApex' AND Status IN ('Queued', 'Holding', 'Preparing', 'Processing')
            WITH SYSTEM_MODE LIMIT 1
        ].isEmpty()) {
            Database.executeBatch(new VpcsNotificationEmailRecovery(), SCOPE_SIZE);
        }
        VpcsRoutingSummaryRecovery.recover(now);
    }

    public void execute(QueueableContext context) {
        if (deliveryIds == null) {
            Datetime now = VpcsReferralHours.now();
            claim(new Map<Id, Vpcs_Notification_Email__c>([
                SELECT Id FROM Vpcs_Notification_Email__c WHERE Status__c = 'Pending'
                AND Summary_Group__c = null
                AND (Next_Eligible_At__c = null OR Next_Eligible_At__c <= :now)
                WITH SYSTEM_MODE ORDER BY Next_Eligible_At__c ASC NULLS FIRST, CreatedDate, Id LIMIT :SCOPE_SIZE
            ]).keySet());
            return;
        }
        System.attachFinalizer(new VpcsNotificationEmail(deliveryIds));
        settle(context.getJobId(), deliveryIds, summaryJob);
    }

    public void execute(FinalizerContext context) {
        holdClaims(context.getAsyncApexJobId(), deliveryIds);
    }

    public static void claim(Set<Id> ids) {
        claimRows(ids, false);
    }

    public static void claimSummary(String summaryKey) {
        Datetime now = VpcsReferralHours.now();
        Integer overflowCheck = SUMMARY_LIMIT + 1;
        Set<Id> ids = new Map<Id, Vpcs_Notification_Email__c>([
            SELECT Id FROM Vpcs_Notification_Email__c WHERE Status__c = 'Pending' AND Summary_Group__c = :summaryKey
            AND Claim_Job_Id__c = null AND (Next_Eligible_At__c = null OR Next_Eligible_At__c <= :now)
            WITH SYSTEM_MODE LIMIT :overflowCheck
        ]).keySet();
        if (ids.size() > SUMMARY_LIMIT) {
            throw new VpcsNotificationEvent.WriteException('Routing summary is over its durable claim limit; reconcile before outreach.');
        }
        claimRows(ids, true);
    }

    private static void claimRows(Set<Id> ids, Boolean summary) {
        if (ids.isEmpty() || !dispatchEnabled() ||
            Limits.getQueueableJobs() >= Limits.getLimitQueueableJobs()) {
            return;
        }
        Sources sources = new Sources(sourceIds(ids), true, summary);
        List<Vpcs_Notification_Email__c> claimedRows = lockRows(ids);
        if (summary) {
            loadRelatedRoutingTasks(sources, claimedRows);
        } else {
            loadRelatedForms(sources, claimedRows);
        }
        Datetime summaryTime = summary ? VpcsReferralHours.now() : null;
        Boolean enabled = dispatchEnabled();
        Integer claimLimit = summary ? SUMMARY_LIMIT : SCOPE_SIZE;
        List<Vpcs_Notification_Email__c> eligible = new List<Vpcs_Notification_Email__c>();
        List<Vpcs_Notification_Email__c> updates = new List<Vpcs_Notification_Email__c>();
        for (Vpcs_Notification_Email__c row : claimedRows) {
            Datetime now = summary ? summaryTime : VpcsReferralHours.now();
            if (row.Status__c != 'Pending' || row.Claim_Job_Id__c != null ||
                summary != (row.Summary_Group__c != null) ||
                (row.Next_Eligible_At__c != null && row.Next_Eligible_At__c > now)) {
                continue;
            }
            if (!ready(row, sources, now, enabled)) {
                updates.add(row);
            } else if (eligible.size() < claimLimit) {
                eligible.add(row);
            }
        }
        if (!eligible.isEmpty() && dispatchEnabled()) {
            Set<Id> claimed = new Map<Id, Vpcs_Notification_Email__c>(eligible).keySet();
            Id jobId = System.enqueueJob(new VpcsNotificationEmail(claimed, summary));
            if (jobId == null) {
                throw new VpcsNotificationEvent.WriteException('Notification email queue returned no job ID.');
            }
            for (Vpcs_Notification_Email__c row : eligible) {
                row.Status__c = 'Processing';
                row.Claim_Job_Id__c = String.valueOf(jobId);
                row.Last_Attempt_At__c = VpcsReferralHours.now();
                updates.add(row);
            }
        }
        updateRows(updates);
        reportHeld(updates);
    }

    private static Set<Id> sourceIds(Set<Id> ids) {
        Set<Id> sourceIds = new Set<Id>();
        for (Vpcs_Notification_Email__c row : [
            SELECT Notification_Event__r.Source_Record_Id__c FROM Vpcs_Notification_Email__c
            WHERE Id IN :ids WITH SYSTEM_MODE
        ]) {
            Id source = VpcsNotificationEvent.recordId(row.Notification_Event__r.Source_Record_Id__c);
            if (source != null) {
                sourceIds.add(source);
            }
        }
        return sourceIds;
    }

    private static List<Vpcs_Notification_Email__c> lockRows(Set<Id> ids) {
        return [
            SELECT Id, Notification_Event__c, Action_Name__c, Action_Record_Id__c, Related_Record_Id__c, Payload__c, Status__c,
                   Claim_Job_Id__c, Last_Attempt_At__c, Original_Due_At__c, Next_Eligible_At__c, Summary_Group__c, Result_Reason__c,
                   Notification_Event__r.Event_Key__c, Notification_Event__r.Referral_Delivery_Policy__c, Notification_Event__r.Source_Record_Id__c,
                   Notification_Event__r.Partner_Record_Id__c, Notification_Event__r.Kind__c,
                   Notification_Event__r.Recipient_Role__c, Notification_Event__r.Expected_Status__c,
                   Notification_Event__r.Expected_Next_Contact__c, Notification_Event__r.Status_Sequence__c,
                   Notification_Event__r.Assignment_Version__c, Notification_Event__r.Eligible_At__c,
                   Notification_Event__r.First_Released_At__c, Notification_Event__r.First_Captured_At__c,
                   Notification_Event__r.Reconciliation_Required__c
            FROM Vpcs_Notification_Email__c WHERE Id IN :ids WITH SYSTEM_MODE FOR UPDATE
        ];
    }

    private static void loadRelatedForms(Sources sources, List<Vpcs_Notification_Email__c> rows) {
        Set<Id> formIds = new Set<Id>();
        for (Vpcs_Notification_Email__c row : rows) {
            Id related = VpcsNotificationEvent.recordId(row.Related_Record_Id__c);
            if (related != null && related.getSObjectType() == Form__c.SObjectType) {
                formIds.add(related);
            }
        }
        if (!formIds.isEmpty()) {
            sources.forms = new Map<Id, Form__c>([
                SELECT Id, Lead__c, Opportunity__c, Lead_Status__c, RecordType.DeveloperName
                FROM Form__c WHERE Id IN :formIds WITH SYSTEM_MODE
            ]);
        }
    }

    private static void loadRelatedRoutingTasks(Sources sources, List<Vpcs_Notification_Email__c> rows) {
        Set<Id> taskIds = new Set<Id>();
        for (Vpcs_Notification_Email__c row : rows) {
            if (row.Action_Name__c == 'ROUTING_EXCEPTION') {
                Id related = VpcsNotificationEvent.recordId(row.Related_Record_Id__c);
                if (related != null && related.getSObjectType() == Task.SObjectType) {
                    taskIds.add(related);
                }
            }
        }
        if (!taskIds.isEmpty()) {
            sources.routingTasks = new Map<Id, Task>([
                SELECT Id, IsClosed, OwnerId, WhoId, WhatId, Subject
                FROM Task WHERE Id IN :taskIds WITH SYSTEM_MODE
            ]);
        }
    }

    private static Boolean currentRelatedRecord(
        Vpcs_Notification_Email__c row, Sources sources, Id source, String purpose
    ) {
        Id relatedId = VpcsNotificationEvent.recordId(row.Related_Record_Id__c);
        if (row.Action_Name__c == 'ROUTING_EXCEPTION' || purpose == 'ROUTING_EXCEPTION') {
            return row.Action_Name__c == ROUTING_EXCEPTION && purpose == ROUTING_EXCEPTION &&
                row.Summary_Group__c != null &&
                matchesRoutingTask(sources.routingTasks.get(relatedId), sources.leads.get(source),
                    sources.opportunities.get(source));
        }
        Boolean needsForm = purpose == 'FORM_STATUS' || purpose == 'FORM_ACCEPTED' ||
            row.Action_Name__c.startsWith('Form__c.');
        if (row.Related_Record_Id__c == null) {
            return !needsForm;
        }
        if (relatedId == source) {
            return !needsForm;
        }
        return needsForm && matchesFormAction(row.Action_Name__c, purpose, source, sources.forms.get(relatedId));
    }

    private static Boolean matchesRoutingTask(Task item, Lead lead, Opportunity opportunity) {
        if (item == null || item.IsClosed == true || (lead == null && opportunity == null)) {
            return false;
        }
        VpcsCustomerRouting.Route route = lead == null
            ? VpcsCustomerRouting.forOpportunity(opportunity) : VpcsCustomerRouting.forLead(lead);
        Id owner = route.binding?.ownerId;
        return owner != null && item.OwnerId == owner &&
            (lead == null ? item.WhatId == opportunity.Id : item.WhoId == lead.Id && item.WhatId == null);
    }

    @TestVisible
    private static Boolean matchesFormAction(String action, String purpose, Id source, Form__c form) {
        if (source == null || form == null) {
            return false;
        }
        Schema.SObjectType sourceType = source.getSObjectType();
        String expectedType;
        if (action == 'EMAIL_SIMPLE' && (purpose == 'FORM_STATUS' || purpose == 'FORM_ACCEPTED')) {
            if (sourceType == Lead.SObjectType && form.Lead__c == source &&
                (purpose != 'FORM_ACCEPTED' || form.Lead_Status__c == 'AcceptLead')) {
                expectedType = 'Lead_Update';
            } else if (purpose == 'FORM_STATUS' && sourceType == Opportunity.SObjectType && form.Opportunity__c == source) {
                expectedType = 'Opp_Update';
            }
        } else if (sourceType == Opportunity.SObjectType && form.Opportunity__c == source) {
            expectedType = CLOSING_FORM_ACTIONS.get(action);
        }
        return expectedType != null && expectedType.equals(form.RecordType?.DeveloperName);
    }

    private static Boolean ready(
        Vpcs_Notification_Email__c row, Sources sources, Datetime now, Boolean enabled
    ) {
        if (!enabled) {
            defer(row, now.addMinutes(5));
            return false;
        }
        Vpcs_Notification_Event__c item = row.Notification_Event__r;
        if (item.Reconciliation_Required__c == true) {
            hold(row, 'The logical notification requires clock reconciliation before release.');
            return false;
        }
        Id source = VpcsNotificationEvent.recordId(item.Source_Record_Id__c);
        Lead lead = sources.leads.get(source);
        Opportunity opportunity = sources.opportunities.get(source);
        String role = item.Recipient_Role__c;
        if (VpcsReferralDeliveryPolicy.pacificEvent(item) && !VpcsReferralDeliveryPolicy.emailOpen(true, now)) {
            defer(row, VpcsReferralHours.current()?.nextOpening(now) ?? now.addMinutes(5));
            return false;
        }
        if (source == null || VpcsNotificationEvent.recordId(row.Action_Record_Id__c) != source ||
            !currentRelatedRecord(row, sources, source, item.Kind__c)) {
            cancel(row);
            return false;
        }
        if (VpcsNotificationEvent.concernsReminderClock(item.Kind__c)) {
            VpcsNotificationEvent.DispatchState disposition = VpcsNotificationEvent.emailClockDisposition(item, lead, now);
            if (disposition == VpcsNotificationEvent.DispatchState.DEFERRED) {
                defer(row, lead?.Referral_Clock_Due_At__c > now ? lead.Referral_Clock_Due_At__c : now.addMinutes(5));
                if (lead?.Referral_Held__c == true) row.Result_Reason__c = PARTNER_HOLD;
                return false;
            }
            if (disposition == VpcsNotificationEvent.DispatchState.STALE) {
                cancel(row);
                return false;
            }
        } else if (lead == null ? !VpcsNotificationEvent.isCurrentSource(item, opportunity) :
            !VpcsNotificationEvent.isCurrentSource(item, lead)) {
            cancel(row);
            return false;
        }
        if ((role == 'AGENT' || role == 'LENDER') && (lead?.Referral_Held__c == true || opportunity?.Referral_Held__c == true)) {
            defer(row, now.addMinutes(5));
            row.Result_Reason__c = PARTNER_HOLD;
            return false;
        }
        if (row.Original_Due_At__c != null && row.Original_Due_At__c > now) {
            defer(row, row.Original_Due_At__c);
            return false;
        }
        if ((role == 'AGENT' || role == 'LENDER') &&
            (item.Partner_Record_Id__c == null ||
             VpcsNotificationEvent.recordId(item.Partner_Record_Id__c) != relatedPartner(role, lead, opportunity))) {
            cancel(row);
            return false;
        }
        if (role == 'AGENT' && (row.Action_Name__c == 'DAILY_STATUS' ||
                VpcsNotificationEvent.concernsReminderClock(item.Kind__c)) &&
            !(lead != null ? VpcsReferralAssignment.eligibleFollowup(lead) : VpcsReferralAssignment.eligibleFollowup(opportunity))) {
            hold(row, 'The current inactive agent has no verified assignment. Regional owner review required.');
            return false;
        }
        if (!actionEligible(row.Action_Name__c, lead, opportunity)) {
            cancel(row);
            return false;
        }
        if (role == 'AGENT' || role == 'LENDER') {
            String address = currentEmailAddress(row.Action_Name__c, role, lead, opportunity);
            String partnerEmail = assignedPartnerEmail(role, lead, opportunity);
            if (!matchedEmail(address, partnerEmail)) {
                hold(row, 'The native email address no longer matches the assigned partner.');
                return false;
            }
        }
        if (row.Action_Name__c == 'Lead.New_Lead_Alert_to_Agent_V2' &&
            item.Kind__c == VpcsNotificationEvent.INITIAL_AGENT && !introductionLinkReadable(lead)) {
            // The native scheduler can claim the same row immediately under its own rendering context.
            // Updating a Pending row does not enqueue a new dispatcher or change its original due.
            defer(row, row.Next_Eligible_At__c);
            row.Result_Reason__c = 'The introduction link is unavailable to this sender. Awaiting scheduled email recovery.';
            return false;
        }
        return true;
    }

    private static Boolean introductionLinkReadable(Lead lead) {
        // The Apex preview can resolve a field in system context that the native alert masks.
        Boolean fieldsReadable = Test.isRunningTest() && testIntroductionLinkReadable != null
            ? testIntroductionLinkReadable : Schema.sObjectType.Lead.fields.AgentId__c.isAccessible() &&
                Schema.sObjectType.Lead.fields.Referral_Offer_Link_Revision__c.isAccessible();
        if (!fieldsReadable || lead == null || lead.Agent__c == null) return false;
        try {
            if (introductionTemplateId == null) {
                introductionTemplateId = [SELECT Id FROM EmailTemplate WHERE DeveloperName='New_Lead_Alert_to_Assigned_Agent_V2'
                    AND Folder.DeveloperName='Leads' WITH SYSTEM_MODE LIMIT 1].Id;
            }
            Messaging.SingleEmailMessage preview = Messaging.renderStoredEmailTemplate(
                introductionTemplateId, null, lead.Id, Messaging.AttachmentRetrievalOption.NONE, false);
            String epoch = String.valueOf(VpcsReferralAssignment.revision(lead));
            for (String body : new List<String>{preview.getHtmlBody(), preview.getPlainTextBody()}) {
                if (String.isBlank(body)) return false;
                Matcher link = INTRO_LINK.matcher(body.replace('&amp;', '&'));
                if (!link.find() || Id.valueOf(link.group(1)) != lead.Agent__c ||
                    Id.valueOf(link.group(2)) != lead.Id || link.group(3) != epoch) return false;
            }
            return true;
        } catch (Exception inaccessible) {
            return false;
        }
    }

    private static Boolean actionEligible(String action, Lead lead, Opportunity opportunity) {
        if (action == 'DAILY_STATUS') {
            return lead != null ? lead.Agent__c != null &&
                LEAD_STATUS_EMAIL.contains(lead.Status) : opportunity?.Agent__c != null &&
                !opportunity.IsClosed && OPPORTUNITY_STATUS_EMAIL.contains(opportunity.StageName);
        }
        if (action == 'Opportunity.Customer_Opp_TXN_Closed_Alert_to_Agent_REMINDER') {
            return opportunity != null && !opportunity.IsClosed &&
                opportunity.Closing_Disclosure_Sent_At__c != null && opportunity.Closing_Disclosure_Received_At__c == null;
        }
        if (action == 'Opportunity.Customer_Opp_Under_Contract_Alert_to_Agent_REMINDER') {
            return opportunity != null && !opportunity.IsClosed && opportunity.Closing_Info_Request_Sent_Timestamp__c != null &&
                opportunity.Closing_Info_Request_Received_Timestamp__c == null;
        }
        return true;
    }

    public static Boolean dispatchEnabled() {
        return VpcsReferralPolicy.enabled() && VpcsRegionalDispatchControl.enabled();
    }

    @TestVisible
    private static void settle(Id jobId, Set<Id> ids) {
        Boolean summary = ![
            SELECT Id FROM Vpcs_Notification_Email__c WHERE Id IN :ids AND Summary_Group__c != null WITH SYSTEM_MODE LIMIT 1
        ].isEmpty();
        settle(jobId, ids, summary);
    }

    private static void settle(Id jobId, Set<Id> ids, Boolean summary) {
        if (jobId == null) {
            return;
        }
        Sources sources = new Sources(sourceIds(ids), true, summary);
        List<Vpcs_Notification_Email__c> claimedRows = lockRows(ids);
        if (summary) {
            loadRelatedRoutingTasks(sources, claimedRows);
        } else {
            loadRelatedForms(sources, claimedRows);
        }
        List<Vpcs_Notification_Email__c> updates = new List<Vpcs_Notification_Email__c>();
        List<Vpcs_Notification_Email__c> nativeRows = new List<Vpcs_Notification_Email__c>();
        List<Vpcs_Notification_Email__c> summaryRows = new List<Vpcs_Notification_Email__c>();
        Map<Id, Datetime> accepted = new Map<Id, Datetime>();
        Map<Id, Datetime> captured = new Map<Id, Datetime>();
        Boolean simulate = VpcsReferralPolicy.captureClockEnabled();
        Datetime summaryTime = summary ? VpcsReferralHours.now() : null;
        Boolean enabled = dispatchEnabled();
        for (Vpcs_Notification_Email__c row : claimedRows) {
            if (row.Status__c != 'Processing' || VpcsNotificationEvent.recordId(row.Claim_Job_Id__c) != jobId) {
                continue;
            }
            updates.add(row);
            if (summary && row.Result_Reason__c == SUPERSEDED_ROUTING_SUMMARY) {
                // A newer intent invalidated this still-committed claim before this worker began handoff.
                row.Status__c = 'Canceled';
                continue;
            }
            Datetime now = summary ? summaryTime : VpcsReferralHours.now();
            if (!ready(row, sources, now, enabled)) {
                continue;
            }
            if (simulate && testOutcomes == null) {
                // Capture stops before invoking either native email transport.
                settleOutcome(row, 'Captured', now, accepted, captured);
                continue;
            }
            if (summary) {
                summaryRows.add(row);
                continue;
            }
            if (!APEX_ACTIONS.contains(row.Action_Name__c) && testOutcomes == null) {
                nativeRows.add(row);
                continue;
            }
            Id sourceId = VpcsNotificationEvent.recordId(row.Action_Record_Id__c);
            String outcome = 'Held';
            try {
                outcome = testOutcomes != null ? testOutcomes.get(row.Id) :
                    VpcsReferralProducers.dispatchEmail(row.Action_Name__c, sources.leads.get(sourceId),
                        sources.opportunities.get(sourceId), row.Payload__c, VpcsReferralDeliveryPolicy.pacificEvent(row.Notification_Event__r));
            } catch (Exception uncertain) {
                // The send boundary may have accepted before returning a failure.
            }
            settleOutcome(row, outcome, now, accepted, captured);
        }
        dispatchNative(nativeRows, sources, accepted, captured);
        dispatchRoutingSummary(summaryRows, sources, accepted, captured);
        updateRows(updates);
        recordSettledHandoffs(updates, accepted, captured);
        reportHeld(updates);
    }

    private static void dispatchRoutingSummary(
        List<Vpcs_Notification_Email__c> rows, Sources sources,
        Map<Id, Datetime> accepted, Map<Id, Datetime> captured
    ) {
        if (rows.isEmpty()) {
            return;
        }
        String summaryKey = rows[0].Summary_Group__c;
        if (summaryKey == null) {
            throw new VpcsNotificationEvent.WriteException('A routing summary requires its durable group.');
        }
        String audience = summaryKey.substringAfterLast(':');
        String recipient = audience == SHARED_AUDIENCE ? SHARED_INBOX : null;
        loadRelatedRoutingTasks(sources, rows);
        Map<Id, Task> tasksById = new Map<Id, Task>();
        Boolean includesPacific = false;
        List<Vpcs_Notification_Email__c> included = new List<Vpcs_Notification_Email__c>();
        for (Vpcs_Notification_Email__c row : rows) {
            Id source = VpcsNotificationEvent.recordId(row.Action_Record_Id__c);
            if (row.Summary_Group__c != summaryKey || !currentRelatedRecord(row, sources, source, ROUTING_EXCEPTION)) {
                cancel(row);
                continue;
            }
            if (audience != SHARED_AUDIENCE) {
                VpcsCustomerRouting.Route route = routingRoute(sources, source);
                if (route.admin != audience) {
                    cancel(row);
                    continue;
                }
                recipient = route.binding?.notificationEmail;
            }
            Task current = sources.routingTasks.get(VpcsNotificationEvent.recordId(row.Related_Record_Id__c));
            tasksById.put(current.Id, current);
            included.add(row);
            includesPacific = includesPacific || VpcsReferralDeliveryPolicy.pacificEvent(row.Notification_Event__r);
        }
        if (included.isEmpty()) {
            return;
        }
        Datetime handoff = VpcsReferralHours.now();
        String outcome = 'Held';
        if (!String.isBlank(recipient)) {
            try {
                List<Id> taskIds = new List<Id>(tasksById.keySet());
                taskIds.sort();
                List<Task> orderedTasks = new List<Task>();
                for (Id taskId : taskIds) {
                    orderedTasks.add(tasksById.get(taskId));
                }
                if (Test.isRunningTest() && testSummaryOutcomes != null) {
                    testSummaryTasks.put(recipient, taskIds);
                    outcome = testSummaryOutcomes.get(recipient);
                } else if (Test.isRunningTest() && testOutcomes != null) {
                    outcome = testOutcomes.get(included[0].Id);
                } else {
                    outcome = VpcsReferralProducers.dispatchRoutingSummary(recipient, orderedTasks, includesPacific);
                }
            } catch (Exception uncertain) {
                // Hold only this recipient's included intents when the summary outcome is uncertain.
            }
        }
        for (Vpcs_Notification_Email__c row : included) {
            settleOutcome(row, outcome, handoff, accepted, captured);
        }
    }

    private static void recordSettledHandoffs(
        List<Vpcs_Notification_Email__c> settled, Map<Id, Datetime> accepted, Map<Id, Datetime> captured
    ) {
        if (accepted.isEmpty() && captured.isEmpty()) {
            return;
        }
        // Salesforce queues the native email until commit. Keep the queued handoff and its
        // row receipt outside a rollback of the separate Event, Lead, and escalation updates.
        Savepoint receiptSaved = Database.setSavepoint();
        try {
            VpcsNotificationEvent.recordEmailSuccess(accepted);
            VpcsNotificationEvent.recordEmailCaptured(captured);
        } catch (Exception failure) {
            Database.rollback(receiptSaved);
            Set<Id> events = new Set<Id>(accepted.keySet());
            events.addAll(captured.keySet());
            try {
                VpcsNotificationEvent.markClockReconciliation(events);
                List<Vpcs_Notification_Email__c> attention = new List<Vpcs_Notification_Email__c>();
                for (Vpcs_Notification_Email__c row : settled) {
                    if (events.contains(row.Notification_Event__c) &&
                        (row.Status__c == 'Accepted' || row.Status__c == 'Captured')) {
                        attention.add(new Vpcs_Notification_Email__c(Id=row.Id,
                            Result_Reason__c='Handoff recorded. The referral clock requires reconciliation.'));
                    }
                }
                Database.update(attention, false, AccessLevel.SYSTEM_MODE);
            } catch (Exception reportingFailure) {
                System.debug(LoggingLevel.WARN, 'Email handoff receipt saved; clock reconciliation annotation failed.');
            }
        }
    }

    private static void dispatchNative(
        List<Vpcs_Notification_Email__c> rows, Sources sources,
        Map<Id, Datetime> accepted, Map<Id, Datetime> captured
    ) {
        if (rows.isEmpty()) {
            return;
        }
        List<Map<String, Object>> inputs = new List<Map<String, Object>>();
        List<Vpcs_Notification_Email__c> readyRows = new List<Vpcs_Notification_Email__c>();
        List<VpcsRegionalAdminEmailRecipients.Request> adminRequests = new List<VpcsRegionalAdminEmailRecipients.Request>();
        Map<Integer, Integer> adminIndex = new Map<Integer, Integer>();
        for (Vpcs_Notification_Email__c row : rows) {
            try {
                Map<String, Object> input = String.isBlank(row.Payload__c) ? new Map<String, Object>() :
                    (Map<String, Object>) JSON.deserializeUntyped(row.Payload__c);
                if (input.containsKey('attachmentIds')) {
                    List<String> attachments = new List<String>();
                    for (Object item : (List<Object>) input.get('attachmentIds')) {
                        attachments.add((String) item);
                    }
                    input.put('attachmentIds', attachments);
                }
                input.put('actionName', row.Action_Name__c);
                input.put('recordId', row.Action_Record_Id__c);
                if (row.Related_Record_Id__c == null) {
                    input.remove('relatedRecordId');
                } else {
                    input.put('relatedRecordId', row.Related_Record_Id__c);
                }
                Boolean recomputeAdmin = (Boolean) input.remove('resolveRegionalAdmin') == true;
                String operationalCopy = (String) input.remove('operationalCopy');
                Id source = VpcsNotificationEvent.recordId(row.Action_Record_Id__c);
                String role = row.Notification_Event__r.Recipient_Role__c;
                if (recomputeAdmin && role == 'ADMIN') {
                    VpcsRegionalAdminEmailRecipients.Request request = new VpcsRegionalAdminEmailRecipients.Request();
                    request.customerId = source;
                    request.operationalCopy = operationalCopy;
                    adminIndex.put(inputs.size(), adminRequests.size());
                    adminRequests.add(request);
                } else if (input.containsKey('emailAddresses') && (role == 'AGENT' || role == 'LENDER')) {
                    input.put('emailAddresses', currentEmailAddress(row.Action_Name__c, role,
                        sources.leads.get(source), sources.opportunities.get(source)));
                }
                inputs.add(input);
                readyRows.add(row);
            } catch (Exception invalidPayload) {
                hold(row, 'The stored email action parameters could not be read.');
            }
        }
        if (readyRows.isEmpty()) {
            return;
        }
        if (!adminRequests.isEmpty()) {
            List<VpcsRegionalAdminEmailRecipients.Result> addresses =
                VpcsRegionalAdminEmailRecipients.resolve(adminRequests);
            for (Integer index : adminIndex.keySet()) {
                inputs[index].put('emailAddresses', addresses[adminIndex.get(index)].addresses);
            }
        }
        Set<Id> changedAttachments = changedClosingAttachments(readyRows, inputs, sources);
        loadRelatedForms(sources, readyRows);
        Set<Id> changedAddresses = changedPartnerAddresses(readyRows, sources);
        for (Integer index = readyRows.size() - 1; index >= 0; index--) {
            Vpcs_Notification_Email__c row = readyRows[index];
            if (changedAttachments.contains(row.Id)) {
                hold(row, 'An expected closing attachment changed or is unavailable.');
            } else if (changedAddresses.contains(row.Id)) {
                hold(row, 'The assigned partner email changed before native handoff.');
            } else if (!currentRelatedRecord(row, sources, VpcsNotificationEvent.recordId(row.Action_Record_Id__c),
                row.Notification_Event__r.Kind__c)) {
                cancel(row);
            } else {
                continue;
            }
            readyRows.remove(index);
            inputs.remove(index);
        }
        if (readyRows.isEmpty()) {
            return;
        }
        Datetime handoff;
        List<Invocable.Action.Result> results;
        List<String> capabilities = new List<String>();
        try {
            Invocable.Action action = Invocable.Action.createCustomAction('flow', DISPATCH_FLOW);
            handoff = VpcsReferralHours.now();
            if (!dispatchEnabled()) {
                for (Vpcs_Notification_Email__c row : readyRows) {
                    defer(row, handoff.addMinutes(5));
                }
                return;
            }
            for (Integer index = 0; index < readyRows.size(); index++) {
                Vpcs_Notification_Email__c row = readyRows[index];
                String capability = VpcsNotificationEmailGate.arm(row.Id, row.Action_Name__c,
                    row.Action_Record_Id__c, row.Related_Record_Id__c,
                    VpcsReferralDeliveryPolicy.pacificEvent(row.Notification_Event__r));
                capabilities.add(capability);
                inputs[index].put('deliveryId', String.valueOf(row.Id));
                inputs[index].put('dispatchCapability', capability);
            }
            action.setInvocations(inputs);
            handoff = VpcsReferralHours.now();
            results = action.invoke();
        } catch (Exception uncertain) {
            // Every submitted interview requires reconciliation when an invocation fails ambiguously.
        } finally {
            VpcsNotificationEmailGate.disarm(capabilities);
        }
        for (Integer index = 0; index < readyRows.size(); index++) {
            String outcome = 'Held';
            if (results != null && results.size() == readyRows.size() && results[index].isSuccess()) {
                Map<String, Object> outputs = results[index].getOutputParameters();
                if (outputs != null) {
                    if ((Boolean) outputs.get('captured') == true) {
                        outcome = 'Captured';
                    } else if ((Boolean) outputs.get('handedOff') == true) {
                        outcome = 'Accepted';
                    } else if ((Boolean) outputs.get('deferred') == true) {
                        outcome = 'Deferred';
                    }
                }
            }
            settleOutcome(readyRows[index], outcome, handoff, accepted, captured);
        }
    }

    private static Set<Id> changedPartnerAddresses(List<Vpcs_Notification_Email__c> rows, Sources sources) {
        Map<Id, Id> partnerByDelivery = new Map<Id, Id>();
        for (Vpcs_Notification_Email__c row : rows) {
            String role = row.Notification_Event__r.Recipient_Role__c;
            if (role == 'AGENT' || role == 'LENDER') {
                partnerByDelivery.put(row.Id, VpcsNotificationEvent.recordId(row.Notification_Event__r.Partner_Record_Id__c));
            }
        }
        Set<Id> changed = new Set<Id>();
        if (partnerByDelivery.isEmpty()) {
            return changed;
        }
        Set<Id> partners = new Set<Id>(partnerByDelivery.values());
        Map<Id, Account> contacts = new Map<Id, Account>([
            SELECT Id, PersonEmail FROM Account WHERE Id IN :partners WITH SYSTEM_MODE
        ]);
        for (Vpcs_Notification_Email__c row : rows) {
            Id partner = partnerByDelivery.get(row.Id);
            if (partner != null) {
                Id source = VpcsNotificationEvent.recordId(row.Action_Record_Id__c);
                String expected = currentEmailAddress(row.Action_Name__c, row.Notification_Event__r.Recipient_Role__c,
                    sources.leads.get(source), sources.opportunities.get(source));
                String currentEmail = Test.isRunningTest() && testRefreshedPartnerEmails != null
                    ? testRefreshedPartnerEmails.get(partner) : contacts.get(partner)?.PersonEmail;
                if (!matchedEmail(expected, currentEmail)) {
                    changed.add(row.Id);
                }
            }
        }
        return changed;
    }

    private static Set<Id> changedClosingAttachments(
        List<Vpcs_Notification_Email__c> rows, List<Map<String, Object>> inputs, Sources sources
    ) {
        Set<Id> changed = new Set<Id>();
        Set<Id> versionIds = new Set<Id>();
        Set<Id> partnerIds = new Set<Id>();
        Map<Id, Set<Id>> versionsByRow = new Map<Id, Set<Id>>();
        Map<Id, Id> partnerByRow = new Map<Id, Id>();
        for (Integer index = 0; index < rows.size(); index++) {
            Vpcs_Notification_Email__c row = rows[index];
            if (row.Notification_Event__r.Kind__c != 'CLOSED_ADMIN' || !inputs[index].containsKey('attachmentIds')) {
                continue;
            }
            Id sourceId = VpcsNotificationEvent.recordId(row.Action_Record_Id__c);
            Id partner = sources.opportunities.get(sourceId)?.Agent__c;
            if (partner == null) {
                changed.add(row.Id);
                continue;
            }
            partnerIds.add(partner);
            partnerByRow.put(row.Id, partner);
            Set<Id> requested = new Set<Id>();
            for (String value : (List<String>) inputs[index].get('attachmentIds')) {
                Id id = VpcsNotificationEvent.recordId(value);
                if (id == null || !value.startsWith('068')) {
                    changed.add(row.Id);
                } else {
                    requested.add(id);
                }
            }
            versionsByRow.put(row.Id, requested);
            versionIds.addAll(requested);
        }
        if (versionIds.isEmpty()) {
            return changed;
        }
        Map<Id, ContentVersion> versions = new Map<Id, ContentVersion>([
            SELECT Id, ContentDocumentId FROM ContentVersion WHERE Id IN :versionIds AND IsLatest=true WITH SYSTEM_MODE
        ]);
        Set<Id> documentIds = new Set<Id>();
        for (ContentVersion version : versions.values()) {
            documentIds.add(version.ContentDocumentId);
        }
        Map<Id, Set<Id>> linked = new Map<Id, Set<Id>>();
        if (!documentIds.isEmpty()) {
            for (ContentDocumentLink link : [
                SELECT LinkedEntityId, ContentDocumentId FROM ContentDocumentLink
                WHERE LinkedEntityId IN :partnerIds AND ContentDocumentId IN :documentIds WITH SYSTEM_MODE
            ]) {
                if (!linked.containsKey(link.LinkedEntityId)) {
                    linked.put(link.LinkedEntityId, new Set<Id>());
                }
                linked.get(link.LinkedEntityId).add(link.ContentDocumentId);
            }
        }
        for (Id rowId : versionsByRow.keySet()) {
            Set<Id> partnerDocuments = linked.get(partnerByRow.get(rowId));
            for (Id versionId : versionsByRow.get(rowId)) {
                Id documentId = versions.get(versionId)?.ContentDocumentId;
                if (documentId == null || partnerDocuments == null || !partnerDocuments.contains(documentId)) {
                    changed.add(rowId);
                }
            }
        }
        return changed;
    }

    private static String assignedPartnerEmail(String role, Lead lead, Opportunity opportunity) {
        if (role == 'LENDER') {
            return lead == null ? opportunity.Lender__r?.PersonEmail : lead.Lender__r?.PersonEmail;
        }
        return lead == null ? opportunity.Agent__r?.PersonEmail : lead.Agent__r?.PersonEmail;
    }

    private static Boolean matchedEmail(String expected, String currentEmail) {
        return !String.isBlank(expected) && !String.isBlank(currentEmail)
            && expected.trim().equalsIgnoreCase(currentEmail.trim());
    }

    private static String currentEmailAddress(String action, String role, Lead lead, Opportunity opportunity) {
        if (action == 'DAILY_STATUS' || action == 'EMAIL_SIMPLE') {
            return assignedPartnerEmail(role, lead, opportunity);
        }
        if (role == 'LENDER') {
            return lead == null ? opportunity.Related_Lender_Email__c : lead.Lender_Email__c;
        }
        return lead == null ? opportunity.Related_Agent_Email__c : lead.Agent_Email__c;
    }

    private static void settleOutcome(
        Vpcs_Notification_Email__c row, String outcome, Datetime now,
        Map<Id, Datetime> accepted, Map<Id, Datetime> captured
    ) {
        if (outcome == 'Accepted') {
            row.Status__c = 'Accepted';
            row.Released_At__c = now;
            row.Result_Reason__c = null;
            row.Payload__c = null;
            rememberEarlier(accepted, row.Notification_Event__c, now);
        } else if (outcome == 'Captured') {
            row.Status__c = 'Captured';
            row.Captured_At__c = now;
            row.Result_Reason__c = null;
            row.Payload__c = null;
            rememberEarlier(captured, row.Notification_Event__c, now);
        } else if (outcome == 'Deferred') {
            defer(row, VpcsReferralHours.now().addMinutes(5));
        } else if (outcome == 'Canceled') {
            cancel(row);
        } else {
            hold(row, 'Email handoff did not report success. Reconcile before any resend.');
        }
    }

    private static void rememberEarlier(Map<Id, Datetime> outcomes, Id id, Datetime now) {
        if (!outcomes.containsKey(id) || now < outcomes.get(id)) {
            outcomes.put(id, now);
        }
    }

    private static void defer(Vpcs_Notification_Email__c row, Datetime nextAt) {
        row.Status__c = 'Pending';
        row.Claim_Job_Id__c = null;
        row.Next_Eligible_At__c = nextAt;
        row.Result_Reason__c = null;
    }

    private static void cancel(Vpcs_Notification_Email__c row) {
        row.Status__c = 'Canceled';
        row.Result_Reason__c = 'Customer eligibility, status, assignment, or recipient no longer matches.';
        row.Payload__c = null;
    }

    private static void hold(Vpcs_Notification_Email__c row, String reason) {
        row.Status__c = 'Held';
        row.Result_Reason__c = reason;
    }

    private static void updateRows(List<Vpcs_Notification_Email__c> rows) {
        if (!rows.isEmpty()) {
            update as system rows;
        }
    }

    private static void reportHeld(List<Vpcs_Notification_Email__c> rows) {
        Set<Id> events = new Set<Id>();
        for (Vpcs_Notification_Email__c row : rows) {
            if (row.Status__c == 'Held') {
                events.add(row.Notification_Event__c);
            }
        }
        if (!events.isEmpty()) {
            Savepoint beforeReporting = Database.setSavepoint();
            try {
                VpcsNotificationEvent.recordOutcomeIssue(events);
            } catch (Exception reportingFailure) {
                Database.rollback(beforeReporting);
                System.debug(LoggingLevel.WARN, 'Held email rows saved; notification issue reporting failed.');
            }
        }
    }

    private static void lockSourceLeads(Set<Id> ids) {
        Set<Id> leads = new Set<Id>();
        for (Id sourceId : sourceIds(ids)) {
            if (sourceId.getSObjectType() == Lead.SObjectType) {
                leads.add(sourceId);
            }
        }
        if (!leads.isEmpty()) {
            Database.queryWithBinds('SELECT Id FROM Lead WHERE Id IN :leadIds FOR UPDATE',
                new Map<String, Object>{'leadIds' => leads}, AccessLevel.SYSTEM_MODE);
        }
    }

    @TestVisible
    private static void holdClaims(Id job, Set<Id> ids) {
        if (job == null || ids == null || ids.isEmpty()) {
            return;
        }
        lockSourceLeads(ids);
        List<Vpcs_Notification_Email__c> updates = new List<Vpcs_Notification_Email__c>();
        for (Vpcs_Notification_Email__c row : [
            SELECT Id, Notification_Event__c, Status__c, Claim_Job_Id__c FROM Vpcs_Notification_Email__c
            WHERE Id IN :ids WITH SYSTEM_MODE FOR UPDATE
        ]) {
            if (row.Status__c == 'Processing' && VpcsNotificationEvent.recordId(row.Claim_Job_Id__c) == job) {
                hold(row, 'Email claim did not settle. Reconcile before any resend.');
                updates.add(row);
            }
        }
        updateRows(updates);
        reportHeld(updates);
    }

    private static void holdExpiredClaims() {
        Datetime cutoff = VpcsReferralHours.now().addDays(-1);
        Map<Id, Set<Id>> byJob = new Map<Id, Set<Id>>();
        Set<Id> malformed = new Set<Id>();
        for (Vpcs_Notification_Email__c row : [
            SELECT Id, Claim_Job_Id__c FROM Vpcs_Notification_Email__c WHERE Status__c = 'Processing'
            AND Last_Attempt_At__c < :cutoff WITH SYSTEM_MODE LIMIT 200
        ]) {
            Id job = VpcsNotificationEvent.recordId(row.Claim_Job_Id__c);
            if (job == null || !row.Claim_Job_Id__c.startsWith('707')) {
                malformed.add(row.Id);
                continue;
            }
            if (!byJob.containsKey(job)) {
                byJob.put(job, new Set<Id>());
            }
            byJob.get(job).add(row.Id);
        }
        if (byJob.isEmpty() && malformed.isEmpty()) {
            return;
        }
        Set<Id> jobIds = byJob.keySet();
        Set<Id> active = new Map<Id, AsyncApexJob>([
            SELECT Id FROM AsyncApexJob WHERE Id IN :jobIds
            AND Status IN ('Queued', 'Holding', 'Preparing', 'Processing') WITH SYSTEM_MODE
        ]).keySet();
        Set<Id> expired = new Set<Id>(malformed);
        for (Id job : jobIds) {
            if (!active.contains(job)) {
                expired.addAll(byJob.get(job));
            }
        }
        lockSourceLeads(expired);
        List<Vpcs_Notification_Email__c> updates = new List<Vpcs_Notification_Email__c>();
        for (Vpcs_Notification_Email__c row : [
            SELECT Id, Notification_Event__c, Status__c, Claim_Job_Id__c, Last_Attempt_At__c FROM Vpcs_Notification_Email__c
            WHERE Id IN :expired WITH SYSTEM_MODE FOR UPDATE
        ]) {
            Id job = VpcsNotificationEvent.recordId(row.Claim_Job_Id__c);
            Boolean sameClaim = (job == null || !row.Claim_Job_Id__c.startsWith('707'))
                ? malformed.contains(row.Id) : byJob.get(job)?.contains(row.Id) == true;
            if (row.Status__c == 'Processing' && row.Last_Attempt_At__c < cutoff && sameClaim) {
                hold(row, 'Email claim expired. Reconcile before any resend.');
                updates.add(row);
            }
        }
        updateRows(updates);
        reportHeld(updates);
    }
}
