/** Explicit, resumable cutover writes. This is not an automatic historical-message replay. */
public without sharing class VpcsReferralHoursAdoption {
    public class AdoptionException extends Exception {}
    public class LeadRequest {
        public Id recordId;
        public Datetime expectedVersion;
        public Decimal expectedReminderCount;
        public Datetime activationAt;
        public Id initialReceiptId;
        public Id latestReminderReceiptId;
    }
    public class QueueRequest {
        public Id recordId;
        public Datetime expectedVersion;
    }
    public class Result {
        public Id recordId;
        public String outcome;
        public Result(Id recordId, String outcome) { this.recordId=recordId; this.outcome=outcome; }
    }

    private static VpcsReferralHours.Calendar guard(Integer size) {
        if (!FeatureManagement.checkPermission('VPCS_Adopt_Referral_Hours') || size > 20 ||
            VpcsRegionalDispatchControl.enabled()) {
            throw new AdoptionException('A scoped operator, at most 20 rows, and a dispatch pause are required.');
        }
        VpcsReferralHours.Calendar calendar = VpcsReferralHours.current();
        if (calendar == null) throw new AdoptionException(VpcsReferralHours.failureReason());
        return calendar;
    }

    public static List<Result> adoptClocks(List<LeadRequest> requests) {
        VpcsReferralHours.Calendar calendar = guard(requests.size());
        Set<Id> ids = new Set<Id>(), receipts = new Set<Id>();
        Datetime now = VpcsReferralHours.now(), activation;
        for (LeadRequest request : requests) {
            if (request == null || request.recordId == null || request.expectedVersion == null || !ids.add(request.recordId))
                throw new AdoptionException('Each adoption requires a unique Lead and exact expected version.');
            if (request.activationAt == null || request.activationAt > now ||
                request.activationAt < now.addMinutes(-15) || (activation != null && activation != request.activationAt))
                throw new AdoptionException('Use the one recorded cutover activation instant, within the last 15 minutes, for every clock adoption batch.');
            activation = request.activationAt;
            receipts.add(request.initialReceiptId); receipts.add(request.latestReminderReceiptId);
        }
        receipts.remove(null);
        Map<Id,SMS_Message_Queue__c> proof = new Map<Id,SMS_Message_Queue__c>([
            SELECT Id, CreatedDate, Related_Lead__c, Related_Partner__c, Event_Key__c, Status__c, Success__c,
                Message_Id__c, Sent_At__c
            FROM SMS_Message_Queue__c WHERE Id IN :receipts WITH SYSTEM_MODE
        ]);
        Map<Id,Lead> leads = new Map<Id,Lead>([
            SELECT Id, CreatedDate, SystemModstamp, RecordTypeId, IsConverted, Status, Agent__c, Description, Additional_Comments__c,
                Speed_To_Lead_Reminder_Count__c, Last_Speed_To_Lead_Reminder__c, Referral_Held__c,
                Referral_Initial_Handoff_At__c, Referral_Clock_Adopted_At__c, Referral_Clock_Due_At__c
            FROM Lead WHERE Id IN :ids WITH SYSTEM_MODE FOR UPDATE
        ]);
        Set<Id> unresolvedClockWork = unresolvedClockWork(leads.keySet());
        List<Lead> changes = new List<Lead>(); List<Result> results = new List<Result>();
        for (LeadRequest request : requests) {
            Lead record = leads.get(request.recordId);
            if (record == null || record.SystemModstamp != request.expectedVersion ||
                record.Speed_To_Lead_Reminder_Count__c != request.expectedReminderCount) {
                results.add(new Result(request.recordId, 'Concurrent change; no update'));continue;
            }
            if (!VpcsCustomerRouting.isOpenCustomer(record) || VpcsCustomerRouting.isSpam(record) ||
                record.Status != 'New:_Not_Contacted' || record.Agent__c == null || record.Referral_Held__c == true ||
                VpcsReferralClock.reminderCount(record) >= 4) {
                results.add(new Result(record.Id,'Ineligible or already urgent; manual review'));continue;
            }
            if (record.Referral_Initial_Handoff_At__c != null || record.Referral_Clock_Adopted_At__c != null || record.Referral_Clock_Due_At__c != null) {
                results.add(new Result(record.Id,'Already has clock state; preserved'));continue;
            }
            if (unresolvedClockWork.contains(record.Id)) {
                results.add(new Result(record.Id,'Initial or reminder delivery remains unsent or uncertain; reconcile it before adopting a clock'));continue;
            }
            SMS_Message_Queue__c initial = proof.get(request.initialReceiptId);
            SMS_Message_Queue__c latest = proof.get(request.latestReminderReceiptId);
            Integer count = VpcsReferralClock.reminderCount(record);
            Boolean hasInitial = validReceipt(initial, record, 'INITIAL_AGENT', activation);
            // Legacy production stamped the Lead before delivery. A later acknowledgement is valid;
            // a receipt preceding the stored latest-reminder timestamp cannot prove that reminder.
            Boolean hasLatest = count > 0 && validReceipt(latest, record, 'PORTAL_REMINDER:' + count, activation) &&
                (record.Last_Speed_To_Lead_Reminder__c == null || latest.Sent_At__c >= record.Last_Speed_To_Lead_Reminder__c);
            if ((request.initialReceiptId != null && !hasInitial) || (request.latestReminderReceiptId != null && !hasLatest)) {
                results.add(new Result(record.Id,'Receipt does not match the recorded state; no update'));continue;
            }
            if (hasInitial && hasLatest && latest.Sent_At__c < initial.Sent_At__c) {
                results.add(new Result(record.Id,'Receipt chronology is inconsistent; no update'));continue;
            }
            Boolean unverifiedAnchor = !hasLatest && !(hasInitial && count == 0);
            Datetime anchor = hasLatest ? latest.Sent_At__c : (unverifiedAnchor ? activation : initial.Sent_At__c);
            Datetime dueAt = calendar.addWorking(anchor, VpcsReferralClock.REMINDER_INTERVAL_MS);
            if (dueAt == null) {
                results.add(new Result(record.Id, 'The referral calendar could not calculate a due time; no update'));
                continue;
            }
            Lead change = new Lead(Id=record.Id,
                Referral_Clock_Due_At__c=dueAt,
                Referral_Initial_Handoff_At__c=hasInitial ? initial.Sent_At__c : null,
                Referral_Clock_Adopted_At__c=hasInitial ? null : activation,
                Referral_Clock_Issue__c=(unverifiedAnchor ? 'Historical delivery unverified. Fresh working hour from activation; review, do not replay initial outreach.' : null));
            changes.add(change);results.add(new Result(record.Id,'Clock adopted; reminder count and business fields preserved'));
        }
        if (!changes.isEmpty()) update as system changes;
        return results;
    }

    private static Set<Id> unresolvedClockWork(Set<Id> leadIds) {
        Set<Id> unresolved = new Set<Id>();
        Set<String> sourceIds = new Set<String>();
        for (Id leadId : leadIds) {
            String sourceId = String.valueOf(leadId);
            sourceIds.add(sourceId);
            sourceIds.add(sourceId.left(15));
        }
        for (SMS_Message_Queue__c queued : [
            SELECT Related_Lead__c FROM SMS_Message_Queue__c
            WHERE Related_Lead__c IN :leadIds AND Status__c IN ('New', 'Retry', 'Processing', 'Held')
                AND (Event_Key__c LIKE '%:INITIAL_AGENT:%' OR Event_Key__c LIKE '%:PORTAL_REMINDER:%')
            WITH SYSTEM_MODE
        ]) {
            unresolved.add(queued.Related_Lead__c);
        }
        for (Vpcs_Notification_Event__c item : [
            SELECT Source_Record_Id__c, Reconciliation_Required__c,
                (SELECT Id FROM VPCS_Notification_Emails__r WHERE Status__c IN ('Pending', 'Processing', 'Held') LIMIT 1)
            FROM Vpcs_Notification_Event__c
            WHERE Source_Record_Id__c IN :sourceIds AND Kind__c IN ('INITIAL_AGENT', 'PORTAL_REMINDER')
            WITH SYSTEM_MODE
        ]) {
            if (item.Reconciliation_Required__c == true || !item.VPCS_Notification_Emails__r.isEmpty()) {
                unresolved.add(VpcsNotificationEvent.recordId(item.Source_Record_Id__c));
            }
        }
        return unresolved;
    }

    private static Boolean validReceipt(SMS_Message_Queue__c row, Lead record, String token, Datetime activation) {
        return row != null && row.Status__c == 'Sent' && row.Success__c == true && !String.isBlank(row.Message_Id__c) &&
            row.Sent_At__c != null && row.Sent_At__c >= record.CreatedDate && row.Sent_At__c >= row.CreatedDate &&
            row.Sent_At__c <= activation && row.Related_Lead__c == record.Id && row.Related_Partner__c == record.Agent__c &&
            row.Event_Key__c == record.Id+':'+token+':'+record.Agent__c;
    }

    public static List<Result> adoptUnsent(List<QueueRequest> requests) {
        guard(requests.size());
        if (!VpcsReferralPolicy.enabled()) throw new AdoptionException('Enable the new policy while dispatch remains paused before adopting unsent work.');
        Set<Id> ids = new Set<Id>();
        for (QueueRequest request : requests) {
            if (request == null || request.recordId == null || request.expectedVersion == null || !ids.add(request.recordId))
                throw new AdoptionException('Each adoption requires a unique queue row and exact expected version.');
        }
        Map<Id,SMS_Message_Queue__c> rows = new Map<Id,SMS_Message_Queue__c>([
            SELECT Id, SystemModstamp, CreatedDate, Status__c, Claim_Job_Id__c, Event_Key__c, Notification_Event__c,
                Related_Lead__c, Related_Opportunity__c, Related_Partner__c, Success__c, Message_Id__c,
                Expected_Next_Contact__c, Original_Due_At__c, Eligible_At__c,
                Last_Attempt_At__c, Retry_Count__c, Provider_Status__c, Sent_At__c
            FROM SMS_Message_Queue__c WHERE Id IN :ids WITH SYSTEM_MODE FOR UPDATE
        ]);
        List<SMS_Message_Queue__c> changes = new List<SMS_Message_Queue__c>();
        List<SMS_Message_Queue__c> held = new List<SMS_Message_Queue__c>();List<Result> results=new List<Result>();
        for (QueueRequest request : requests) {
            SMS_Message_Queue__c row=rows.get(request.recordId);
            if (row == null || row.SystemModstamp != request.expectedVersion) {results.add(new Result(request.recordId,'Concurrent change; no update'));continue;}
            if (row.Status__c!='New' || row.Claim_Job_Id__c!=null || row.Event_Key__c==null || row.Notification_Event__c!=null ||
                row.Success__c==true || !String.isBlank(row.Message_Id__c) || row.Last_Attempt_At__c!=null ||
                (row.Retry_Count__c!=null && row.Retry_Count__c!=0) || row.Sent_At__c!=null ||
                !String.isBlank(row.Provider_Status__c)) {results.add(new Result(row.Id,'Terminal, uncertain, attempted, claimed or already adopted; preserved for reconciliation'));continue;}
            if (!supportedKey(row)) {results.add(new Result(row.Id,'Unsupported or malformed historical event key; preserved for reconciliation'));continue;}
            // The legacy producer advanced the count before delivery. Adopting that same
            // ordinal as a new-policy reminder would either discard it or count it twice.
            // Keep the intent visible without inventing a receipt or replaying an email.
            if (row.Event_Key__c.contains(':PORTAL_REMINDER:')) {
                held.add(new SMS_Message_Queue__c(Id=row.Id, Status__c='Held',
                    Error_Message__c='Legacy reminder was counted before delivery. Reconcile both channel receipts and count before releasing further acceptance work.'));
                results.add(new Result(row.Id,'Legacy reminder held for reconciliation; key and reminder count preserved'));continue;
            }
            if (row.Original_Due_At__c == null) row.Original_Due_At__c=row.CreatedDate;
            changes.add(row);results.add(new Result(row.Id,'Adopted unsent intent without changing its key or state'));
        }
        VpcsReferralSms.linkMessages(changes);
        changes.addAll(held);
        if (!changes.isEmpty()) update as system changes;
        return results;
    }

    private static Boolean supportedKey(SMS_Message_Queue__c row) {
        if ((row.Related_Lead__c == null) == (row.Related_Opportunity__c == null) || row.Related_Partner__c == null) return false;
        List<String> parts = row.Event_Key__c.split(':');
        Id source = row.Related_Lead__c == null ? row.Related_Opportunity__c : row.Related_Lead__c;
        if (parts.size() < 3 || parts[0] != String.valueOf(source) || parts[parts.size()-1] != String.valueOf(row.Related_Partner__c)) return false;
        if (parts.size() == 3 && row.Related_Lead__c != null &&
            (parts[1] == 'INITIAL_AGENT' || parts[1] == 'INITIAL_LENDER')) return true;
        try {
            if (parts.size() == 4 && row.Related_Lead__c != null && parts[1] == 'PORTAL_REMINDER') {
                Integer attempt = Integer.valueOf(parts[2]);
                return attempt > 0 && attempt <= VpcsReferralClock.MAX_REMINDERS;
            }
            if (parts.size() == 5 && parts[1] == 'STATUS') {
                return Integer.valueOf(parts[2]) >= 0 && String.valueOf(Date.valueOf(parts[3])) == parts[3];
            }
        } catch (Exception malformedKey) { return false; }
        return false;
    }
}
