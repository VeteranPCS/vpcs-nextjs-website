import assert from 'node:assert/strict';
import { test } from 'node:test';
import { audit, deadlineEvidence, isOpen, queueEvidence, workingMilliseconds } from './audit-queue.mjs';

const id = (prefix, suffix) => `${prefix}${String(suffix).padStart(12, '0')}`;
const ORG = { id: id('00D', 1), isSandbox: true };
const LEAD = id('00Q', 1);
const EVENT = id('a01', 1);
const EMAIL = id('a02', 1);
const JOB = id('707', 1);
const NOW = Date.parse('2026-03-08T16:06:00Z');
const OLD_ELIGIBLE = '2026-03-08T00:55:00Z';
const LIVE_CONFIG = { exactCalendar: true, enabled: true, dispatchEnabled: true, sendersByRegion: new Map() };
const sentinels = { note: 'private source text should stay in memory', email: 'internal-evidence@example.test' };

function input(status = 'Pending') {
  const source = { Id: LEAD, attributes: { type: 'Lead' }, RecordType: { DeveloperName: 'Customer' },
    IsConverted: false, Referral_Held__c: false, Status: 'New:_Not_Contacted', Description: sentinels.note };
  const event = { Id: EVENT, Source_Record_Id__c: LEAD, Kind__c: 'UNASSIGNED',
    Recipient_Role__c: 'ADMIN', Expected_Status__c: source.Status, Eligible_At__c: OLD_ELIGIBLE };
  const row = { Id: EMAIL, Status__c: status, Notification_Event__c: EVENT, Notification_Event__r: event,
    Action_Record_Id__c: LEAD, Action_Name__c: 'Lead.New_Lead_Alert_Unassigned_Customer',
    Next_Eligible_At__c: OLD_ELIGIBLE, Original_Due_At__c: '2026-03-06T17:00:00Z' };
  const records = { sources: new Map([[LEAD, source]]), forms: new Map(), tasks: new Map(), jobs: new Map() };
  return { source, event, row, records };
}

function assignedInitialInput(status = 'New:_Attempted') {
  const { source, event, row: email, records } = input();
  const agent = id('001', 1);
  const owner = id('005', 1);
  const sender = '+17195550120';
  const recipient = '+17195550121';
  const key = `${LEAD}:INITIAL_AGENT:${agent}`;
  Object.assign(source, { OwnerId: owner, Destination_State__c: 'CO', Agent__c: agent, Lender__c: null,
    Agent__r: { PersonEmail: sentinels.email, PersonMobilePhone: recipient }, Agent_Email__c: sentinels.email,
    WebToLead__c: true, Status: status, Routing_Status_Sequence__c: 2 });
  Object.assign(event, { Kind__c: 'INITIAL_AGENT', Recipient_Role__c: 'AGENT', Partner_Record_Id__c: agent,
    Expected_Status__c: status, Status_Sequence__c: 2, Assignment_Version__c: `${owner}|CO|${agent}|`, Event_Key__c: key });
  email.Action_Name__c = 'Lead.New_Lead_Alert_to_Agent_V2';
  const sms = { Id: id('a04', 1), Status__c: 'New', Notification_Event__c: EVENT, Notification_Event__r: event,
    Event_Key__c: key, Related_Lead__c: LEAD, Related_Partner__c: agent, Eligible_At__c: OLD_ELIGIBLE,
    From_Phone_Number__c: sender, To_Phone_Number__c: recipient };
  const config = { ...LIVE_CONFIG, sendersByRegion: new Map([['BETH', sender]]) };
  const check = (category) => {
    assert.equal(queueEvidence('email', email, records, config, NOW).category, category, 'Email');
    assert.equal(queueEvidence('sms', sms, records, config, NOW).category, category, 'SMS');
  };
  return { source, event, sms, check };
}

test('Pacific overlap excludes closed time across the spring shift', () => {
  assert.equal(isOpen(Date.parse('2026-03-08T00:59:59Z')), true);
  assert.equal(isOpen(Date.parse('2026-03-08T01:00:00Z')), false);
  assert.equal(isOpen(Date.parse('2026-03-08T16:00:00Z')), true);
  assert.equal(workingMilliseconds(Date.parse(OLD_ELIGIBLE), NOW), 11 * 60_000);
});

test('only freshly qualified unclaimed rows beyond ten working minutes are overdue', () => {
  const { source, event, row, records } = input();
  const check = (at = NOW, config = LIVE_CONFIG) => queueEvidence('email', row, records, config, at);
  assert.equal(check().category, 'awaiting-pickup');
  assert.equal(check().overdue, true);
  assert.equal(check(NOW - 60_000).overdue, false);
  assert.equal(check(Date.parse('2026-03-08T15:30:00Z')).category, 'hours-deferred');
  assert.equal(check(NOW, { ...LIVE_CONFIG, dispatchEnabled: false }).overdue, false);

  row.Next_Eligible_At__c = '2026-03-08T16:05:00Z';
  assert.equal(check().overdue, false, 'A revised eligible timestamp wins over the original due timestamp.');
  row.Next_Eligible_At__c = OLD_ELIGIBLE;
  event.Eligible_At__c = '2026-03-08T16:05:00Z';
  assert.equal(check().overdue, false, 'The logical event eligibility also limits dispatch.');
  event.Eligible_At__c = OLD_ELIGIBLE;

  source.Referral_Held__c = true;
  assert.equal(check().category, 'held');
  source.Referral_Held__c = false;
  source.Status = 'New:_Attempted';
  assert.equal(check().category, 'stale');
  source.Status = event.Expected_Status__c;
  source.Description = '[SPAM-SUSPECTED]';
  assert.equal(check().category, 'stale');
  source.Description = sentinels.note;
  event.Reconciliation_Required__c = true;
  assert.equal(check().category, 'uncertain');
  event.Reconciliation_Required__c = false;
  row.Status__c = 'Canceled';
  assert.equal(check().category, 'terminal');
  row.Status__c = 'Processing';
  assert.equal(check().category, 'processing');
  assert.equal(check().overdue, false);
  assert.doesNotMatch(JSON.stringify(check()), /private source text/);
});

test('SMS eligibility rechecks the current regional sender and partner', () => {
  const { source, event, row, records } = input('New');
  const agent = id('001', 1);
  const sender = '+17195550120';
  const recipient = '+17195550121';
  const key = `${LEAD}:STATUS:2:2026-03-07:${agent}`;
  Object.assign(source, { Agent__c: agent, Agent__r: { Active_on_Website__pc: true, PersonMobilePhone: recipient },
    Destination_State__c: 'Colorado', Routing_Status_Sequence__c: 2 });
  Object.assign(event, { Kind__c: 'STATUS', Recipient_Role__c: 'AGENT', Status_Sequence__c: 2, Event_Key__c: key,
    Partner_Record_Id__c: agent, Delivery_Issue__c: true });
  Object.assign(row, { Event_Key__c: key, Related_Lead__c: LEAD, Related_Partner__c: agent, Expected_Next_Contact__c: 'NONE',
    From_Phone_Number__c: sender, To_Phone_Number__c: recipient, Eligible_At__c: OLD_ELIGIBLE });
  const config = { ...LIVE_CONFIG, sendersByRegion: new Map([['BETH', sender]]) };
  const valid = queueEvidence('sms', row, records, config, NOW);
  assert.equal(valid.overdue, true);
  assert.equal(valid.logicalDeliveryIssue, true, 'A paired channel issue is visible separately from this pending channel.');
  assert.doesNotMatch(JSON.stringify(valid), /71955501/);
  source.Agent__r.PersonMobilePhone = '+17195550122';
  assert.equal(queueEvidence('sms', row, records, config, NOW).category, 'stale');
});

test('initial SMS and email remain eligible when the Lead was originally Attempted', () => {
  assignedInitialInput().check('awaiting-pickup');
  assignedInitialInput('New:_Not_Contacted').check('awaiting-pickup');
  assignedInitialInput('Contacted:_Interviewing').check('awaiting-pickup');
  assignedInitialInput('Prospect').check('stale');
  assignedInitialInput('Closed: Duplicate').check('stale');
  const { source, check } = assignedInitialInput();
  source.WebToLead__c = false;
  check('stale');
});

test('initial delivery becomes stale on changed status, reopened sequence, or reassignment', () => {
  const { source, check } = assignedInitialInput('New:_Not_Contacted');
  source.Status = 'New:_Attempted';
  check('stale');
  source.Status = 'New:_Not_Contacted';
  source.Routing_Status_Sequence__c = 4;
  check('stale');

  const attempted = assignedInitialInput();
  attempted.source.Agent__c = id('001', 2);
  attempted.check('stale');

  const differentOwner = assignedInitialInput();
  differentOwner.source.OwnerId = id('005', 2);
  differentOwner.check('stale');
});

test('initial delivery requires each part of its persisted snapshot', () => {
  for (const field of ['Expected_Status__c', 'Status_Sequence__c', 'Assignment_Version__c', 'Partner_Record_Id__c']) {
    const { event, check } = assignedInitialInput();
    delete event[field];
    check('stale');
  }
});

test('assigned Agent snapshots preserve the trailing empty Lender term', () => {
  const { event, check } = assignedInitialInput();
  const snapshot = event.Assignment_Version__c;
  check('awaiting-pickup');
  for (const invalid of [snapshot.slice(0, -1), `${snapshot}|`, `${snapshot}null`, `${snapshot}${id('001', 2)}`]) {
    event.Assignment_Version__c = invalid;
    check('stale');
  }
});

test('assigned Lender snapshots preserve the interior empty Agent term', () => {
  const { source, event, row, records } = input();
  const owner = id('005', 1);
  const lender = id('001', 2);
  Object.assign(source, { OwnerId: owner, Destination_State__c: 'FL', Agent__c: null, Lender__c: lender,
    Lender__r: { PersonEmail: sentinels.email }, Lender_Email__c: sentinels.email });
  Object.assign(event, { Kind__c: 'INITIAL_LENDER', Recipient_Role__c: 'LENDER', Partner_Record_Id__c: lender,
    Assignment_Version__c: `${owner}|FL||${lender}` });
  row.Action_Name__c = 'Lead.New_Lead_Alert_to_Lender';
  const category = () => queueEvidence('email', row, records, LIVE_CONFIG, NOW).category;
  assert.equal(category(), 'awaiting-pickup');
  event.Assignment_Version__c = `${owner}|FL|null|${lender}`;
  assert.equal(category(), 'stale');
  event.Assignment_Version__c = `${owner}|FL||${lender}`;
  source.Agent__c = id('001', 1);
  assert.equal(category(), 'stale');
});

test('an unset destination uses an empty assignment term', () => {
  const { source, event, row, records } = input();
  const owner = id('005', 1);
  Object.assign(source, { OwnerId: owner, Destination_State__c: null, Agent__c: null, Lender__c: null });
  event.Assignment_Version__c = `${owner}|||`;
  const category = () => queueEvidence('email', row, records, LIVE_CONFIG, NOW).category;
  assert.equal(category(), 'awaiting-pickup');
  event.Assignment_Version__c = `${owner}|null||`;
  assert.equal(category(), 'stale');
  event.Assignment_Version__c = `${owner}|||`;
  source.Destination_State__c = 'CO';
  assert.equal(category(), 'stale');
});

test('Attempted Lead status remains ineligible for an acceptance reminder', () => {
  const { event, sms, source, check } = assignedInitialInput();
  event.Kind__c = 'PORTAL_REMINDER';
  event.Event_Key__c = `${LEAD}:PORTAL_REMINDER:1:${source.Agent__c}`;
  sms.Event_Key__c = event.Event_Key__c;
  source.Referral_Initial_Handoff_At__c = '2026-03-07T23:55:00Z';
  source.Referral_Clock_Due_At__c = OLD_ELIGIBLE;
  check('stale');

  source.Status = 'New:_Not_Contacted';
  event.Expected_Status__c = source.Status;
  check('awaiting-pickup');
});

test('a verified native claim provides pickup evidence apart from attempt and handoff timestamps', () => {
  const { row, records } = input('Accepted');
  row.Claim_Job_Id__c = JOB;
  row.Last_Attempt_At__c = '2026-03-08T16:01:15Z';
  row.Released_At__c = '2026-03-08T16:02:00Z';
  records.jobs.set(JOB, { ApexClass: { Name: 'VpcsNotificationEmail' }, JobType: 'Queueable',
    CreatedDate: '2026-03-08T16:01:00Z', Status: 'Completed' });
  const result = queueEvidence('email', row, records, LIVE_CONFIG, NOW);
  assert.equal(result.category, 'terminal');
  assert.equal(result.claimedAt, '2026-03-08T16:01:00.000Z');
  assert.equal(result.pickupWorkingSeconds, 6 * 60);
  assert.equal(result.lastAttemptAt, '2026-03-08T16:01:15Z');
  assert.equal(result.emailReleasedAt, '2026-03-08T16:02:00Z');
  assert.equal(result.overdue, false);
  records.jobs.get(JOB).ApexClass.Name = 'DifferentWorker';
  assert.equal(queueEvidence('email', row, records, LIVE_CONFIG, NOW).claimedAt, null);
});

test('valid closed Lead administrative notices and stale forms are distinguished', () => {
  const { source, event, row, records } = input();
  const form = id('a03', 1);
  source.Status = 'Closed: Duplicate';
  source.Routing_Status_Sequence__c = 2;
  event.Kind__c = 'FORM_STATUS';
  event.Status_Sequence__c = 2;
  event.Expected_Status__c = source.Status;
  row.Action_Name__c = 'EMAIL_SIMPLE';
  row.Related_Record_Id__c = form;
  records.forms.set(form, { RecordType: { DeveloperName: 'Lead_Update' }, Lead__c: LEAD });
  assert.equal(queueEvidence('email', row, records, LIVE_CONFIG, NOW).overdue, true);
  records.forms.get(form).Lead__c = id('00Q', 2);
  assert.equal(queueEvidence('email', row, records, LIVE_CONFIG, NOW).category, 'stale');
});

test('the persisted reminder deadline can be late before a queue row exists', () => {
  const lead = { Id: LEAD, Referral_Clock_Due_At__c: OLD_ELIGIBLE };
  assert.equal(deadlineEvidence(lead, [], LIVE_CONFIG, NOW).overdue, true);
  assert.equal(deadlineEvidence(lead, [], LIVE_CONFIG, NOW).producerEvidenceVisible, false);
  assert.equal(deadlineEvidence(lead, [{ rowId: EMAIL, category: 'uncertain' }], LIVE_CONFIG, NOW).overdue, false);
  assert.equal(deadlineEvidence({ ...lead, Referral_Clock_Issue__c: sentinels.note }, [], LIVE_CONFIG, NOW).uncertain, true);
  assert.equal(deadlineEvidence(lead, [], { ...LIVE_CONFIG, dispatchEnabled: false }, NOW).overdue, false);
});

test('an Organization mismatch stops before reading any queue data', async () => {
  await assert.rejects(audit({ getOrganization: async () => ({ ...ORG, isSandbox: false }),
    query: async () => assert.fail('Identity check must precede reads') }, ORG, NOW - 3600_000, () => NOW), /identities differ/);
});

test('the audit issues guarded SOQL reads and independently reports observed reminder cadence', async () => {
  const { source, row } = input();
  const seen = [];
  const calendar = { IsDefault: false, IsActive: true, TimeZoneSidKey: 'America/Los_Angeles' };
  for (const weekday of ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']) {
    calendar[`${weekday}StartTime`] = '09:00:00.000Z';
    calendar[`${weekday}EndTime`] = '17:00:00.000Z';
  }
  const jobs = [0, 15, 30, 45].map((minute) => ({ State: 'WAITING', CronExpression: `0 ${minute} * * * ? *`,
    CronJobDetail: { Name: `Speed-to-Lead Reminder ${minute} (AgentPortalReminderScheduler)` } }));
  let identityChecks = 0;
  const cli = {
    getOrganization: async () => { identityChecks++; return ORG; },
    query: async (soql) => {
      seen.push(soql);
      assert.match(soql, /^SELECT /);
      assert.doesNotMatch(soql, /Payload__c|HTMLBody|Message__c/);
      if (soql.includes('FROM BusinessHours')) return [calendar];
      if (soql.includes('FROM Vpcs_Referral_Policy__mdt')) return [{ Enforced__c: true }];
      if (soql.includes('FROM Vpcs_Regional_Admin__mdt')) return ['BETH', 'STEPHANIE'].map((DeveloperName) =>
        ({ DeveloperName, Dispatch_Enabled__c: true }));
      if (soql.includes('FROM CronTrigger')) return jobs;
      if (soql.includes('FROM Lead WHERE RecordType')) return [{ Id: LEAD, Referral_Clock_Due_At__c: OLD_ELIGIBLE }];
      if (soql.includes('FROM Lead WHERE Id')) {
        assert.match(soql, /\bWebToLead__c\b/);
        return [{ ...source, Agent_Email__c: sentinels.email }];
      }
      if (soql.includes('FROM Vpcs_Notification_Email__c')) return [row];
      if (soql.includes('FROM SMS_Message_Queue__c')) return [];
      assert.fail(`Unexpected query shape: ${soql}`);
    },
  };
  const report = await audit(cli, ORG, NOW - 3600_000, () => NOW);
  assert.equal(identityChecks, 2);
  assert.equal(report.overdueTotal, 1);
  assert.equal(report.reminderDeadlineOverdueTotal, 1);
  assert.equal(report.reminderSchedules.observedCadenceMinutes, 15);
  assert.equal(report.reminderDeadlines[0].producerEvidenceVisible, false);
  assert.ok(seen.length >= 8);
  assert.doesNotMatch(JSON.stringify(report), /private source text|internal-evidence@example.test/);
});
