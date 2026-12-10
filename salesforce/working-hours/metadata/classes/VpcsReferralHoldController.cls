/** Internal Lead action for the regional owner to pause or resume referral notifications. */
public with sharing class VpcsReferralHoldController {
    private static final String MANAGE_PERMISSION = 'VPCS_Manage_Notification_Hold';
    private static final Set<String> CLOSED_STATUSES = new Set<String>{
        'Closed: Converted', 'Closed: Disqualified', 'Closed: Duplicate'
    };

    @AuraEnabled(cacheable=true)
    public static VpcsReferralPortalStatus getState(Id leadId) {
        if (!mayManage(leadId)) {
            return null;
        }
        if (leadId.getSObjectType() == Opportunity.SObjectType) {
            return opportunityState(readOpportunity(leadId, false));
        }
        Lead record = readOwnedLead(leadId);
        if (!canAccessHold(record)) {
            return null;
        }
        VpcsReferralPortalStatus result;
        if (VpcsReferralPortalStatus.isPending(record)) {
            VpcsReferralHours.Calendar calendar = VpcsReferralDeliveryPolicy.calendar(record, null);
            VpcsReferralNotificationEvidence.PendingChannels initialEligible = calendar == null ? null :
                VpcsReferralPortalStatus.queuedInitialEligibility(new List<Lead>{record}).get(record.Id);
            result = VpcsReferralPortalStatus.forLead(record, calendar, VpcsReferralHours.now(), initialEligible,
                initialEligible != null && VpcsRegionalDispatchControl.enabled());
        } else {
            result = new VpcsReferralPortalStatus();
            if (record.Referral_Held__c == true) {
                result.status = 'Paused';
            } else if (String.isNotBlank(record.Referral_Clock_Issue__c)) {
                result.status = 'Delivery issue';
            }
        }
        result.leadId = record.Id;
        result.held = record.Referral_Held__c == true;
        result.holdReason = record.Referral_Hold_Reason__c;
        result.version = versionFor(record);
        return result;
    }

    @AuraEnabled
    public static void setHold(Id leadId, Boolean held, String reason, String expectedVersion) {
        if (!mayManage(leadId) || held == null || String.isBlank(expectedVersion)) {
            throw failure('This referral is unavailable.');
        }
        if (held && (String.isBlank(reason) || reason.trim().length() > 255)) {
            throw failure('Enter a hold reason of 1 to 255 characters.');
        }
        if (leadId.getSObjectType() == Opportunity.SObjectType) {
            changeOpportunity(leadId, held, reason, expectedVersion);
            return;
        }
        Id ownerId = UserInfo.getUserId();
        List<Lead> locked = [
            SELECT Id FROM Lead WHERE Id = :leadId AND OwnerId = :ownerId WITH SYSTEM_MODE FOR UPDATE
        ];
        if (locked.isEmpty()) {
            throw failure('This referral is unavailable.');
        }
        Lead record = readOwnedLead(leadId);
        if (!canAccessHold(record) || (held && CLOSED_STATUSES.contains(record.Status))) {
            throw failure('This referral is unavailable.');
        }
        if (expectedVersion != versionFor(record)) {
            throw failure('This referral changed. Review the latest status and try again.');
        }
        if (held == (record.Referral_Held__c == true)) {
            return;
        }
        // Governed claims lock the Lead first and commit before releasing a channel.
        // A committed claim can already be making a provider request.
        if (VpcsReferralNotificationEvidence.hasInFlightNotification(leadId)) {
            throw failure('A notification is being sent. Wait for it to finish, then try again.');
        }
        if (CLOSED_STATUSES.contains(record.Status)) {
            // The closing notice can resume eligibility without resuming the retired reminder clock.
            record.Referral_Held__c = false;
            record.Referral_Held_At__c = null;
            record.Referral_Hold_Reason__c = null;
            record.Referral_Clock_Due_At__c = null;
            record.Referral_Clock_Remaining_Ms__c = null;
        } else {
            VpcsReferralHours.Calendar calendar = VpcsReferralDeliveryPolicy.calendar(record, null);
            Datetime at = VpcsReferralHours.now();
            Boolean changed = held
                ? VpcsReferralClock.hold(record, calendar, at, reason)
                : VpcsReferralClock.release(record, calendar, at);
            if (!changed) {
                throw failure('The hold could not be updated. Contact Tech if the problem continues.');
            }
        }
        // The custom permission authorizes this narrow operation without granting field edits.
        update as system new Lead(
            Id = record.Id,
            Referral_Held__c = record.Referral_Held__c,
            Referral_Held_At__c = record.Referral_Held_At__c,
            Referral_Hold_Reason__c = record.Referral_Hold_Reason__c,
            Referral_Clock_Due_At__c = record.Referral_Clock_Due_At__c,
            Referral_Clock_Remaining_Ms__c = record.Referral_Clock_Remaining_Ms__c
        );
    }

    private static Opportunity readOpportunity(Id id, Boolean lockRecord) {
        Id owner = UserInfo.getUserId();
        String query = 'SELECT Id, OwnerId, SystemModstamp, RecordTypeId, StageName, IsClosed, Agent__c, Lender__c,' +
            ' Referral_Delivery_Policy__c, Destination_State__c, Referral_Held__c, Referral_Hold_Reason__c FROM Opportunity' +
            ' WHERE Id = :id AND OwnerId = :owner' + (lockRecord ? ' FOR UPDATE' : '');
        List<Opportunity> rows = Database.queryWithBinds(query,
            new Map<String,Object>{'id'=>id, 'owner'=>owner}, AccessLevel.SYSTEM_MODE);
        return rows.isEmpty() ? null : rows[0];
    }

    private static VpcsReferralPortalStatus opportunityState(Opportunity deal) {
        if (deal == null || !VpcsCustomerRouting.isCustomer(deal) ||
            VpcsCustomerRouting.forOpportunity(deal).binding?.ownerId != deal.OwnerId ||
            (!VpcsCustomerRouting.isOpenCustomer(deal) && !deal.Referral_Held__c)) return null;
        VpcsReferralPortalStatus result = new VpcsReferralPortalStatus();
        result.leadId = deal.Id;
        result.held = deal.Referral_Held__c;
        result.status = result.held ? 'Paused' : null;
        result.holdReason = deal.Referral_Hold_Reason__c;
        result.version = EncodingUtil.convertToHex(Crypto.generateDigest('SHA-256',
            Blob.valueOf(JSON.serialize(new List<Object>{deal.Id, deal.OwnerId, deal.SystemModstamp, deal.StageName,
                deal.Agent__c, deal.Lender__c, deal.Destination_State__c, result.held, result.holdReason}))));
        return result;
    }

    private static void changeOpportunity(Id id, Boolean held, String reason, String version) {
        Opportunity deal = readOpportunity(id, true);
        VpcsReferralPortalStatus state = opportunityState(deal);
        if (state == null || (held && !VpcsCustomerRouting.isOpenCustomer(deal))) {
            throw failure('This referral is unavailable.');
        }
        if (state.version != version) throw failure('This referral changed. Review the latest status and try again.');
        if (state.held == held) return;
        if (VpcsReferralNotificationEvidence.hasInFlightNotification(id)) {
            throw failure('A notification is being sent. Wait for it to finish, then try again.');
        }
        update as system new Opportunity(Id=id, Referral_Held__c=held, Referral_Hold_Reason__c=held ? reason.trim() : null);
        if (!held) VpcsNotificationEmail.resumePartnerEmails(new Set<Id>{id});
    }

    private static Boolean mayManage(Id recordId) {
        if (recordId == null) return false;
        Schema.SObjectType type = recordId.getSObjectType();
        return UserInfo.getUserType() == 'Standard'
            && FeatureManagement.checkPermission(MANAGE_PERMISSION)
            && (type == Lead.SObjectType || type == Opportunity.SObjectType)
            && type.getDescribe().isUpdateable()
            && VpcsReferralPolicy.enabled();
    }

    private static Lead readOwnedLead(Id leadId) {
        Id ownerId = UserInfo.getUserId();
        List<Lead> leads = [
            SELECT Id, OwnerId, SystemModstamp, RecordTypeId, Status, IsConverted, Agent__c,
                   Lender__c, Description, Additional_Comments__c, Referral_Delivery_Policy__c, Destination_State__c,
                   Referral_Offer_Response__c, Referral_Assignment_Sequence__c, Routing_Status_Sequence__c, Next_Contact_Date__c,
                   Referral_Held__c, Referral_Held_At__c, Referral_Hold_Reason__c,
                   Referral_Clock_Due_At__c, Referral_Clock_Remaining_Ms__c,
                   Referral_Initial_Handoff_At__c, Referral_Clock_Adopted_At__c, Referral_Clock_Issue__c
            FROM Lead WHERE Id = :leadId AND OwnerId = :ownerId WITH SYSTEM_MODE
        ];
        return leads.isEmpty() ? null : leads[0];
    }

    private static Boolean canAccessHold(Lead record) {
        return record != null && VpcsCustomerRouting.isCustomer(record) && record.IsConverted != true
            && (VpcsCustomerRouting.isOpenCustomer(record) ||
                (record.Referral_Held__c == true && CLOSED_STATUSES.contains(record.Status)))
            && !VpcsCustomerRouting.isSpam(record)
            && VpcsCustomerRouting.forLead(record).binding?.ownerId == record.OwnerId;
    }

    private static String versionFor(Lead record) {
        // Include the managed state so two changes inside one timestamp resolution still differ.
        String values = JSON.serialize(new List<Object>{
            record.Id, record.SystemModstamp, record.Status, record.Agent__c, record.Lender__c, record.Destination_State__c,
            record.Referral_Held__c, record.Referral_Held_At__c, record.Referral_Hold_Reason__c,
            record.Referral_Initial_Handoff_At__c, record.Referral_Clock_Adopted_At__c, record.Referral_Clock_Due_At__c,
            record.Referral_Clock_Remaining_Ms__c, record.Referral_Clock_Issue__c
        });
        return EncodingUtil.convertToHex(Crypto.generateDigest('SHA-256', Blob.valueOf(values)));
    }

    private static AuraHandledException failure(String message) {
        AuraHandledException error = new AuraHandledException(message);
        error.setMessage(message);
        return error;
    }
}
