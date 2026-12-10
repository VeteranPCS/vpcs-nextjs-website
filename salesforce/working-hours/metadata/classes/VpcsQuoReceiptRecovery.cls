/** Explicitly scheduled by the operator after activation; never sends messages. */
public without sharing class VpcsQuoReceiptRecovery implements Schedulable {
    public void execute(SchedulableContext context) {
        if (VpcsQuoReceipt.enabled()) System.enqueueJob(new VpcsQuoReceipt.Poll());
    }
}
