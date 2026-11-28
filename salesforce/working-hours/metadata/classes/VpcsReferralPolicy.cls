/** Explicit activation is separate from deploying the additive schema and calendar. */
public without sharing class VpcsReferralPolicy {
    @TestVisible private static Boolean testEnabled;
    @TestVisible private static Boolean testCaptureClock;

    public static Boolean enabled() {
        if (Test.isRunningTest() && testEnabled != null) return testEnabled;
        Vpcs_Referral_Policy__mdt policy = Vpcs_Referral_Policy__mdt.getInstance('Default');
        return policy != null && policy.Enforced__c == true;
    }

    /** Only explicit sandbox simulation may advance clocks without actual delivery. */
    public static Boolean captureClockEnabled() {
        if (Test.isRunningTest() && testCaptureClock != null) return testCaptureClock;
        Vpcs_Referral_Policy__mdt policy = Vpcs_Referral_Policy__mdt.getInstance('Default');
        return policy != null && policy.Capture_Clock__c == true &&
            [SELECT IsSandbox FROM Organization WITH SYSTEM_MODE LIMIT 1].IsSandbox;
    }
}
