// Temporary helper lives outside release metadata. Deploy it only to verified WebDev.
// This anonymous launcher uses the running operator permissions; the guarded Queueable is compiled separately.
// Copy this entry point into the private operator directory and set the approved inputs.
// Leave the ordinary recovery schedule active. Do not manually wake the queue or arm live permits.
String action = 'PREFLIGHT';
String runId = '';
Datetime expiresAt = null;
Id producerId = null;
Id childId = null;

switch on action {
    when 'PREFLIGHT' {
        Datetime opening = WebdevWorkingHoursSmsBacklog.preflight(runId, expiresAt);
        System.debug(LoggingLevel.WARN, 'VPCS SMS backlog preflight passed. Next opening UTC ' + opening);
    }
    when 'SEED' {
        Id job = WebdevWorkingHoursSmsBacklog.start(runId, expiresAt);
        System.debug(LoggingLevel.WARN, 'VPCS SMS producer job ' + job);
    }
    when 'VERIFY', 'CLEANUP' {
        WebdevWorkingHoursSmsBacklog.verify(runId, expiresAt, producerId, childId, action == 'CLEANUP');
    }
    when else {
        Assert.fail('Use PREFLIGHT, SEED, VERIFY, or CLEANUP.');
    }
}
