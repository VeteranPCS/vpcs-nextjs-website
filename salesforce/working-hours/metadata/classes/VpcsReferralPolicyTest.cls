@IsTest
private class VpcsReferralPolicyTest {
    @IsTest
    static void readsThePublishedPolicyAndRestrictsCaptureToASandbox() {
        Vpcs_Referral_Policy__mdt configured = [
            SELECT Enforced__c, Capture_Clock__c FROM Vpcs_Referral_Policy__mdt
            WHERE DeveloperName = 'Default' WITH SYSTEM_MODE LIMIT 1
        ];
        Organization currentOrg = [SELECT IsSandbox FROM Organization WITH SYSTEM_MODE LIMIT 1];

        Assert.areEqual(configured.Enforced__c == true, VpcsReferralPolicy.enabled(),
            'The runtime reads the published activation flag.');
        Assert.areEqual(currentOrg.IsSandbox && configured.Capture_Clock__c == true,
            VpcsReferralPolicy.captureClockEnabled(), 'The published flag enables simulated clock advancement only in a sandbox.');
    }
}
