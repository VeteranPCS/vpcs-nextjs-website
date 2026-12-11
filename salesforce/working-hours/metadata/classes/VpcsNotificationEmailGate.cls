/** Permits only the native email interview armed by the verified outbox claim in this transaction. */
public without sharing class VpcsNotificationEmailGate {
    private static final Map<String, Permit> armed = new Map<String, Permit>();

    private class Permit {
        private final String deliveryId;
        private final String actionName;
        private final String recordId;
        private final String relatedRecordId;
        private final Boolean pacific;

        private Permit(Id deliveryId, String actionName, String recordId, String relatedRecordId, Boolean pacific) {
            this.pacific = pacific;
            this.deliveryId = String.valueOf(deliveryId);
            this.actionName = actionName;
            this.recordId = recordId;
            this.relatedRecordId = relatedRecordId;
        }

        private Boolean matches(Request request) {
            return deliveryId.equals(request.deliveryId) && actionName.equals(request.actionName) &&
                recordId.equals(request.recordId) &&
                (relatedRecordId == null ? String.isEmpty(request.relatedRecordId) : relatedRecordId.equals(request.relatedRecordId));
        }
    }

    public class Request {
        @InvocableVariable(required=true) public String dispatchCapability;
        @InvocableVariable(required=true) public String deliveryId;
        @InvocableVariable(required=true) public String actionName;
        @InvocableVariable(required=true) public String recordId;
        @InvocableVariable public String relatedRecordId;
    }

    public class Result {
        @InvocableVariable public Boolean allowed = false;
        @InvocableVariable public Boolean deferred = false;
    }

    // The outbox calls this after matching the running job's committed claim and rechecking its current context.
    // No Flow action, Aura method or REST endpoint can arm a capability.
    public static String arm(Id deliveryId, String actionName, String recordId, String relatedRecordId) {
        return arm(deliveryId, actionName, recordId, relatedRecordId, false);
    }

    public static String arm(Id deliveryId, String actionName, String recordId, String relatedRecordId, Boolean pacific) {
        if (deliveryId == null || String.isBlank(actionName) || String.isBlank(recordId)) {
            throw new VpcsNotificationEvent.WriteException('A native email capability requires a delivery, action, and source.');
        }
        String capability = EncodingUtil.convertToHex(Crypto.generateAesKey(256));
        armed.put(capability, new Permit(deliveryId, actionName, recordId, relatedRecordId, pacific));
        return capability;
    }

    public static void disarm(List<String> capabilities) {
        for (String capability : capabilities) armed.remove(capability);
    }

    @InvocableMethod(label='Authorize one claimed referral email interview')
    public static List<Result> consume(List<Request> requests) {
        List<Result> results = new List<Result>();
        for (Request request : requests) {
            Result result = new Result();
            results.add(result);
            if (request == null || String.isBlank(request.dispatchCapability)) continue;
            Permit permit = armed.remove(request.dispatchCapability);
            if (permit == null || !permit.matches(request)) continue;
            result.allowed = VpcsNotificationEmail.dispatchEnabled() && VpcsReferralDeliveryPolicy.emailOpen(permit.pacific, VpcsReferralHours.now());
            result.deferred = !result.allowed;
        }
        return results;
    }
}
