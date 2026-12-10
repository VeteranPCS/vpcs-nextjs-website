/** Durable identity and first handoff shared by the governed email and SMS channels. */
public without sharing class VpcsNotificationEvent {
    public static final String INITIAL_AGENT = 'INITIAL_AGENT';
    public static final String PORTAL_REMINDER = 'PORTAL_REMINDER';
    @TestVisible private static Boolean testFailAfterClockDml = false;

    public class WriteException extends Exception {}
    public enum DispatchState { READY, DEFERRED, STALE }

    public static Vpcs_Notification_Event__c event(
        Id source, Id partner, String eventToken, String role, String status,
        String nextContact, Datetime dueAt
    ) {
        return event(source, partner, eventToken, role, status, nextContact, dueAt, null, null);
    }

    public static Vpcs_Notification_Event__c event(
        Id source, Id partner, String eventToken, String role, String status,
        String nextContact, Datetime dueAt, Decimal statusSequence, String assignmentVersion
    ) {
        if (source == null || String.isBlank(eventToken)) {
            throw new WriteException('A notification event requires its source and purpose.');
        }
        return new Vpcs_Notification_Event__c(
            Event_Key__c = source + ':' + eventToken + ':' + (partner == null ? 'NONE' : String.valueOf(partner)),
            Source_Record_Id__c = String.valueOf(source),
            Partner_Record_Id__c = partner == null ? null : String.valueOf(partner),
            Kind__c = eventToken.split(':')[0],
            Recipient_Role__c = role,
            Expected_Status__c = status,
            Expected_Next_Contact__c = nextContact,
            Original_Due_At__c = dueAt,
            Eligible_At__c = dueAt,
            Status_Sequence__c = statusSequence,
            Assignment_Version__c = assignmentVersion
        );
    }

    public static Map<String, Id> register(List<Vpcs_Notification_Event__c> events) {
        Map<String, Vpcs_Notification_Event__c> requested = new Map<String, Vpcs_Notification_Event__c>();
        for (Vpcs_Notification_Event__c item : events) {
            if (!requested.containsKey(item.Event_Key__c)) {
                requested.put(item.Event_Key__c, item);
            } else {
                verifyIdentity(item, requested.get(item.Event_Key__c));
            }
        }
        Map<String, Id> ids = new Map<String, Id>();
        Map<String,String> persistedPolicies = new Map<String,String>();
        if (requested.isEmpty()) {
            return ids;
        }

        Set<String> keys = requested.keySet();
        for (Vpcs_Notification_Event__c existing : [
            SELECT Id, Event_Key__c, Kind__c, Source_Record_Id__c, Partner_Record_Id__c, Recipient_Role__c, Referral_Delivery_Policy__c
            FROM Vpcs_Notification_Event__c WHERE Event_Key__c IN :keys WITH SYSTEM_MODE
        ]) {
            verifyIdentity(requested.get(existing.Event_Key__c), existing);
            ids.put(existing.Event_Key__c, existing.Id);
            persistedPolicies.put(existing.Event_Key__c, existing.Referral_Delivery_Policy__c);
        }

        List<Vpcs_Notification_Event__c> missing = new List<Vpcs_Notification_Event__c>();
        for (String key : keys) {
            if (!ids.containsKey(key)) {
                missing.add(requested.get(key));
            }
        }
        Set<String> duplicates = new Set<String>();
        if (!missing.isEmpty()) {
            List<Database.SaveResult> results = Database.insert(missing, false, AccessLevel.SYSTEM_MODE);
            for (Integer index = 0; index < results.size(); index++) {
                Database.SaveResult result = results[index];
                String key = missing[index].Event_Key__c;
                if (result.isSuccess()) {
                    ids.put(key, result.getId());
                } else {
                    assertOnlyDuplicate(result, 'Notification event');
                    duplicates.add(key);
                }
            }
        }
        if (!duplicates.isEmpty()) {
            for (Vpcs_Notification_Event__c existing : [
                SELECT Id, Event_Key__c, Kind__c, Source_Record_Id__c, Partner_Record_Id__c, Recipient_Role__c, Referral_Delivery_Policy__c
                FROM Vpcs_Notification_Event__c WHERE Event_Key__c IN :duplicates WITH SYSTEM_MODE
            ]) {
                verifyIdentity(requested.get(existing.Event_Key__c), existing);
                ids.put(existing.Event_Key__c, existing.Id);
                persistedPolicies.put(existing.Event_Key__c, existing.Referral_Delivery_Policy__c);
            }
        }
        if (ids.size() != requested.size()) {
            throw new WriteException('A previously registered notification event could not be reconciled.');
        }
        for (Vpcs_Notification_Event__c event : events) {
            if (persistedPolicies.containsKey(event.Event_Key__c)) event.Referral_Delivery_Policy__c = persistedPolicies.get(event.Event_Key__c);
        }
        return ids;
    }

    private static void verifyIdentity(Vpcs_Notification_Event__c requested, Vpcs_Notification_Event__c existing) {
        if (requested == null || existing.Kind__c != requested.Kind__c ||
            existing.Source_Record_Id__c != requested.Source_Record_Id__c ||
            existing.Partner_Record_Id__c != requested.Partner_Record_Id__c ||
            existing.Recipient_Role__c != requested.Recipient_Role__c) {
            throw new WriteException('A notification event key resolved to a different logical notification.');
        }
    }

    public static void assertOnlyDuplicate(Database.SaveResult result, String boundary) {
        for (Database.Error error : result.getErrors()) {
            if (error.getStatusCode() != StatusCode.DUPLICATE_VALUE) {
                throw new WriteException(boundary + ' write failed: ' + error.getStatusCode());
            }
        }
    }

    public static Boolean concernsReminderClock(String kind) {
        return kind == INITIAL_AGENT || kind == PORTAL_REMINDER;
    }

    public static Id recordId(String value) {
        if (String.isBlank(value)) {
            return null;
        }
        try {
            return (Id) value;
        } catch (Exception malformedId) {
            return null;
        }
    }

    /** The Lead lock always precedes event updates and protects concurrent clock changes. */
    public static Map<Id, Lead> lockLeads(Set<Id> leadIds) {
        return loadLeads(leadIds, true);
    }

    public static Map<Id, Lead> loadLeads(Set<Id> leadIds, Boolean lockRecords) {
        if (leadIds.isEmpty()) {
            return new Map<Id, Lead>();
        }
        String query = 'SELECT Id, RecordTypeId, IsConverted, Status, OwnerId, Referral_Validated_Agent_Id__c, Referral_Offer_Response__c, Referral_Assignment_Sequence__c, Referral_Delivery_Policy__c, Destination_State__c,' +
            ' Agent__c, Lender__c, Agent_Email__c, Lender_Email__c, Agent__r.PersonEmail, Lender__r.PersonEmail,' +
            ' Agent__r.FirstName, Agent__r.PersonMobilePhone, Agent__r.Phone, Agent__r.Active_on_Website__pc,' +
            ' Name, FirstName, LastName, Email, Description, Additional_Comments__c,' +
            ' WebToLead__c, WebFormURL__c, LeadSource, Routing_Status_Sequence__c, Next_Contact_Date__c,' +
            ' Last_Speed_To_Lead_Reminder__c, Speed_To_Lead_Reminder_Count__c,' +
            ' Referral_Initial_Handoff_At__c, Referral_Clock_Adopted_At__c, Referral_Clock_Due_At__c, Referral_Clock_Remaining_Ms__c,' +
            ' Referral_Held__c, Referral_Held_At__c, Referral_Hold_Reason__c, Referral_Clock_Issue__c' +
            ' FROM Lead WHERE Id IN :leadIds';
        return new Map<Id, Lead>((List<Lead>) Database.queryWithBinds(
            query + (lockRecords ? ' FOR UPDATE' : ''),
            new Map<String, Object>{ 'leadIds' => leadIds }, AccessLevel.SYSTEM_MODE));
    }

    public static Boolean isCurrentSource(Vpcs_Notification_Event__c item, Lead current) {
        Boolean closedStatusAlert = item.Kind__c == 'FORM_STATUS' && item.Recipient_Role__c == 'ADMIN' &&
            item.Expected_Status__c != null && item.Status_Sequence__c != null;
        if (current == null || !VpcsCustomerRouting.isCustomer(current) || current.IsConverted == true ||
            (!closedStatusAlert && !VpcsCustomerRouting.isOpenCustomer(current)) || VpcsCustomerRouting.isSpam(current)) {
            return false;
        }
        return (item.Expected_Status__c == null || item.Expected_Status__c == current.Status)
            && (item.Status_Sequence__c == null ||
                item.Status_Sequence__c == VpcsRegionalStatusSequence.value(current.Routing_Status_Sequence__c))
            && (item.Assignment_Version__c == null || item.Assignment_Version__c == assignmentVersion(current))
            && (item.Expected_Next_Contact__c == null ||
                VpcsRegionalStatusMessages.matchesNextContact(item.Expected_Next_Contact__c, current.Next_Contact_Date__c));
    }

    public static Boolean isCurrentSource(Vpcs_Notification_Event__c item, Opportunity current) {
        return current != null && VpcsCustomerRouting.isCustomer(current) &&
            (item.Expected_Status__c == null || item.Expected_Status__c == current.StageName) &&
            (item.Status_Sequence__c == null ||
                item.Status_Sequence__c == VpcsRegionalStatusSequence.value(current.Routing_Status_Sequence__c)) &&
            (item.Assignment_Version__c == null || item.Assignment_Version__c == assignmentVersion(current)) &&
            (item.Expected_Next_Contact__c == null ||
                VpcsRegionalStatusMessages.matchesNextContact(item.Expected_Next_Contact__c, current.Next_Contact_Date__c));
    }

    public static String assignmentVersion(Lead record) {
        return assignmentVersion(record.OwnerId, record.Destination_State__c, record.Agent__c, record.Lender__c);
    }

    public static String assignmentVersion(Opportunity record) {
        return assignmentVersion(record.OwnerId, record.Destination_State__c, record.Agent__c, record.Lender__c);
    }

    private static String assignmentVersion(Id owner, String destination, Id agent, Id lender) {
        return String.join(new List<String>{
            String.valueOf(owner), String.valueOf(destination), String.valueOf(agent), String.valueOf(lender)
        }, '|');
    }

    public static Integer reminderAttempt(Vpcs_Notification_Event__c item) {
        if (item.Kind__c != PORTAL_REMINDER) {
            return null;
        }
        List<String> terms = item.Event_Key__c.split(':');
        if (terms.size() != 4 && terms.size() != 5) {
            return null;
        }
        try {
            return Integer.valueOf(terms[2]);
        } catch (Exception malformedAttempt) {
            return null;
        }
    }

    public static Boolean isCurrentClockEvent(Vpcs_Notification_Event__c item, Lead current) {
        return isCurrentSource(item, current) && matchesAssignment(item, current) && recordId(item.Partner_Record_Id__c) == current.Agent__c
            && current.Agent__c != null && String.isBlank(current.Referral_Offer_Response__c) && current.Status == 'New:_Not_Contacted';
    }

    public static DispatchState clockDisposition(
        Vpcs_Notification_Event__c item, Lead current, VpcsReferralHours.Calendar calendar, Datetime at
    ) {
        return clockDisposition(item, current, calendar, at, false);
    }

    public static DispatchState emailClockDisposition(Vpcs_Notification_Event__c item, Lead current, Datetime at) {
        return clockDisposition(item, current, null, at, true);
    }

    private static DispatchState clockDisposition(Vpcs_Notification_Event__c item, Lead current,
        VpcsReferralHours.Calendar calendar, Datetime at, Boolean email) {
        if (current == null || String.isNotBlank(current.Referral_Offer_Response__c) || !matchesAssignment(item, current)) return DispatchState.STALE;
        if (item.Kind__c == INITIAL_AGENT) {
            if (item.Expected_Status__c == null || item.Status_Sequence__c == null ||
                item.Assignment_Version__c == null || !isCurrentSource(item, current) ||
                !VpcsRegionalLeadIntake.isInitialAgentEligible(current) ||
                recordId(item.Partner_Record_Id__c) != current.Agent__c) {
                return DispatchState.STALE;
            }
            return current.Referral_Held__c == true ? DispatchState.DEFERRED : DispatchState.READY;
        }
        Boolean currentClockEvent = isCurrentClockEvent(item, current);
        Integer attempt = reminderAttempt(item);
        Integer count = current == null ? null : VpcsReferralClock.reminderCount(current);
        // The fourth handoff itself advances the Lead to Urgent. The paired channel still
        // belongs to that fourth event if the persisted clock proves the exact transition.
        Boolean finalPair = !currentClockEvent && current != null &&
            attempt == VpcsReferralClock.MAX_REMINDERS && count == attempt &&
            observedHandoff(item) != null && current.Last_Speed_To_Lead_Reminder__c == observedHandoff(item) &&
            current.Status == 'Urgent' && current.IsConverted != true &&
            VpcsCustomerRouting.isCustomer(current) && !VpcsCustomerRouting.isSpam(current) &&
            recordId(item.Partner_Record_Id__c) == current.Agent__c &&
            item.Assignment_Version__c == assignmentVersion(current) &&
            item.Status_Sequence__c != null && current.Routing_Status_Sequence__c == item.Status_Sequence__c + 1;
        if (!currentClockEvent && !finalPair) {
            return DispatchState.STALE;
        }
        if (current.Referral_Held__c == true) {
            return DispatchState.DEFERRED;
        }
        if (attempt == count && observedHandoff(item) != null &&
            current.Last_Speed_To_Lead_Reminder__c == observedHandoff(item)) {
            // A newer logical reminder already due supersedes a delayed companion SMS.
            if (!email && current.Referral_Clock_Due_At__c != null && current.Referral_Clock_Due_At__c <= at)
                return DispatchState.STALE;
            return DispatchState.READY;
        }
        if (attempt == null || attempt != count + 1) {
            return DispatchState.STALE;
        }
        Boolean due = email ? VpcsReferralClock.hasDueClock(current, at) : VpcsReferralClock.isReminderDue(current, calendar, at);
        return due ? DispatchState.READY : DispatchState.DEFERRED;
    }

    public static Boolean matchesAssignment(Vpcs_Notification_Event__c item, Lead current) {
        String baseToken = item.Kind__c == PORTAL_REMINDER ? PORTAL_REMINDER + ':' + reminderAttempt(item) : item.Kind__c;
        return item.Event_Key__c == current.Id + ':' + VpcsReferralAssignment.token(baseToken, current) + ':' + current.Agent__c;
    }

    /** Only accepted or explicitly simulated handoffs may be passed here. */
    public static void recordSuccess(Map<Id, Datetime> handoffs) {
        recordHandoffs(handoffs, false, false);
    }

    public static void recordCaptured(Map<Id, Datetime> handoffs) {
        if (!handoffs.isEmpty() && VpcsReferralPolicy.captureClockEnabled() &&
            [SELECT IsSandbox FROM Organization WITH SYSTEM_MODE LIMIT 1].IsSandbox) {
            recordHandoffs(handoffs, true, false);
        }
    }

    public static void recordEmailSuccess(Map<Id, Datetime> handoffs) {
        recordHandoffs(handoffs, false, true);
    }

    public static void recordEmailCaptured(Map<Id, Datetime> handoffs) {
        if (!handoffs.isEmpty() && VpcsReferralPolicy.captureClockEnabled() &&
            [SELECT IsSandbox FROM Organization WITH SYSTEM_MODE LIMIT 1].IsSandbox)
            recordHandoffs(handoffs, true, true);
    }

    public static void markClockReconciliation(Set<Id> eventIds) {
        List<Vpcs_Notification_Event__c> events = new List<Vpcs_Notification_Event__c>();
        for (Id eventId : eventIds) {
            if (eventId != null) {
                events.add(new Vpcs_Notification_Event__c(Id=eventId, Reconciliation_Required__c=true));
            }
        }
        if (!events.isEmpty()) {
            for (Database.SaveResult result : Database.update(events, false, AccessLevel.SYSTEM_MODE)) {
                if (!result.isSuccess()) {
                    System.debug(LoggingLevel.WARN, 'A notification event clock reconciliation flag could not be saved.');
                }
            }
        }
    }

    private static Datetime observedHandoff(Vpcs_Notification_Event__c item) {
        Datetime accepted = item.First_Released_At__c;
        Datetime captured = item.First_Captured_At__c;
        return captured != null && (accepted == null || captured < accepted) ? captured : accepted;
    }

    /** Uncertain outcomes remain separately auditable even if the paired channel has succeeded. */
    public static void recordOutcomeIssue(Set<Id> ids) {
        ids = new Set<Id>(ids);
        ids.remove(null);
        if (ids.isEmpty()) {
            return;
        }
        Map<Id, Lead> leads = lockLeads(clockLeadIds(ids));
        List<Vpcs_Notification_Event__c> changed = new List<Vpcs_Notification_Event__c>();
        Map<Id, Lead> leadChanges = new Map<Id, Lead>();
        for (Vpcs_Notification_Event__c item : [
            SELECT Id, Event_Key__c, Source_Record_Id__c, Partner_Record_Id__c, Kind__c, Referral_Delivery_Policy__c, Expected_Status__c,
                   Recipient_Role__c, Expected_Next_Contact__c, Status_Sequence__c, Assignment_Version__c,
                   First_Released_At__c, First_Captured_At__c, Delivery_Issue__c
            FROM Vpcs_Notification_Event__c WHERE Id IN :ids WITH SYSTEM_MODE FOR UPDATE
        ]) {
            if (item.Delivery_Issue__c != true) {
                item.Delivery_Issue__c = true;
                changed.add(item);
            }
            Lead lead = leads.get(recordId(item.Source_Record_Id__c));
            if (lead != null && observedHandoff(item) == null && isCurrentClockEvent(item, lead)) {
                leadChanges.put(lead.Id, new Lead(
                    Id = lead.Id, Referral_Clock_Issue__c = 'A referral notification requires delivery reconciliation.'
                ));
            }
        }
        if (!changed.isEmpty()) {
            update as system changed;
        }
        if (!leadChanges.isEmpty()) {
            List<Lead> updates = leadChanges.values();
            update as system updates;
        }
    }

    private static void recordHandoffs(Map<Id, Datetime> handoffs, Boolean captured, Boolean email) {
        Set<Id> ids = new Set<Id>(handoffs.keySet());
        ids.remove(null);
        if (ids.isEmpty()) {
            return;
        }
        Map<Id, Lead> leads = lockLeads(clockLeadIds(ids));
        Set<Id> initialTexts = new Set<Id>();
        if (email) {
            for (SMS_Message_Queue__c sms : [SELECT Notification_Event__c FROM SMS_Message_Queue__c
                WHERE Notification_Event__c IN :ids AND Notification_Event__r.Kind__c = 'INITIAL_AGENT' WITH SYSTEM_MODE]) {
                initialTexts.add(sms.Notification_Event__c);
            }
        }
        Map<Id, Lead> updates = new Map<Id, Lead>();
        List<Lead> escalated = new List<Lead>();
        List<Vpcs_Notification_Event__c> changed = new List<Vpcs_Notification_Event__c>();
        for (Vpcs_Notification_Event__c item : [
            SELECT Id, Event_Key__c, Source_Record_Id__c, Partner_Record_Id__c, Kind__c, Referral_Delivery_Policy__c, Expected_Status__c,
                   Recipient_Role__c, Expected_Next_Contact__c, Status_Sequence__c, Assignment_Version__c,
                   First_Released_At__c, First_Captured_At__c, Simulated__c, Reconciliation_Required__c
            FROM Vpcs_Notification_Event__c WHERE Id IN :ids WITH SYSTEM_MODE FOR UPDATE
        ]) {
            Lead current = leads.get(recordId(item.Source_Record_Id__c));
            // A textable introduction is anchored by the actual text. A missing/invalid phone
            // has no text to wait for. An existing uncertain/rejected text has its own recovery.
            if (email && item.Kind__c == INITIAL_AGENT && !VpcsReferralDeliveryPolicy.pacificEvent(item) && (initialTexts.contains(item.Id) ||
                current == null || VpcsRegionalSms.phone(current.Agent__r?.PersonMobilePhone, current.Agent__r?.Phone) != null))
                continue;
            Datetime released = handoffs.get(item.Id);
            Datetime previous = observedHandoff(item);
            Datetime previousChannel = captured ? item.First_Captured_At__c : item.First_Released_At__c;
            if (released == null || (previousChannel != null && released >= previousChannel)) {
                continue;
            }
            if (captured) {
                item.First_Captured_At__c = released;
                item.Simulated__c = true;
            } else {
                item.First_Released_At__c = released;
            }
            changed.add(item);
            if (current == null || !matchesAssignment(item, current) || (previous != null && released >= previous)) {
                continue;
            }
            // Initial outreach can be valid without an acceptance clock. Keep its receipt,
            // including an earlier paired handoff, without creating clock reconciliation.
            if ((item.Kind__c == INITIAL_AGENT || previous == null) && !isCurrentClockEvent(item, current)) {
                continue;
            }
            VpcsReferralHours.Calendar calendar = VpcsReferralDeliveryPolicy.eventCalendar(item, current.Destination_State__c);
            if (previous == null) {
                if (calendar == null || (!email && !captured && item.Kind__c == PORTAL_REMINDER && !calendar.isWithin(released))) {
                    reconcile(item, current, updates);
                    continue;
                }
                Boolean clockChanged = item.Kind__c == INITIAL_AGENT
                    ? VpcsReferralClock.recordInitialHandoff(current, calendar, released)
                    : reminderAttempt(item) == VpcsReferralClock.reminderCount(current) + 1 &&
                        VpcsReferralClock.recordReminderHandoff(current, calendar, released);
                if (clockChanged) {
                    updates.put(current.Id, clockUpdate(current));
                    if (item.Kind__c == PORTAL_REMINDER && current.Status == 'Urgent') {
                        escalated.add(current);
                    }
                } else {
                    reconcile(item, current, updates);
                }
            } else if (correctEarlierHandoff(item, current, calendar, previous, released)) {
                updates.put(current.Id, clockUpdate(current));
            } else if (VpcsCustomerRouting.isOpenCustomer(current) && !VpcsCustomerRouting.isSpam(current)
                && recordId(item.Partner_Record_Id__c) == current.Agent__c) {
                reconcile(item, current, updates);
            }
        }
        if (!changed.isEmpty()) {
            update as system changed;
        }
        if (!updates.isEmpty()) {
            List<Lead> leadUpdates = updates.values();
            update as system leadUpdates;
        }
        if (Test.isRunningTest() && testFailAfterClockDml) {
            throw new WriteException('Synthetic callback failure after event and Lead clock writes.');
        }
        if (!escalated.isEmpty()) {
            VpcsReferralProducers.urgent(escalated);
        }
    }

    private static Set<Id> clockLeadIds(Set<Id> eventIds) {
        Set<Id> leadIds = new Set<Id>();
        for (Vpcs_Notification_Event__c item : [
            SELECT Source_Record_Id__c, Kind__c FROM Vpcs_Notification_Event__c
            WHERE Id IN :eventIds WITH SYSTEM_MODE
        ]) {
            if (concernsReminderClock(item.Kind__c)) {
                Id sourceId = recordId(item.Source_Record_Id__c);
                if (sourceId != null && sourceId.getSObjectType() == Lead.SObjectType) {
                    leadIds.add(sourceId);
                }
            }
        }
        return leadIds;
    }

    private static Boolean correctEarlierHandoff(
        Vpcs_Notification_Event__c item, Lead current, VpcsReferralHours.Calendar calendar,
        Datetime previous, Datetime earlier
    ) {
        if (calendar == null || current.Referral_Held__c == true ||
            current.Last_Speed_To_Lead_Reminder__c != previous ||
            recordId(item.Partner_Record_Id__c) != current.Agent__c ||
            !VpcsCustomerRouting.isOpenCustomer(current) || VpcsCustomerRouting.isSpam(current)) {
            return false;
        }
        Boolean initial = item.Kind__c == INITIAL_AGENT;
        Integer count = VpcsReferralClock.reminderCount(current);
        if ((initial && (count != 0 || current.Referral_Initial_Handoff_At__c != previous)) ||
            (!initial && count != reminderAttempt(item))) {
            return false;
        }
        Datetime originalDue = count == VpcsReferralClock.MAX_REMINDERS ? null :
            calendar.addWorking(previous, VpcsReferralClock.REMINDER_INTERVAL_MS);
        if (originalDue != current.Referral_Clock_Due_At__c) {
            return false;
        }
        Datetime correctedDue = count == VpcsReferralClock.MAX_REMINDERS ? null :
            calendar.addWorking(earlier, VpcsReferralClock.REMINDER_INTERVAL_MS);
        if (count != VpcsReferralClock.MAX_REMINDERS && correctedDue == null) {
            return false;
        }
        if (initial) {
            current.Referral_Initial_Handoff_At__c = earlier;
        }
        current.Last_Speed_To_Lead_Reminder__c = earlier;
        current.Referral_Clock_Due_At__c = correctedDue;
        return true;
    }

    private static void reconcile(Vpcs_Notification_Event__c item, Lead current, Map<Id, Lead> updates) {
        item.Reconciliation_Required__c = true;
        current.Referral_Clock_Issue__c = 'A referral handoff requires clock reconciliation.';
        updates.put(current.Id, clockUpdate(current));
    }

    private static Lead clockUpdate(Lead record) {
        return new Lead(
            Id = record.Id,
            Status = record.Status,
            Referral_Initial_Handoff_At__c = record.Referral_Initial_Handoff_At__c,
            Referral_Clock_Due_At__c = record.Referral_Clock_Due_At__c,
            Referral_Clock_Remaining_Ms__c = record.Referral_Clock_Remaining_Ms__c,
            Referral_Clock_Issue__c = record.Referral_Clock_Issue__c,
            Last_Speed_To_Lead_Reminder__c = record.Last_Speed_To_Lead_Reminder__c,
            Speed_To_Lead_Reminder_Count__c = record.Speed_To_Lead_Reminder_Count__c
        );
    }
}
