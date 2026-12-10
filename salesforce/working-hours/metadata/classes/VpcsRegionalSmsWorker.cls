/** Native SMS automation uses explicit system-mode operations on already-qualified CRM events. */
public without sharing class VpcsRegionalSmsWorker implements Queueable, Database.AllowsCallouts {
    // RestClient uses Salesforce's 10-second default. Ten posts stay below its 120-second transaction ceiling.
    private static final Set<String> DAILY_LEAD_STATUSES = new Set<String>{
        'New:_Not_Contacted','New:_Attempted','Contacted:_Interviewing','Contacted:_Future Lead'
    };
    private static final Set<String> DAILY_OPP_STAGES = new Set<String>{
        'Tracking 6+','Tracking 3-6','Tracking 1-2','Tracking <1','Under Contract'
    };
    private static final String PROOF_REVIEW = 'The current inactive agent has no verified assignment. Regional owner review required.';
    private final Set<Id> messageIds;
    private final Boolean wakeLegacy;
    @TestVisible private static Callable testHook;

    private VpcsRegionalSmsWorker(Set<Id> messageIds, Boolean wakeLegacy) {
        this.messageIds = messageIds;
        this.wakeLegacy = wakeLegacy;
    }

    public void execute(QueueableContext context) {
        // Settle abandoned claims and preserve a requested legacy wake in a fresh transaction.
        System.attachFinalizer(new VpcsRegionalSmsWake(messageIds, wakeLegacy));
        settle(context.getJobId(), messageIds);
    }

    @TestVisible
    private static void settle(Id jobId, Set<Id> messageIds) {
        if (jobId == null) {
            return;
        }
        List<SMS_Message_Queue__c> rows = [
            SELECT Id, Event_Key__c, To_Phone_Number__c, From_Phone_Number__c, Message__c,
                   Related_Lead__c, Related_Opportunity__c, Related_Opportunity__r.Referral_Held__c, Related_Partner__c, Claim_Job_Id__c,
                   Expected_Next_Contact__c, Notification_Event__c, Eligible_At__c,
                   Retry_Count__c, Last_Attempt_At__c, Error_Message__c, Referral_Email_Fallback_Pending__c
            FROM SMS_Message_Queue__c
            WHERE Id IN :messageIds AND Event_Key__c != null AND Status__c = 'Processing' WITH SYSTEM_MODE
        ];
        List<SMS_Message_Queue__c> owned = new List<SMS_Message_Queue__c>();
        MessagingService service = new MessagingService(new OpenPhoneClient('OpenPhone', false, new NullLogger()));
        List<VpcsRegionalRoutingExceptions.Issue> issues = new List<VpcsRegionalRoutingExceptions.Issue>();
        Boolean governed = VpcsReferralPolicy.enabled();
        Map<Id, Datetime> handoffAtByRow = new Map<Id, Datetime>();
        Set<Id> uncertainRows = new Set<Id>();
        for (SMS_Message_Queue__c row : rows) {
            if (claimJobId(row.Claim_Job_Id__c) != jobId) {
                continue;
            }
            owned.add(row);
            row.Success__c = false;
            row.Status__c = 'Held';
            row.Error_Message__c = 'Provider outcome requires reconciliation before any resend.';
            Lead lead = findLead(row.Related_Lead__c);
            Opportunity opportunity = findOpportunity(row.Related_Opportunity__c);
            Vpcs_Notification_Event__c enrolled = governed ? findEvent(row.Notification_Event__c) : null;
            VpcsReferralHours.Calendar calendar = governed ? VpcsReferralDeliveryPolicy.eventCalendar(enrolled,
                lead == null ? opportunity?.Destination_State__c : lead.Destination_State__c) : null;
            if (governed && obsoleteAcceptance(row, lead)) continue;
            if (!isCurrent(row, lead, opportunity, governed)) {
                row.Error_Message__c = 'Customer eligibility, region, or partner changed after queueing.';
                if (lead != null && !VpcsCustomerRouting.isSpam(lead)) {
                    issues.add(new VpcsRegionalRoutingExceptions.Issue(lead.Id, VpcsCustomerRouting.forLead(lead),
                        VpcsRegionalRoutingExceptions.Reason.STALE_SMS_CONTEXT));
                } else if (opportunity != null) {
                    issues.add(new VpcsRegionalRoutingExceptions.Issue(opportunity.Id,
                        VpcsCustomerRouting.forOpportunity(opportunity), VpcsRegionalRoutingExceptions.Reason.STALE_SMS_CONTEXT));
                }
                continue;
            }

            if (!VpcsRegionalDispatchControl.enabled()) {
                row.Error_Message__c = 'Regional dispatch paused after this message was claimed. No provider request was made.';
                Id customerId = lead == null ? opportunity.Id : lead.Id;
                issues.add(new VpcsRegionalRoutingExceptions.Issue(customerId, null,
                    VpcsRegionalRoutingExceptions.Reason.DISPATCH_PAUSED));
                continue;
            }
            Id customerId = lead == null ? opportunity.Id : lead.Id;
            VpcsCustomerRouting.Route currentRoute = lead == null
                ? VpcsCustomerRouting.forOpportunity(opportunity) : VpcsCustomerRouting.forLead(lead);
            String event = row.Event_Key__c.split(':')[1];
            if (governed && !ready(row, enrolled, lead, opportunity,
                calendar, VpcsReferralHours.now(), true)) {
                if (row.Status__c == 'Held') {
                    issues.add(new VpcsRegionalRoutingExceptions.Issue(customerId, currentRoute, holdReason(row)));
                }
                continue;
            }
            String body;
            try {
                body = currentBody(row, event, lead, currentRoute);
            } catch (Exception renderFailure) {
                // Template failures are recorded below without logging template or customer content.
            }
            if (String.isBlank(body) || body.length() > 32768) {
                row.Error_Message__c = 'The current message could not be rendered. No provider request was made.';
                issues.add(new VpcsRegionalRoutingExceptions.Issue(customerId, currentRoute,
                    VpcsRegionalRoutingExceptions.Reason.SMS_DELIVERY_FAILURE));
                continue;
            }

            if (governed) {
                if (Test.isRunningTest() && testHook != null) {
                    testHook.call('afterRender', new Map<String, Object>{'row' => row});
                }
                // Rendering can query records or templates. Read current delivery facts again
                // after it finishes, without holding locks across the provider request.
                lead = findLead(row.Related_Lead__c);
                opportunity = findOpportunity(row.Related_Opportunity__c);
                if (obsoleteAcceptance(row, lead)) continue;
                if (!isCurrent(row, lead, opportunity, true)) {
                    row.Error_Message__c = 'Customer eligibility, region, or partner changed after queueing.';
                    issues.add(new VpcsRegionalRoutingExceptions.Issue(customerId, null,
                        VpcsRegionalRoutingExceptions.Reason.STALE_SMS_CONTEXT));
                    continue;
                }
                enrolled = findEvent(row.Notification_Event__c);
                calendar = VpcsReferralDeliveryPolicy.eventCalendar(enrolled,
                    lead == null ? opportunity?.Destination_State__c : lead.Destination_State__c);
                if (!ready(row, enrolled, lead, opportunity,
                    calendar, VpcsReferralHours.now(), true)) {
                    if (row.Status__c == 'Held') {
                        issues.add(new VpcsRegionalRoutingExceptions.Issue(customerId, null, holdReason(row)));
                    }
                    continue;
                }
                if (event != 'STATUS') {
                    body = currentBody(row, event, lead, VpcsCustomerRouting.forLead(lead));
                    if (String.isBlank(body) || body.length() > 32768) {
                        row.Error_Message__c = 'The current message could not be rendered. No provider request was made.';
                        issues.add(new VpcsRegionalRoutingExceptions.Issue(customerId, null,
                            VpcsRegionalRoutingExceptions.Reason.SMS_DELIVERY_FAILURE));
                        continue;
                    }
                }
            }

            row.Message__c = body;
            SendSMSRequest request = new SendSMSRequest();
            request.toPhoneNumber = row.To_Phone_Number__c;
            request.fromPhoneNumber = row.From_Phone_Number__c;
            request.message = row.Message__c;
            if (governed && !VpcsRegionalDispatchControl.enabled()) {
                row.Error_Message__c = 'Regional dispatch paused before the provider request. No provider request was made.';
                issues.add(new VpcsRegionalRoutingExceptions.Issue(customerId, null,
                    VpcsRegionalRoutingExceptions.Reason.DISPATCH_PAUSED));
                continue;
            }
            // A delivery receipt can arrive after enrollment or reservation. Only the exact
            // initial text for this assignment can switch this reminder to email-only delivery.
            if (governed && event == 'PORTAL_REMINDER') {
                String initialKey = lead.Id + ':' + VpcsReferralAssignment.token('INITIAL_AGENT', lead) + ':' + lead.Agent__c;
                if (VpcsReferralSms.rejectedInitials(new Set<String>{initialKey}).contains(initialKey)) {
                    row.Status__c = 'Canceled';
                    row.Error_Message__c = 'Initial SMS failed for this assignment. Continuing by email.';
                    continue;
                }
            }
            Datetime attemptedAt = VpcsReferralHours.now();
            // Recheck after rendering and before every request in the bounded worker batch.
            if (governed && !windowOpen(calendar, attemptedAt)) {
                VpcsReferralSms.defer(row, calendar, attemptedAt);
                continue;
            }
            if (governed) {
                row.Last_Attempt_At__c = attemptedAt;
            }
            try {
                SendMessageResult result = service.sendSMS(request);
                Datetime acknowledgedAt = VpcsReferralHours.now();
                if (result != null && result.success == true && result.status == 'Captured' &&
                    String.isBlank(result.messageId)) {
                    row.Status__c = 'Captured';
                    row.Error_Message__c = null;
                    handoffAtByRow.put(row.Id, acknowledgedAt);
                } else if (governed && definitiveRejection(result)) {
                    row.Status__c = 'Error';
                    row.Provider_Status__c = result.success == true ? result.status : 'rejected';
                    row.Message_Id__c = result.messageId;
                    row.Sent_At__c = result.createdAt;
                    row.Referral_Email_Fallback_Pending__c = event == 'INITIAL_AGENT';
                    row.Error_Message__c = 'Provider rejected the SMS. No automatic SMS retry.';
                    issues.add(new VpcsRegionalRoutingExceptions.Issue(customerId, currentRoute,
                        VpcsRegionalRoutingExceptions.Reason.SMS_DELIVERY_FAILURE));
                } else if (result != null && result.success == true && !String.isBlank(result.messageId)) {
                    row.Success__c = true;
                    row.Status__c = 'Sent';
                    row.Message_Id__c = result.messageId;
                    row.Provider_Status__c = result.status;
                    row.Sent_At__c = result.createdAt;
                    row.Error_Message__c = null;
                    Datetime providerAt = result.createdAt;
                    // Trust the provider clock only inside this observed request/acknowledgment interval.
                    handoffAtByRow.put(row.Id, providerAt != null && providerAt >= attemptedAt && providerAt <= acknowledgedAt
                        ? providerAt : acknowledgedAt);
                }
            } catch (Exception outcomeUnknown) {
                // A thrown transport failure can occur after the provider accepted the request.
            }
            if (row.Status__c == 'Held') {
                uncertainRows.add(row.Id);
                issues.add(new VpcsRegionalRoutingExceptions.Issue(customerId, currentRoute,
                    VpcsRegionalRoutingExceptions.Reason.UNCERTAIN_SMS_OUTCOME));
            }
        }
        List<Database.SaveResult> results = Database.update(owned, false, AccessLevel.SYSTEM_MODE);
        List<LogService.AppLogData> warnings = new List<LogService.AppLogData>();
        Map<Id, Datetime> accepted = new Map<Id, Datetime>();
        Map<Id, Datetime> captured = new Map<Id, Datetime>();
        Set<Id> uncertainEvents = new Set<Id>();
        Set<Id> rejections = new Set<Id>();
        for (Integer index = 0; index < results.size(); index++) {
            SMS_Message_Queue__c row = owned[index];
            if (!results[index].isSuccess()) {
                warnings.add(warning('Could not settle regional SMS claim; keep held for reconciliation. Queue row ' + row.Id));
            } else if (governed) {
                if (row.Referral_Email_Fallback_Pending__c == true) {
                    rejections.add(row.Id);
                } else if (uncertainRows.contains(row.Id)) {
                    uncertainEvents.add(row.Notification_Event__c);
                } else if (handoffAtByRow.containsKey(row.Id)) {
                    Map<Id, Datetime> handoffs = row.Status__c == 'Sent' ? accepted : captured;
                    Datetime at = handoffAtByRow.get(row.Id);
                    Datetime prior = handoffs.get(row.Notification_Event__c);
                    if (prior == null || at < prior) {
                        handoffs.put(row.Notification_Event__c, at);
                    }
                }
            }
        }
        recordHandoffs(accepted, false, warnings);
        recordHandoffs(captured, true, warnings);
        recordOutcomeIssues(uncertainEvents);
        if (!rejections.isEmpty()) {
            Savepoint afterReceipts = Database.setSavepoint();
            try {
                VpcsReferralSms.resumeEmailOnly(rejections);
            } catch (Exception fallbackFailure) {
                Database.rollback(afterReceipts);
                System.debug(LoggingLevel.WARN, 'Rejected SMS receipt saved. Scheduled recovery will retry the email clock.');
            }
        }
        if (!warnings.isEmpty()) {
            try {
                LogService.logData(warnings);
            } catch (Exception loggingFailure) {
                System.debug(LoggingLevel.WARN, 'Could not log regional SMS settlement failures: ' + warnings.size());
            }
        }
        if (!issues.isEmpty()) {
            Savepoint beforeReporting = Database.setSavepoint();
            try {
                VpcsRegionalRoutingExceptions.report(issues);
                if (Test.isRunningTest() && testHook != null) {
                    testHook.call('afterReporting', new Map<String, Object>());
                }
            } catch (Exception reportFailure) {
                Database.rollback(beforeReporting);
                System.debug(LoggingLevel.WARN, 'Regional SMS exception reporting failed after queue settlement.');
            }
        }
    }

    // This exact prefix is produced by MessagingService and OpenPhoneClient from the HTTP
    // response code. Never infer rejection from free-form provider text or log its body.
    @TestVisible
    private static Boolean definitiveRejection(SendMessageResult result) {
        if (result == null) return false;
        if (result.success == true && String.isNotBlank(result.messageId) &&
            (result.status == 'failed' || result.status == 'undelivered')) return true;
        if (result.success != false || result.errorMessage == null) return false;
        String prefix = 'Messaging provider error: OpenPhone API call failed. Status: ';
        if (!result.errorMessage.startsWith(prefix)) return false;
        String code = result.errorMessage.substring(prefix.length()).substringBefore(', Body:');
        return new Set<String>{'400', '401', '403', '404', '422'}.contains(code);
    }

    private static LogService.AppLogData warning(String message) {
        LogService.AppLogData entry = new LogService.AppLogData();
        entry.className = 'VpcsRegionalSmsWorker';
        entry.loggingLevel = 'WARN';
        entry.message = message;
        return entry;
    }

    private static void recordHandoffs(Map<Id, Datetime> handoffs, Boolean captured, List<LogService.AppLogData> warnings) {
        if (handoffs.isEmpty()) {
            return;
        }
        Savepoint beforeHandoffs = Database.setSavepoint();
        try {
            if (captured) {
                VpcsNotificationEvent.recordCaptured(handoffs);
            } else {
                VpcsNotificationEvent.recordSuccess(handoffs);
            }
            if (Test.isRunningTest() && testHook != null) {
                testHook.call('afterHandoffs', new Map<String, Object>());
            }
        } catch (Exception clockFailure) {
            // Retain queue receipts already settled by the provider.
            Database.rollback(beforeHandoffs);
            for (Id eventId : handoffs.keySet()) {
                warnings.add(warning('Settled SMS handoff requires clock reconciliation. Notification event ' + eventId));
            }
            try {
                VpcsNotificationEvent.markClockReconciliation(handoffs.keySet());
            } catch (Exception reconciliationFailure) {
                System.debug(LoggingLevel.WARN, 'SMS handoff receipt saved; clock reconciliation marking failed.');
            }
        }
    }

    private static void recordOutcomeIssues(Set<Id> events) {
        events.remove(null);
        if (events.isEmpty()) {
            return;
        }
        Savepoint heldRowsSaved = Database.setSavepoint();
        try {
            VpcsNotificationEvent.recordOutcomeIssue(events);
        } catch (Exception reportingFailure) {
            Database.rollback(heldRowsSaved);
            System.debug(LoggingLevel.WARN, 'Held SMS receipts saved; notification issue reporting failed.');
        }
    }

    private static Boolean ready(
        SMS_Message_Queue__c row, Vpcs_Notification_Event__c event, Lead lead, Opportunity opportunity,
        VpcsReferralHours.Calendar calendar, Datetime now, Boolean hasOpportunityContext
    ) {
        Id sourceId = row.Related_Lead__c == null ? row.Related_Opportunity__c : row.Related_Lead__c;
        List<String> parts = row.Event_Key__c.split(':');
        if (event == null || !row.Event_Key__c.equals(event.Event_Key__c) || parts.size() < 3 ||
            sourceId == null || VpcsNotificationEvent.recordId(event.Source_Record_Id__c) != sourceId ||
            row.Related_Partner__c == null || VpcsNotificationEvent.recordId(event.Partner_Record_Id__c) != row.Related_Partner__c ||
            !parts[1].equals(event.Kind__c)) {
            row.Status__c = 'Held';
            row.Error_Message__c = 'Working-hours event link requires reconciliation before dispatch.';
            return false;
        }
        if (event.Kind__c == 'INITIAL_AGENT' && lead != null && lead.Status != 'New:_Not_Contacted' && !VpcsReferralDeliveryPolicy.pacificEvent(event)) {
            row.Status__c = 'Canceled';
            row.Error_Message__c = 'Acceptance is no longer needed.';
            return false;
        }
        if (event.Reconciliation_Required__c == true) {
            row.Status__c = 'Held';
            row.Error_Message__c = 'Notification event requires reconciliation before dispatch.';
            return false;
        }
        VpcsNotificationEvent.DispatchState disposition = VpcsNotificationEvent.DispatchState.READY;
        if (VpcsNotificationEvent.concernsReminderClock(event.Kind__c)) {
            disposition = VpcsNotificationEvent.clockDisposition(event, lead, calendar, now);
        } else if ((row.Related_Lead__c != null && !VpcsNotificationEvent.isCurrentSource(event, lead)) ||
            (hasOpportunityContext && row.Related_Opportunity__c != null &&
                !VpcsNotificationEvent.isCurrentSource(event, opportunity))) {
            disposition = VpcsNotificationEvent.DispatchState.STALE;
        }
        if (disposition == VpcsNotificationEvent.DispatchState.STALE) {
            row.Status__c = 'Canceled';
            row.Error_Message__c = 'Notification event context changed after queueing.';
            return false;
        }
        if (event.Kind__c != 'INITIAL_LENDER' && ((lead != null && !VpcsReferralAssignment.eligibleFollowup(lead)) ||
            (opportunity != null && !VpcsReferralAssignment.eligibleFollowup(opportunity)))) {
            row.Status__c = 'Held';
            row.Error_Message__c = PROOF_REVIEW;
            return false;
        }
        if (!windowOpen(calendar, now)) {
            VpcsReferralSms.defer(row, calendar, now);
            return false;
        }
        if (lead?.Referral_Held__c == true || opportunity?.Referral_Held__c == true || row.Related_Opportunity__r?.Referral_Held__c == true) {
            VpcsReferralSms.defer(row, calendar, now);
            row.Error_Message__c = 'Deferred while the Customer Lead is on notification hold.';
            return false;
        }
        Datetime eligible = row.Eligible_At__c;

        if (disposition == VpcsNotificationEvent.DispatchState.DEFERRED) {
            Datetime due = lead?.Referral_Clock_Due_At__c > now ? lead.Referral_Clock_Due_At__c : now.addMinutes(5);
            if (eligible == null || due > eligible) {
                eligible = due;
            }
        }
        if (eligible != null && eligible > now) {
            VpcsReferralSms.defer(row, calendar, now);
            row.Eligible_At__c = eligible;
            return false;
        }
        return true;
    }

    private static VpcsRegionalRoutingExceptions.Reason holdReason(SMS_Message_Queue__c row) {
        return row.Error_Message__c == PROOF_REVIEW ? VpcsRegionalRoutingExceptions.Reason.UNVERIFIED_AGENT_ASSIGNMENT :
            VpcsRegionalRoutingExceptions.Reason.STALE_SMS_CONTEXT;
    }

    private static Boolean obsoleteAcceptance(SMS_Message_Queue__c row, Lead lead) {
        if (lead == null || row.Notification_Event__c == null || row.Event_Key__c == null) return false;
        List<String> parts = row.Event_Key__c.split(':');
        if (parts.size() < 3 || !VpcsNotificationEvent.concernsReminderClock(parts[1])) return false;
        Boolean superseded = String.isNotBlank(lead.Referral_Offer_Response__c) || row.Related_Partner__c != lead.Agent__c ||
            (parts[1] == 'INITIAL_AGENT' && lead.Status != 'New:_Not_Contacted' && !VpcsReferralDeliveryPolicy.pacific(lead, null)) ||
            (parts[1] == 'PORTAL_REMINDER' && lead.Status != 'New:_Not_Contacted' && lead.Status != 'Urgent');
        if (!superseded) return false;
        row.Status__c = 'Canceled';
        row.Error_Message__c = 'Acceptance is no longer needed.';
        return true;
    }

    private static Boolean windowOpen(VpcsReferralHours.Calendar calendar, Datetime now) {
        return calendar != null && calendar.isWithin(now);
    }

    private static Vpcs_Notification_Event__c findEvent(Id eventId) {
        return findEvents(new Set<Id>{eventId}).get(eventId);
    }

    private static Map<Id, Vpcs_Notification_Event__c> findEvents(Set<Id> eventIds) {
        eventIds.remove(null);
        if (eventIds.isEmpty()) {
            return new Map<Id, Vpcs_Notification_Event__c>();
        }
        return new Map<Id, Vpcs_Notification_Event__c>([
            SELECT Id, Event_Key__c, Source_Record_Id__c, Partner_Record_Id__c, Kind__c, Referral_Delivery_Policy__c,
                   Expected_Status__c, Expected_Next_Contact__c, Status_Sequence__c, Assignment_Version__c,
                   Eligible_At__c, First_Released_At__c, First_Captured_At__c, Reconciliation_Required__c
            FROM Vpcs_Notification_Event__c WHERE Id IN :eventIds WITH SYSTEM_MODE
        ]);
    }

    private static String currentBody(SMS_Message_Queue__c row, String event, Lead lead,
        VpcsCustomerRouting.Route route
    ) {
        if (event == 'INITIAL_LENDER') {
            return VpcsRegionalLeadIntake.lenderIntroduction(lead);
        }
        if (event == 'INITIAL_AGENT' || event == 'PORTAL_REMINDER') {
            return VpcsRegionalLeadIntake.agentPortalSms(VpcsReferralAssignment.portalLink(lead, route.portalLink(row.Related_Partner__c)), VpcsReferralDeliveryPolicy.pacific(lead, null));
        }
        return VpcsRegionalStatusMessages.render(lead == null ? row.Related_Opportunity__c : lead.Id, lead != null);
    }

    private static Lead findLead(Id recordId) {
        if (recordId == null) {
            return null;
        }
        List<Lead> matches = [
            SELECT Id, OwnerId, RecordTypeId, IsConverted, Status, Referral_Delivery_Policy__c, Destination_State__c, Referral_Validated_Agent_Id__c, Referral_Offer_Response__c, Referral_Assignment_Sequence__c, Additional_Comments__c, Description,
                   Agent__c, Agent__r.PersonMobilePhone, Agent__r.Phone, Agent__r.Active_on_Website__pc,
                   Lender__c, Lender__r.PersonMobilePhone, Lender__r.Phone,
                   WebToLead__c, WebFormURL__c, LeadSource, Routing_Status_Sequence__c, Next_Contact_Date__c,
                   Speed_To_Lead_Reminder_Count__c, FirstName, LastName, Email, MobilePhone, Phone,
                   Current_Base__c, Destination_Base__c, Last_Speed_To_Lead_Reminder__c,
                   Referral_Held__c, Referral_Initial_Handoff_At__c, Referral_Clock_Adopted_At__c,
                   Referral_Clock_Due_At__c
            FROM Lead WHERE Id = :recordId WITH SYSTEM_MODE
        ];
        return matches.isEmpty() ? null : matches[0];
    }

    private static Opportunity findOpportunity(Id recordId) {
        if (recordId == null) {
            return null;
        }
        List<Opportunity> matches = [
            SELECT Id, OwnerId, RecordTypeId, Referral_Delivery_Policy__c, Destination_State__c, Routing_Status_Sequence__c, StageName, IsClosed, Referral_Held__c, Referral_Validated_Agent_Id__c, Next_Contact_Date__c,
                   Agent__c, Lender__c, Agent__r.PersonMobilePhone, Agent__r.Phone, Agent__r.Active_on_Website__pc
            FROM Opportunity WHERE Id = :recordId WITH SYSTEM_MODE
        ];
        return matches.isEmpty() ? null : matches[0];
    }

    private static Boolean isCurrent(SMS_Message_Queue__c row, Lead lead, Opportunity opportunity, Boolean governed) {
        if (row.Related_Partner__c == null || row.Event_Key__c.endsWith(':')) {
            return false;
        }
        List<String> key = row.Event_Key__c.split(':');
        Id customerId = row.Related_Lead__c == null ? row.Related_Opportunity__c : row.Related_Lead__c;
        if (customerId == null || key.size() < 3 || parseId(key[0]) != customerId ||
            parseId(key[key.size() - 1]) != row.Related_Partner__c) {
            return false;
        }
        String event = key[1];
        VpcsCustomerRouting.Route current;
        Id currentPartner;
        Account partner;
        if (lead != null && opportunity == null && VpcsCustomerRouting.isCustomer(lead) &&
            !VpcsCustomerRouting.isSpam(lead)) {
            if (event == 'INITIAL_AGENT' || event == 'INITIAL_LENDER') {
                String token = governed && event == 'INITIAL_AGENT' ? VpcsReferralAssignment.token(event, lead) : event;
                if (row.Event_Key__c != customerId + ':' + token + ':' + row.Related_Partner__c ||
                    !VpcsCustomerRouting.isOpenCustomer(lead) ||
                    !(event == 'INITIAL_AGENT' ? VpcsRegionalLeadIntake.isInitialAgentEligible(lead)
                                               : VpcsRegionalLeadIntake.isInitialLenderEligible(lead))) {
                    return false;
                }
            } else if (event == 'PORTAL_REMINDER') {
                Decimal attempt = lead.Speed_To_Lead_Reminder_Count__c;
                if (lead.IsConverted == true || (lead.Status != 'New:_Not_Contacted' && lead.Status != 'Urgent') ||
                    (key.size() != 4 && !(governed && key.size() == 5)) || (!governed &&
                        (attempt == null || attempt <= 0 || key[2] != String.valueOf(attempt.intValue())))) {
                    return false;
                }
            } else if (event != 'STATUS' || lead.IsConverted == true) {
                return false;
            }
            if (event == 'STATUS' && (!DAILY_LEAD_STATUSES.contains(lead.Status) ||
                !VpcsRegionalStatusMessages.matchesNextContact(row.Expected_Next_Contact__c, lead.Next_Contact_Date__c) ||
                !isCurrentSequence(key, lead.Routing_Status_Sequence__c))) {
                return false;
            }
            current = VpcsCustomerRouting.forLead(lead);
            currentPartner = event == 'INITIAL_LENDER' ? lead.Lender__c : lead.Agent__c;
            partner = event == 'INITIAL_LENDER' ? lead.Lender__r : lead.Agent__r;
        } else if (opportunity != null && lead == null && event == 'STATUS' &&
                   VpcsCustomerRouting.isOpenCustomer(opportunity) &&
                   DAILY_OPP_STAGES.contains(opportunity.StageName) &&
                   VpcsRegionalStatusMessages.matchesNextContact(row.Expected_Next_Contact__c, opportunity.Next_Contact_Date__c) &&
                   isCurrentSequence(key, opportunity.Routing_Status_Sequence__c)) {
            current = VpcsCustomerRouting.forOpportunity(opportunity);
            currentPartner = opportunity.Agent__c;
            partner = opportunity.Agent__r;
        } else {
            return false;
        }
        String phone = VpcsRegionalSms.phone(partner?.PersonMobilePhone, partner?.Phone);
        return current.known && current.sender() != null && current.sender() == row.From_Phone_Number__c &&
            currentPartner == row.Related_Partner__c && phone != null && phone != current.sender() && phone == row.To_Phone_Number__c;
    }

    private static Boolean isCurrentSequence(List<String> key, Decimal sequence) {
        if (key.size() != 5 || key[2] != String.valueOf(sequence == null ? 0 : sequence.longValue()) ||
            !Pattern.matches('[0-9]{4}-[0-9]{2}-[0-9]{2}', key[3])) {
            return false;
        }
        try {
            return String.valueOf(Date.valueOf(key[3])).left(10) == key[3];
        } catch (Exception invalidCycle) {
            return false;
        }
    }

    public static void claim(Set<Id> candidateIds) {
        claim(candidateIds, false);
    }

    public static void claim(Set<Id> candidateIds, Boolean wakeLegacy) {
        if (candidateIds.isEmpty() || !VpcsRegionalDispatchControl.enabled() ||
            Limits.getQueueableJobs() >= Limits.getLimitQueueableJobs()) {
            if (wakeLegacy && Limits.getQueueableJobs() < Limits.getLimitQueueableJobs()) {
                SmsMessageQueueBatch.triggerBatchJob();
            }
            return;
        }
        Boolean governed = VpcsReferralPolicy.enabled();
        Datetime now = VpcsReferralHours.now();
        Map<Id, Lead> leads = governed ? lockRelatedLeads(candidateIds) : new Map<Id, Lead>();
        if (governed) {
            // Serialize an Opportunity hold with reservation, just as a Lead hold is serialized.
            Set<Id> opportunityIds = new Set<Id>();
            for (SMS_Message_Queue__c row : [SELECT Related_Opportunity__c FROM SMS_Message_Queue__c
                WHERE Id IN :candidateIds AND Related_Opportunity__c != null AND Status__c = 'New' WITH SYSTEM_MODE]) {
                opportunityIds.add(row.Related_Opportunity__c);
            }
            if (!opportunityIds.isEmpty()) {
                List<Opportunity> locked = [SELECT Id FROM Opportunity WHERE Id IN :opportunityIds WITH SYSTEM_MODE FOR UPDATE];
            }
        }
        List<SMS_Message_Queue__c> candidates = [
            SELECT Id, Status__c, Event_Key__c, Claim_Job_Id__c, Eligible_At__c, Notification_Event__c,
                   Related_Lead__c, Related_Opportunity__c, Related_Opportunity__r.Referral_Delivery_Policy__c, Related_Opportunity__r.Destination_State__c, Related_Opportunity__r.Referral_Held__c, Related_Partner__c,
                   Error_Message__c, Retry_Count__c, Last_Attempt_At__c
            FROM SMS_Message_Queue__c
            WHERE Id IN :candidateIds AND Event_Key__c != null AND Status__c = 'New' AND Claim_Job_Id__c = null
            WITH SYSTEM_MODE FOR UPDATE
        ];
        Set<Id> eventIds = new Set<Id>();
        if (governed) {
            for (SMS_Message_Queue__c row : candidates) {
                eventIds.add(row.Notification_Event__c);
            }
        }
        Map<Id, Vpcs_Notification_Event__c> events = findEvents(eventIds);
        List<VpcsRegionalRoutingExceptions.Issue> reviews = new List<VpcsRegionalRoutingExceptions.Issue>();
        List<SMS_Message_Queue__c> unclaimed = new List<SMS_Message_Queue__c>();
        List<SMS_Message_Queue__c> changes = new List<SMS_Message_Queue__c>();
        for (SMS_Message_Queue__c row : candidates) {
            if (row.Status__c != 'New' || row.Claim_Job_Id__c != null) {
                continue;
            }
            if (unclaimed.size() >= VpcsRegionalSmsRecovery.SCOPE_SIZE) {
                break;
            }
            if (governed) {
                if (row.Eligible_At__c != null && row.Eligible_At__c > now) {
                    continue;
                }
                Lead source = leads.get(row.Related_Lead__c);
                VpcsReferralHours.Calendar calendar = VpcsReferralDeliveryPolicy.eventCalendar(events.get(row.Notification_Event__c),
                    source == null ? row.Related_Opportunity__r?.Destination_State__c : source.Destination_State__c);
                if (!ready(row, events.get(row.Notification_Event__c), leads.get(row.Related_Lead__c), null,
                    calendar, now, false)) {
                    changes.add(row);
                    if (row.Error_Message__c == PROOF_REVIEW) reviews.add(new VpcsRegionalRoutingExceptions.Issue(
                        row.Related_Lead__c == null ? row.Related_Opportunity__c : row.Related_Lead__c,
                        null, VpcsRegionalRoutingExceptions.Reason.UNVERIFIED_AGENT_ASSIGNMENT));
                    continue;
                }
            }
            unclaimed.add(row);
        }
        now = VpcsReferralHours.now();
        // The provider worker rechecks each destination at the actual handoff. A
        // transaction can contain open and closed destinations at the same instant.
        if (unclaimed.isEmpty()) {
            if (!changes.isEmpty()) {
                update as system changes;
                VpcsRegionalRoutingExceptions.report(reviews);
            }
            if (wakeLegacy) {
                SmsMessageQueueBatch.triggerBatchJob();
            }
            return;
        }
        Set<Id> ids = new Map<Id, SMS_Message_Queue__c>(unclaimed).keySet();
        Id jobId = System.enqueueJob(new VpcsRegionalSmsWorker(ids, wakeLegacy));
        if (jobId == null && !Test.isRunningTest()) {
            throw new VpcsRegionalSms.QueueWriteException('Dispatch queue did not return a job ID.');
        }
        for (SMS_Message_Queue__c row : unclaimed) {
            row.Claim_Job_Id__c = String.valueOf(jobId);
            row.Status__c = 'Processing';
            row.Last_Attempt_At__c = now;
            row.Retry_Count__c = 1;
        }
        changes.addAll(unclaimed);
        update as system changes;
        VpcsRegionalRoutingExceptions.report(reviews);
    }

    private static Map<Id, Lead> lockRelatedLeads(Set<Id> candidateIds) {
        Set<Id> leadIds = new Set<Id>();
        // The internal hold action uses the same Lead lock before checking Processing rows.
        for (SMS_Message_Queue__c row : [
            SELECT Related_Lead__c FROM SMS_Message_Queue__c
            WHERE Id IN :candidateIds AND Related_Lead__c != null AND Status__c = 'New'
            WITH SYSTEM_MODE
        ]) {
            leadIds.add(row.Related_Lead__c);
        }
        return VpcsNotificationEvent.lockLeads(leadIds);
    }

    // enqueueJob and its worker context can use different lengths for the same job ID.
    private static Id claimJobId(String value) {
        return value != null && value.startsWith('707') ? parseId(value) : null;
    }

    private static Id parseId(String value) {
        if (String.isBlank(value)) {
            return null;
        }
        try {
            return (Id) value;
        } catch (Exception invalidId) {
            return null;
        }
    }

    public static void holdUnsettledClaims(Id jobId, Set<Id> ids) {
        if (jobId == null) {
            return;
        }
        List<SMS_Message_Queue__c> held = new List<SMS_Message_Queue__c>();
        for (SMS_Message_Queue__c row : [
            SELECT Id, Claim_Job_Id__c, Status__c, Notification_Event__c
            FROM SMS_Message_Queue__c WHERE Id IN :ids WITH SYSTEM_MODE FOR UPDATE
        ]) {
            if (row.Status__c == 'Processing' && claimJobId(row.Claim_Job_Id__c) == jobId) {
                row.Status__c = 'Held';
                row.Error_Message__c = 'Dispatch did not settle; verify the provider outcome before any resend.';
                held.add(row);
            }
        }
        saveAbandonedRows(held);
    }

    public static void holdExpiredClaims() {
        Datetime cutoff = System.now().addDays(-1);
        List<SMS_Message_Queue__c> stale = [
            SELECT Id, Claim_Job_Id__c
            FROM SMS_Message_Queue__c
            WHERE Event_Key__c != null AND Status__c = 'Processing' AND Last_Attempt_At__c < :cutoff
            WITH SYSTEM_MODE LIMIT 200
        ];
        if (stale.isEmpty()) {
            return;
        }
        Set<Id> claims = new Set<Id>();
        for (SMS_Message_Queue__c row : stale) {
            Id jobId = claimJobId(row.Claim_Job_Id__c);
            if (jobId != null) {
                claims.add(jobId);
            }
        }
        Set<Id> activeClaims = new Set<Id>();
        for (AsyncApexJob job : [
            SELECT Id FROM AsyncApexJob WHERE Id IN :claims
            AND Status IN ('Queued', 'Holding', 'Preparing', 'Processing') WITH SYSTEM_MODE
        ]) {
            activeClaims.add(job.Id);
        }
        Map<Id, SMS_Message_Queue__c> staleById = new Map<Id, SMS_Message_Queue__c>(stale);
        Set<Id> staleIds = staleById.keySet();
        List<SMS_Message_Queue__c> toHold = new List<SMS_Message_Queue__c>();
        for (SMS_Message_Queue__c row : [
            SELECT Id, Claim_Job_Id__c, Status__c, Last_Attempt_At__c, Notification_Event__c
            FROM SMS_Message_Queue__c WHERE Id IN :staleIds WITH SYSTEM_MODE FOR UPDATE
        ]) {
            if (row.Status__c == 'Processing' && row.Last_Attempt_At__c < cutoff &&
                row.Claim_Job_Id__c == staleById.get(row.Id).Claim_Job_Id__c &&
                !activeClaims.contains(claimJobId(row.Claim_Job_Id__c))) {
                row.Status__c = 'Held';
                row.Error_Message__c = 'Dispatch claim expired; verify the provider outcome before any resend.';
                toHold.add(row);
            }
        }
        saveAbandonedRows(toHold);
    }

    private static void saveAbandonedRows(List<SMS_Message_Queue__c> held) {
        List<Database.SaveResult> results = Database.update(held, false, AccessLevel.SYSTEM_MODE);
        Set<Id> events = new Set<Id>();
        for (Integer index=0; index<results.size(); index++) {
            if (results[index].isSuccess()) {
                events.add(held[index].Notification_Event__c);
            }
        }
        recordOutcomeIssues(events);
    }
}
