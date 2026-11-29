/** Temporary WebDev-only probe. Do not include in a Production package. */
public without sharing class WebdevWorkingHoursSmsBacklog implements Queueable {
    private static final Id WEBDEV = '00Djg000000EK8YEAW';
    private static final Id TECH = '0054x000008x6NqAAI';
    private static final Id FIXTURE_AGENT = '001jg000000V70UAAS';
    private static final Integer FIXTURE_COUNT = 11;
    private static final String OPEN_STATUS = 'New:_Attempted';
    private static final String CLOSED_STATUS = 'Closed: Duplicate';

    private final String runId;
    private final Datetime expiresAt;
    private final Datetime opening;
    private final Boolean checkOnly;

    private WebdevWorkingHoursSmsBacklog(String runId, Datetime expiresAt, Datetime opening, Boolean checkOnly) {
        this.runId = runId;
        this.expiresAt = expiresAt;
        this.opening = opening;
        this.checkOnly = checkOnly;
    }

    public static Datetime preflight(String runId, Datetime expiresAt) {
        VpcsReferralHours.Calendar calendar = verifyContainment(runId, expiresAt);
        fixturePhone();
        Assert.isTrue(findLeads(runId).isEmpty(), 'Reconcile the existing run before seeding.');
        Assert.areEqual(0, [
            SELECT COUNT() FROM SMS_Message_Queue__c WHERE Status__c IN ('New', 'Retry', 'Processing') WITH SYSTEM_MODE
        ], 'Reconcile other queued SMS before starting this isolated run.');
        Assert.areEqual(0, [
            SELECT COUNT() FROM Vpcs_Notification_Email__c WHERE Status__c IN ('Pending', 'Processing') WITH SYSTEM_MODE
        ], 'Reconcile other queued email before starting this isolated run.');
        Assert.isTrue(findCaptures(runId).isEmpty(), 'Supply a fresh capture run marker.');
        Datetime now = System.now();
        Assert.isFalse(calendar.isWithin(now), 'Set up the producer outside working hours.');
        Datetime opening = calendar.nextOpening(now);
        Assert.isTrue(opening != null && opening > now.addMinutes(15) && opening.addMinutes(15) < expiresAt,
            'Leave time for both producer jobs before the opening and recovery afterward.');
        return opening;
    }

    public static Id start(String runId, Datetime expiresAt) {
        Datetime opening = preflight(runId, expiresAt);
        AsyncOptions options = new AsyncOptions();
        options.MaximumQueueableStackDepth = 2;
        options.DuplicateSignature = new System.QueueableDuplicateSignature.Builder()
            .addString('s:' + runId).build();
        return System.enqueueJob(new WebdevWorkingHoursSmsBacklog(runId, expiresAt, opening, false), options);
    }

    public void execute(QueueableContext context) {
        VpcsReferralHours.Calendar calendar = verifyContainment(runId, expiresAt);
        Assert.isFalse(calendar.isWithin(System.now()), 'Both probe jobs must run while the real calendar is closed.');
        Assert.areEqual(opening, calendar.nextOpening(System.now()), 'Opening changed after authorization.');
        String phone = fixturePhone();
        Assert.isTrue(AsyncInfo.hasMaxStackDepth(), 'Exercise the native finite Queueable stack.');
        Assert.areEqual(2, AsyncInfo.getMaximumQueueableStackDepth());
        if (checkOnly) {
            Assert.areEqual(2, AsyncInfo.getCurrentQueueableStackDepth());
            verifyQueued(findLeads(runId), opening, phone);
            Assert.isTrue(findCaptures(runId).isEmpty(), 'No SMS may be captured before the opening.');
            return;
        }

        Assert.areEqual(1, AsyncInfo.getCurrentQueueableStackDepth());
        preflight(runId, expiresAt);
        Id childId = System.enqueueJob(new WebdevWorkingHoursSmsBacklog(runId, expiresAt, opening, true));
        Integer occupiedSlots = Limits.getQueueableJobs();
        Assert.areEqual(Limits.getLimitQueueableJobs(), occupiedSlots, 'The real child must occupy the only async slot.');
        Id customerType = Lead.SObjectType.getDescribe().getRecordTypeInfosByDeveloperName()
            .get('Customer').getRecordTypeId();
        List<Lead> leads = new List<Lead>();
        for (Integer index = 0; index < FIXTURE_COUNT; index++) {
            leads.add(new Lead(
                RecordTypeId = customerType, FirstName = 'Synthetic', LastName = leadPrefix(runId) + index, Company = company(runId),
                Status = OPEN_STATUS, Agent__c = FIXTURE_AGENT, WebToLead__c = false,
                Destination_State__c = Math.mod(index, 2) == 0 ? 'CO' : 'FL',
                Next_Contact_Date__c = Date.today().addDays(20)
            ));
        }
        insert as system leads;
        Set<Id> ids = new Map<Id, Lead>(leads).keySet();
        Map<Id, VpcsRegionalStatusMessages.Result> outcomes = VpcsRegionalStatusMessages.enqueue(ids, true);
        Assert.areEqual(ids, outcomes.keySet());
        for (VpcsRegionalStatusMessages.Result outcome : outcomes.values()) {
            Assert.isTrue(outcome.success && outcome.queueId != null, 'The real bulk SMS producer did not commit every row.');
        }
        Assert.areEqual(occupiedSlots, Limits.getQueueableJobs(), 'The producer cannot add a wake.');
        verifyQueued(findLeads(runId), opening, phone);
        System.debug(LoggingLevel.WARN, 'VPCS_SMS_OCCUPIED_CHILD ' + runId + ' ' + context.getJobId() + ' ' + childId);
        System.debug(LoggingLevel.WARN, 'VPCS SMS producer enrolled 11 linked rows. Await the normal recovery schedule.');
    }

    public static void verify(String runId, Datetime expiresAt, Id producerId, Id childId, Boolean closeFixtures) {
        VpcsReferralHours.Calendar calendar = verifyContainment(runId, expiresAt);
        String phone = fixturePhone();
        List<Lead> leads = findLeads(runId);
        List<SMS_Message_Queue__c> rows = findRows(leads, phone);
        Set<Id> eventIds = new Set<Id>();
        Set<String> regionalSenders = new Set<String>();
        Map<Id, Integer> rowsPerClaim = new Map<Id, Integer>();
        Datetime opening = rows[0].Eligible_At__c;
        Assert.isNotNull(opening);
        for (SMS_Message_Queue__c row : rows) {
            Assert.areEqual('Captured', row.Status__c);
            Assert.areEqual(opening, row.Eligible_At__c);
            Datetime captured = row.Notification_Event__r.First_Captured_At__c;
            Assert.isTrue(captured != null && captured >= opening && captured < expiresAt && calendar.isWithin(captured));
            Assert.isNull(row.Notification_Event__r.First_Released_At__c);
            Assert.isFalse(row.Success__c);
            Assert.isNull(row.Message_Id__c);
            Assert.isNull(row.Sent_At__c);
            Assert.isTrue(String.isBlank(row.Provider_Status__c));
            Assert.isNotNull(row.Claim_Job_Id__c);
            Id claimId = (Id)row.Claim_Job_Id__c;
            Integer size = rowsPerClaim.containsKey(claimId) ? rowsPerClaim.get(claimId) + 1 : 1;
            Assert.isTrue(size <= 10, 'The bounded native worker may claim at most ten rows.');
            rowsPerClaim.put(claimId, size);
            eventIds.add(row.Notification_Event__c);
            regionalSenders.add(row.From_Phone_Number__c);
        }
        Assert.areEqual(FIXTURE_COUNT, eventIds.size());
        Assert.areEqual(2, regionalSenders.size(), 'Exercise both regional sender assignments.');
        List<Webdev_Outbound_Capture__c> captures = findCaptures(runId);
        Assert.areEqual(FIXTURE_COUNT, captures.size());
        for (Webdev_Outbound_Capture__c capture : captures) {
            Assert.areEqual(1, capture.Item_Count__c);
            Assert.isTrue(capture.CreatedDate >= opening && capture.CreatedDate < expiresAt);
        }
        verifyJobs(producerId, childId, opening, rowsPerClaim.keySet(), calendar);
        System.debug(LoggingLevel.WARN, 'VPCS native SMS recovery verified: 11 captured rows, two regional senders, ' +
            rowsPerClaim.size() + ' bounded native Queueables, and zero provider receipts.');
        if (closeFixtures == true) closeVerifiedLeads(leads);
    }

    private static void verifyJobs(Id producerId, Id childId, Datetime opening, Set<Id> workerIds,
        VpcsReferralHours.Calendar calendar) {
        Assert.isTrue(producerId != null && childId != null && producerId != childId &&
            producerId.getSObjectType() == AsyncApexJob.SObjectType && childId.getSObjectType() == AsyncApexJob.SObjectType,
            'Supply the exact Seed Queueable and separately observed child IDs.');
        Date priorDate = Date.valueOf(opening.format('yyyy-MM-dd', 'America/Los_Angeles')).addDays(-1);
        Datetime priorMorning = Datetime.newInstanceGmt(priorDate, Time.newInstance(12, 0, 0, 0));
        Datetime closedAt = calendar.nextOpening(priorMorning).addHours(8);
        Assert.isTrue(closedAt.format('HH:mm:ss', 'America/Los_Angeles') == '17:00:00' &&
            closedAt < opening && calendar.nextOpening(closedAt) == opening, 'Use the exact prior Pacific closed window.');
        Map<Id, AsyncApexJob> probeJobs = new Map<Id, AsyncApexJob>([
            SELECT Id, ParentJobId, CreatedById, Status, NumberOfErrors, CreatedDate, CompletedDate FROM AsyncApexJob
            WHERE CreatedDate >= :closedAt AND CreatedDate < :opening AND JobType = 'Queueable'
                AND ApexClass.Name = 'WebdevWorkingHoursSmsBacklog' WITH SYSTEM_MODE LIMIT 3
        ]);
        Assert.areEqual(new Set<Id>{producerId, childId}, probeJobs.keySet(),
            'Require the exact two jobs in the full closed-hours helper census.');
        for (AsyncApexJob probe : probeJobs.values()) {
            Assert.isTrue(probe.CreatedById == TECH && probe.Status == 'Completed' && probe.NumberOfErrors == 0 &&
                probe.CompletedDate != null && probe.CompletedDate >= probe.CreatedDate && probe.CompletedDate < opening,
                'Both exact jobs must complete successfully under the pinned Tech actor before opening.');
        }
        AsyncApexJob producer = probeJobs.get(producerId);
        AsyncApexJob child = probeJobs.get(childId);
        Assert.isTrue(producer.ParentJobId == null && (child.ParentJobId == null || child.ParentJobId == producerId) &&
            child.CreatedDate >= producer.CreatedDate && child.CreatedDate <= producer.CompletedDate &&
            child.CompletedDate >= producer.CompletedDate,
            'The complete native chronology and any returned parent relationship must agree with the seed.');
        System.debug(LoggingLevel.WARN, 'VPCS_SMS_PRODUCER_JOBS ' + JSON.serialize(probeJobs.values()));
        Assert.isTrue(workerIds.size() >= 2);
        Assert.areEqual(workerIds.size(), [
            SELECT COUNT() FROM AsyncApexJob WHERE Id IN :workerIds AND JobType = 'Queueable'
                AND ApexClass.Name = 'VpcsRegionalSmsWorker' AND Status = 'Completed' AND NumberOfErrors = 0
                AND CreatedDate >= :opening WITH SYSTEM_MODE
        ]);
        Assert.isTrue(0 < [
            SELECT COUNT() FROM AsyncApexJob WHERE ApexClass.Name = 'VpcsRegionalSmsRecovery'
                AND JobType = 'BatchApex' AND Status = 'Completed' AND NumberOfErrors = 0
                AND CreatedDate >= :opening WITH SYSTEM_MODE
        ], 'Require the actual recovery Batch Apex job.');
    }

    private static VpcsReferralHours.Calendar verifyContainment(String runId, Datetime expiresAt) {
        Organization org = [SELECT Id, IsSandbox FROM Organization WITH SYSTEM_MODE LIMIT 1];
        Assert.isTrue(org.Id == WEBDEV && org.IsSandbox && UserInfo.getUserId() == TECH,
            'Only the identified WebDev Tech operator can run this rehearsal.');
        Assert.isTrue(runId != null && Pattern.matches('wh-sms-[A-Za-z0-9-]{4,16}', runId));
        Assert.areEqual(runId, Label.VPCS_Webdev_Capture_Run_Id);
        Assert.areEqual(WebdevOutboundCapture.Mode.Capture, WebdevOutboundCapture.messagingMode());
        Datetime now = System.now();
        WebdevControlledSms.DeliveryWindow permit = WebdevControlledSmsPolicy.window();
        Assert.isTrue(permit == null || (permit.expiresAt != null && permit.expiresAt <= now),
            'Remove any active or upcoming SMS permit first.');
        Assert.isTrue(expiresAt != null && expiresAt > now && expiresAt <= now.addHours(24));
        Assert.isTrue(VpcsReferralPolicy.enabled() && VpcsReferralPolicy.captureClockEnabled() &&
            VpcsRegionalDispatchControl.enabled());
        Datetime dispatcherNow = VpcsReferralHours.now();
        Assert.isTrue(dispatcherNow >= now && dispatcherNow <= now.addSeconds(1), 'This rehearsal uses the real clock.');
        VpcsReferralHours.Calendar calendar = VpcsReferralHours.current();
        Assert.isNotNull(calendar, 'The installed referral calendar is required.');
        return calendar;
    }

    private static String fixturePhone() {
        Account agent = [
            SELECT Name, IsPersonAccount, RecordType.DeveloperName, Active_on_Website__pc, PersonMobilePhone, Phone
            FROM Account WHERE Id = :FIXTURE_AGENT WITH SYSTEM_MODE
        ];
        Assert.isTrue(agent.IsPersonAccount && agent.Active_on_Website__pc &&
            agent.RecordType.DeveloperName == 'PersonAccountAgent' &&
            agent.Name.startsWith('[VPCS WEBDEV TEST] webdev-initial-20261125'));
        String phone = VpcsRegionalSms.phone(agent.PersonMobilePhone, agent.Phone);
        Assert.isTrue(phone != null && Pattern.matches('^\\+1[2-9][0-9]{2}55501[0-9]{2}$', phone),
            'The existing verified synthetic Agent must already have a reserved fiction number.');
        return phone;
    }

    private static List<Lead> findLeads(String runId) {
        Set<String> names = new Set<String>();
        for (Integer index = 0; index < FIXTURE_COUNT; index++) names.add(leadPrefix(runId) + index);
        String exactCompany = company(runId);
        return [
            SELECT Id, RecordType.DeveloperName, IsConverted, WebToLead__c, Status, Destination_State__c,
                   Agent__c, Lender__c, Phone, MobilePhone, Email, Referral_Initial_Handoff_At__c,
                   Referral_Clock_Due_At__c, Next_Contact_Date__c
            FROM Lead WHERE Company = :exactCompany AND LastName IN :names WITH SYSTEM_MODE LIMIT 12
        ];
    }

    private static List<SMS_Message_Queue__c> findRows(List<Lead> leads, String phone) {
        Assert.areEqual(FIXTURE_COUNT, leads.size());
        Map<Id, Lead> sources = new Map<Id, Lead>(leads);
        Set<Id> ids = sources.keySet();
        List<SMS_Message_Queue__c> rows = [
            SELECT Id, Status__c, From_Phone_Number__c, To_Phone_Number__c, Related_Lead__c, Related_Partner__c,
                   Eligible_At__c, Claim_Job_Id__c, Success__c, Message_Id__c, Sent_At__c, Provider_Status__c,
                   Notification_Event__c, Notification_Event__r.Kind__c, Notification_Event__r.Source_Record_Id__c,
                   Notification_Event__r.First_Released_At__c, Notification_Event__r.First_Captured_At__c
            FROM SMS_Message_Queue__c WHERE Related_Lead__c IN :ids WITH SYSTEM_MODE LIMIT 12
        ];
        Assert.areEqual(FIXTURE_COUNT, rows.size());
        Set<Id> seen = new Set<Id>();
        for (SMS_Message_Queue__c row : rows) {
            Lead lead = sources.get(row.Related_Lead__c);
            Assert.isTrue(seen.add(lead.Id));
            Assert.isTrue(lead.RecordType.DeveloperName == 'Customer' && !lead.IsConverted && !lead.WebToLead__c &&
                (lead.Status == OPEN_STATUS || lead.Status == CLOSED_STATUS));
            Assert.areEqual(FIXTURE_AGENT, lead.Agent__c);
            Assert.isNull(lead.Lender__c);
            Assert.isTrue(String.isBlank(lead.Phone) && String.isBlank(lead.MobilePhone) && String.isBlank(lead.Email));
            Assert.isNull(lead.Referral_Initial_Handoff_At__c);
            Assert.isNull(lead.Referral_Clock_Due_At__c);
            Assert.areEqual(FIXTURE_AGENT, row.Related_Partner__c);
            Assert.areEqual(phone, row.To_Phone_Number__c);
            Assert.areEqual(VpcsCustomerRouting.forLead(lead).sender(), row.From_Phone_Number__c);
            Assert.isNotNull(row.Notification_Event__c);
            Assert.areEqual('STATUS', row.Notification_Event__r.Kind__c);
            Assert.areEqual(String.valueOf(lead.Id), row.Notification_Event__r.Source_Record_Id__c);
        }
        return rows;
    }

    private static void verifyQueued(List<Lead> leads, Datetime opening, String phone) {
        for (SMS_Message_Queue__c row : findRows(leads, phone)) {
            Assert.areEqual('New', row.Status__c);
            Assert.isNull(row.Claim_Job_Id__c);
            Assert.areEqual(opening, row.Eligible_At__c);
            Assert.isNull(row.Notification_Event__r.First_Captured_At__c);
            Assert.isNull(row.Notification_Event__r.First_Released_At__c);
        }
    }

    private static List<Webdev_Outbound_Capture__c> findCaptures(String runId) {
        return [
            SELECT CreatedDate, Item_Count__c FROM Webdev_Outbound_Capture__c
            WHERE Run_Id__c = :runId AND Action__c = 'Sms' WITH SYSTEM_MODE LIMIT 12
        ];
    }

    private static void closeVerifiedLeads(List<Lead> leads) {
        List<Lead> close = new List<Lead>();
        for (Lead lead : leads) {
            if (lead.Status == OPEN_STATUS) close.add(new Lead(Id = lead.Id, Status = CLOSED_STATUS, Next_Contact_Date__c = null));
        }
        if (!close.isEmpty()) update as system close;
        System.debug(LoggingLevel.WARN, 'VPCS SMS synthetic Leads closed: ' + close.size());
    }

    private static String leadPrefix(String runId) { return '[VPCS WEBDEV TEST] ' + runId + ' '; }
    private static String company(String runId) { return 'VPCS WebDev SMS backlog ' + runId; }
}
