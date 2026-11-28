/** WebDev-only one-use authorization for a fixed-recipient native email Flow. */
public without sharing class WebdevWorkingHoursEmailPermit {
    private static final Id WEBDEV = '00Djg000000EK8YEAW';
    private static final String MARKER = '[VPCS WEBDEV TEST]';
    private static final String TECH = 'tech@veteranpcs.com';
    private static final String LOCATION = 'VPCS WebDev synthetic location';
    private static final String WORKFLOW = 'Vpcs_Webdev_Referral_Email_Dispatch';
    private static final Set<Id> attempted = new Set<Id>();
    @TestVisible private static Window testWindow;
    @TestVisible private static Boolean testWorkingNow;
    @TestVisible private static Slot armed;
    private static Boolean consumed;

    public class Slot {
        public Id deliveryId;
        public Id eventId;
        public Id leadId;
        public Id partnerId;
        public String actionName;
        public String eventKey;
        public String scenario;
        public String lastName;
        public String submissionId;

        public Slot(Id deliveryId, Id eventId, Id leadId, Id partnerId, String actionName, String eventKey,
            String scenario, String lastName, String submissionId) {
            this.deliveryId = deliveryId;
            this.eventId = eventId;
            this.leadId = leadId;
            this.partnerId = partnerId;
            this.actionName = actionName;
            this.eventKey = eventKey;
            this.scenario = scenario;
            this.lastName = lastName;
            this.submissionId = submissionId;
        }
    }

    public class Window {
        public String run;
        public Datetime issuedAt;
        public Datetime expiresAt;
        public List<Slot> slots;

        public Window(String run, Datetime issuedAt, Datetime expiresAt, List<Slot> slots) {
            this.run = run;
            this.issuedAt = issuedAt;
            this.expiresAt = expiresAt;
            this.slots = slots;
        }
    }

    public class Outcome {
        public String status;
        public Datetime handoff;

        private Outcome(String status, Datetime handoff) {
            this.status = status;
            this.handoff = handoff;
        }
    }

    public class Request {
        @InvocableVariable(required=true) public String recordId;
        @InvocableVariable(required=true) public String actionName;
    }

    public class Authorization {
        @InvocableVariable public Boolean allowed = false;
    }

    private static Window configuration() {
        return Test.isRunningTest() && testWindow != null ? testWindow : WebdevWorkingHoursEmailPolicy.window();
    }

    @TestVisible
    private static Boolean isWebDev(Id orgId, WebdevOutboundCapture.Mode mode) {
        return orgId == WEBDEV && mode == WebdevOutboundCapture.Mode.Capture;
    }

    @TestVisible
    private static Boolean active(Window window, Datetime at) {
        if (window == null || !isWebDev((Id)UserInfo.getOrganizationId(), WebdevOutboundCapture.mode()) ||
            !Label.VPCS_Webdev_Capture_Run_Id.equals(window.run) || window.slots == null || window.slots.size() != 4 ||
            window.issuedAt == null || window.expiresAt == null || window.issuedAt > at || window.expiresAt <= at ||
            window.expiresAt.getTime() - window.issuedAt.getTime() > 1800000L) return false;
        if (Test.isRunningTest() && testWorkingNow != null) return testWorkingNow;
        return VpcsReferralPolicy.enabled() && VpcsRegionalDispatchControl.enabled() &&
            VpcsReferralHours.current()?.isWithin(at) == true;
    }

    private static Slot slotFor(Window window, Id deliveryId) {
        if (window != null && window.slots != null) {
            for (Slot slot : window.slots) {
                if (slot.deliveryId == deliveryId) return slot;
            }
        }
        return null;
    }

    public static Outcome sendOrCapture(Id deliveryId, Id jobId) {
        Window window = configuration();
        Slot slot = slotFor(window, deliveryId);
        if (slot == null) return new Outcome('Captured', VpcsReferralHours.now());
        // The dispatcher has already locked and qualified the committed delivery claim.
        if (jobId == null || !active(window, System.now()) || !matchesClaim(window, slot, jobId) || !attempted.add(deliveryId)) {
            return new Outcome('Held', VpcsReferralHours.now());
        }
        armed = slot;
        consumed = false;
        Datetime handoff;
        try {
            Invocable.Action nativeFlow = Invocable.Action.createCustomAction('flow', WORKFLOW);
            nativeFlow.setInvocations(new List<Map<String, Object>>{new Map<String, Object>{
                'recordId'=>String.valueOf(slot.leadId), 'actionName'=>slot.actionName
            }});
            handoff = VpcsReferralHours.now();
            List<Invocable.Action.Result> results = nativeFlow.invoke();
            Boolean accepted = consumed == true && results != null && results.size() == 1 && results[0].isSuccess() &&
                results[0].getOutputParameters() != null && (Boolean)results[0].getOutputParameters().get('handedOff') == true;
            return new Outcome(accepted ? 'Accepted' : 'Held', handoff);
        } catch (Exception uncertain) {
            return new Outcome('Held', handoff);
        } finally {
            armed = null;
            consumed = false;
        }
    }

    @InvocableMethod(label='Check exact WebDev email permit')
    public static List<Authorization> allowNative(List<Request> requests) {
        List<Authorization> results = new List<Authorization>();
        for (Request request : requests) {
            Authorization result = new Authorization();
            if (armed != null && request != null && armed.actionName.equals(request.actionName) &&
                VpcsNotificationEvent.recordId(request.recordId) == armed.leadId && active(configuration(), System.now())) {
                result.allowed = true;
                armed = null;
                consumed = true;
            }
            results.add(result);
        }
        return results;
    }

    @TestVisible
    private static Boolean matchesClaim(Window window, Slot slot, Id jobId) {
        Id deliveryId = slot.deliveryId;
        List<Vpcs_Notification_Email__c> matches = [
            SELECT Status__c, Claim_Job_Id__c, Action_Name__c, Action_Record_Id__c, Notification_Event__c,
                   Notification_Event__r.Event_Key__c, Notification_Event__r.Source_Record_Id__c,
                   Notification_Event__r.Reconciliation_Required__c
            FROM Vpcs_Notification_Email__c WHERE Id=:deliveryId WITH SYSTEM_MODE LIMIT 1
        ];
        if (matches.isEmpty()) return false;
        Vpcs_Notification_Email__c row = matches[0];
        if (row.Status__c != 'Processing' || VpcsNotificationEvent.recordId(row.Claim_Job_Id__c) != jobId ||
            row.Notification_Event__c != slot.eventId || !slot.actionName.equals(row.Action_Name__c) ||
            VpcsNotificationEvent.recordId(row.Action_Record_Id__c) != slot.leadId ||
            !slot.eventKey.equals(row.Notification_Event__r?.Event_Key__c) ||
            VpcsNotificationEvent.recordId(row.Notification_Event__r?.Source_Record_Id__c) != slot.leadId ||
            row.Notification_Event__r.Reconciliation_Required__c == true) return false;
        Id leadId = slot.leadId;
        List<Lead> leads = [
            SELECT Id, RecordTypeId, IsConverted, Status, OwnerId, Destination_State__c, FirstName, LastName, Email,
                   Description, Additional_Comments__c, Current_Base__c, Destination_Base__c, VPCS_Submission_ID__c,
                   Agent__c, Lender__c, Phone, MobilePhone, Referral_Held__c
            FROM Lead WHERE Id=:leadId WITH SYSTEM_MODE LIMIT 1
        ];
        return !leads.isEmpty() && matchesFixture(leads[0], window, slot);
    }

    @TestVisible
    private static Boolean matchesFixture(Lead lead, Window window, Slot slot) {
        if (!VpcsCustomerRouting.isOpenCustomer(lead) || VpcsCustomerRouting.isSpam(lead) || lead.Referral_Held__c == true ||
            !MARKER.equals(lead.FirstName) || !slot.lastName.equals(lead.LastName) || !TECH.equals(lead.Email) ||
            !slot.submissionId.equals(lead.VPCS_Submission_ID__c) || String.isNotBlank(lead.Phone) ||
            String.isNotBlank(lead.MobilePhone) || !'Synthetic routing delivery verification'.equals(lead.Additional_Comments__c)) return false;
        Boolean agent = slot.scenario.startsWith('Agent');
        String state = slot.scenario.endsWith('CO') ? 'CO' : 'FL';
        if ((agent ? lead.Agent__c : lead.Lender__c) != slot.partnerId || !state.equals(lead.Destination_State__c)) return false;
        if (!((lead.Current_Base__c == null && lead.Destination_Base__c == null) ||
            (LOCATION.equals(lead.Current_Base__c) && LOCATION.equals(lead.Destination_Base__c)))) return false;
        String firstLine = MARKER + ' ' + window.run + ' ' + slot.submissionId;
        if (lead.Description == null || !(firstLine.equals(lead.Description) ||
            lead.Description.startsWith(firstLine + '\n') || lead.Description.startsWith(firstLine + '\r\n'))) return false;
        return VpcsCustomerRouting.forLead(lead).binding?.ownerId == lead.OwnerId;
    }
}
