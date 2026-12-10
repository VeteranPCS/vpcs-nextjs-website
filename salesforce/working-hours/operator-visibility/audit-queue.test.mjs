import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { audit, deadlineEvidence, isOpen, queueEvidence, workingMilliseconds, expectedNotices, reconcileExpected, destinationZone, nextOpening, dailyProducerTimes } from './audit-queue.mjs';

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
    Agent__r: { Active_on_Website__pc: true, PersonEmail: sentinels.email, PersonMobilePhone: recipient }, Agent_Email__c: sentinels.email,
    WebToLead__c: true, Status: status, Routing_Status_Sequence__c: 2 });
  Object.assign(event, { Kind__c: 'INITIAL_AGENT', Recipient_Role__c: 'AGENT', Partner_Record_Id__c: agent,
    Expected_Status__c: status, Status_Sequence__c: 2, Assignment_Version__c: `${owner}|CO|${agent}|`, Event_Key__c: key });
  email.Action_Name__c = 'Lead.New_Lead_Alert_to_Agent_V2';
  const sms = { Id: id('a04', 1), Status__c: 'New', Notification_Event__c: EVENT, Notification_Event__r: event,
    Event_Key__c: key, Related_Lead__c: LEAD, Related_Partner__c: agent, Eligible_At__c: OLD_ELIGIBLE,
    From_Phone_Number__c: sender, To_Phone_Number__c: recipient };
  const config = { ...LIVE_CONFIG, sendersByRegion: new Map([['BETH', sender]]) };
  const check = (category, textCategory = category) => {
    assert.equal(queueEvidence('email', email, records, config, NOW).category, category, 'Email');
    assert.equal(queueEvidence('sms', sms, records, config, NOW).category, textCategory, 'SMS');
  };
  return { source, event, sms, check };
}

test('destination-local time excludes closing and preserves working time across DST', () => {
  assert.equal(isOpen(Date.parse('2026-03-08T00:59:59Z'), 'FL'), true);
  assert.equal(isOpen(Date.parse('2026-03-08T01:00:00Z'), 'FL'), false);
  assert.equal(isOpen(Date.parse('2026-03-08T10:00:00Z'), 'FL'), true);
  assert.equal(workingMilliseconds(Date.parse('2026-03-08T00:45:00Z'), Date.parse('2026-03-08T10:45:00Z'), 'FL'), 3_600_000);
  assert.equal(isOpen(Date.parse('2026-03-08T10:00:00Z'), 'CA'), false);
  assert.equal(destinationZone('unknown'), 'America/New_York');
});

test('only freshly qualified unclaimed rows beyond ten working minutes are overdue', () => {
  const { source, event, row, records } = input();
  const check = (at = NOW, config = LIVE_CONFIG) => queueEvidence('email', row, records, config, at);
  assert.equal(check().category, 'awaiting-pickup');
  assert.equal(check().overdue, true);
  assert.equal(check(Date.parse(OLD_ELIGIBLE) + 600_000).overdue, false);
  assert.equal(check(Date.parse('2026-03-08T05:30:00Z')).category, 'awaiting-pickup');
  assert.equal(check(NOW, { ...LIVE_CONFIG, dispatchEnabled: false }).overdue, false);

  row.Next_Eligible_At__c = '2026-03-08T16:05:00Z';
  assert.equal(check().overdue, false, 'A revised eligible timestamp wins over the original due timestamp.');
  row.Next_Eligible_At__c = OLD_ELIGIBLE;
  event.Eligible_At__c = '2026-03-08T16:05:00Z';
  assert.equal(check().overdue, true, 'A legacy shared calendar cannot delay current email.');
  event.Eligible_At__c = OLD_ELIGIBLE;

  source.Referral_Held__c = true;
  assert.equal(check().category, 'awaiting-pickup', 'Administrative notifications remain visible during a hold');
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
  assert.equal(check().category, 'canceled');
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

test('acceptance SMS needs an unanswered offer and staff-assigned Leads are eligible', () => {
  assignedInitialInput().check('awaiting-pickup', 'stale');
  assignedInitialInput('New:_Not_Contacted').check('awaiting-pickup');
  assignedInitialInput('Contacted:_Interviewing').check('awaiting-pickup','stale');
  const manual = assignedInitialInput('New:_Not_Contacted');
  manual.source.WebToLead__c = false;
  manual.check('awaiting-pickup');
  assignedInitialInput('Prospect').check('stale');
  assignedInitialInput('Closed: Duplicate').check('stale');
  const { source, check } = assignedInitialInput();
  source.WebToLead__c = false;
  check('stale');
});

test('SMS readback evidence preserves safe diagnostics independently of its handoff', () => {
  const { row, records } = input('Sent');
  row.Quo_Receipt_Checked_At__c = '2026-03-08T16:00:00Z';
  for (const [stored, expected] of [[null, null], ['delivered', 'delivered'], ['HTTP 429', 'HTTP 429'],
    ['Ambiguous provider ID', 'Ambiguous provider ID'], [sentinels.email, 'Unrecognized result']]) {
    row.Quo_Receipt_Result__c = stored;
    const evidence = queueEvidence('sms', row, records, LIVE_CONFIG, NOW);
    assert.equal(evidence.receiptResult, expected);
    assert.equal(evidence.receiptCheckedAt, '2026-03-08T16:00:00.000Z');
    assert.equal(evidence.status, 'Sent');
    assert.ok(!JSON.stringify(evidence).includes(sentinels.email));
  }
  assert.ok(!('receiptResult' in queueEvidence('sms', row, records, {...LIVE_CONFIG, legacySchema:true}, NOW)));
  assert.ok(!('receiptResult' in queueEvidence('email', row, records, LIVE_CONFIG, NOW)));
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
  const { event, check } = assignedInitialInput('New:_Not_Contacted');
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
  assert.equal(result.pickupWorkingSeconds, (Date.parse(result.claimedAt) - Date.parse(OLD_ELIGIBLE)) / 1000);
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
  assert.equal(deadlineEvidence(lead, [], LIVE_CONFIG, NOW, {observedCadenceMinutes: 15}).overdue, true);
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
      assert.doesNotMatch(soql, /Payload__c|HTMLBody|\bMessage__c\b/);
      if (soql.includes('FROM BusinessHours')) return [calendar];
      if (soql.includes('FROM Vpcs_Referral_Policy__mdt')) return [{ Enforced__c: true }];
      if (soql.includes('FROM Vpcs_Regional_Admin__mdt')) return ['BETH', 'STEPHANIE'].map((DeveloperName) =>
        ({ DeveloperName, Dispatch_Enabled__c: true }));
      if (soql.startsWith('SELECT Id,OwnerId,SystemModstamp,')) {
        const lead = soql.includes(' FROM Lead ');
        const field = lead ? 'Agent_Email__c' : 'Related_Agent_Email__c';
        assert.ok(soql.includes(field));
        return [undefined, sentinels.email, 'mismatch@example.test'].map((address) => ({
          ...source, [field]: address, Agent__r: {PersonEmail: sentinels.email.toUpperCase()},
        }));
      }
      if (soql.startsWith('SELECT Id FROM Opportunity WHERE RecordType')) return [];
      if (soql.startsWith('SELECT Id FROM Lead WHERE RecordType')) return [];
      if (soql.includes('Daily_Opp_Update_Scheduler-')) return ['Daily_Lead_Update_Email_Scheduler_p3yatg-17','Daily_Opp_Update_Scheduler-8']
        .map((Name) => ({CronJobDetail:{Name,JobType:'6'},PreviousFireTime:'2026-03-08T15:00:02Z',
          NextFireTime:'2026-03-09T15:00:00Z',TimeZoneSidKey:'America/Denver'}));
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
  assert.deepEqual(report.assignmentAdoption.map((entry) => entry.nativeAlertRecipient),
    Array(2).fill(['stored-email-missing','matches','stored-email-different']).flat());
  assert.ok(seen.length >= 8);
  assert.doesNotMatch(JSON.stringify(report), /private source text|internal-evidence@example.test/);
  source.Agent__c = id('001', 42);
  for (const legacySchema of [true, false]) {
    seen.length = 0;
    await audit(cli, ORG, NOW - 3600_000, () => NOW, { legacySchema });
    const smsReads = seen.filter(query => query.includes(' FROM SMS_Message_Queue__c '));
    assert.ok(smsReads.some(query => query.includes(' WHERE Event_Key__c IN (')), 'exact receipt lookup');
    assert.ok(smsReads.some(query => !query.includes(' WHERE Event_Key__c IN (')), 'queue census');
    for (const query of smsReads) {
      assert.equal(query.includes('Quo_Receipt_Checked_At__c'), !legacySchema);
      assert.equal(query.includes('Quo_Receipt_Result__c'), !legacySchema);
    }
  }

});

test('CRM assignments expose both missing channels with an empty queue and distinguish an earlier assignment', () => {
  const {source} = assignedInitialInput('New:_Not_Contacted');
  source.Referral_Assignment_Sequence__c = 3;
  source.WebToLead__c = false;
  source.Next_Contact_Date__c = '2026-03-09';
  const expected = expectedNotices(source, '2026-03-08', NOW);
  assert.equal(expected.length, 1);
  assert.match(expected[0].key, /:INITIAL_AGENT:A3:/);
  const {sms} = assignedInitialInput('New:_Not_Contacted');
  const stale = reconcileExpected(expected, [['sms',[sms]], ['email',[]]], NOW, NOW);
  assert.deepEqual(stale.map((item) => item.outcome), ['missing','missing']);
  source.Referral_Held__c = true;
  assert.deepEqual(reconcileExpected(expectedNotices(source, '2026-03-08', NOW), [], NOW, NOW)
    .map((item) => item.outcome), ['manual-hold','manual-hold']);
});

test('deactivated but assigned partner retains due daily status and reminder expectations', () => {
  const {source} = assignedInitialInput('New:_Not_Contacted');
  source.Agent__r.Active_on_Website__pc = false;
  source.Referral_Validated_Agent_Id__c = source.Agent__c;
  source.Next_Contact_Date__c = '2026-03-08';
  source.Referral_Clock_Due_At__c = OLD_ELIGIBLE;
  source.Referral_Initial_Handoff_At__c = OLD_ELIGIBLE;
  const expected = expectedNotices(source,'2026-03-08',NOW);
  assert.deepEqual(expected.map((e) => e.purpose), ['INITIAL_AGENT','PORTAL_REMINDER:1','STATUS:2:2026-03-08']);
  source.Referral_Offer_Response__c = 'Accepted';
  assert.deepEqual(expectedNotices(source,'2026-03-08',NOW).map((e) => e.purpose), ['STATUS:2:2026-03-08']);
});

test('every configured Salesforce state maps to the same named zone in the local audit', async () => {
  const apex = await readFile(new URL('../metadata/classes/VpcsReferralHours.cls', import.meta.url), 'utf8');
  const matches = [...apex.matchAll(/'([^']+)' => '([A-Z ]+)'/g)];
  const states = new Set();
  for (const [, zone, codes] of matches) {
    for (const code of codes.split(' ')) {
      assert.equal(destinationZone(code), zone, code);
      assert.ok(!states.has(code));
      states.add(code);
    }
  }
  assert.equal(states.size, 52);
  assert.equal(nextOpening(Date.parse('2026-03-08T01:00:00Z'), 'FL'), Date.parse('2026-03-08T10:00:00Z'));
  assert.equal(nextOpening(Date.parse('2026-11-01T00:00:00Z'), 'FL'), Date.parse('2026-11-01T11:00:00Z'));
});

test('pre-cutover report computes the candidate eligibility alongside the older stored calendar', () => {
  const {row, records} = input();
  const result = queueEvidence('email', row, records, {...LIVE_CONFIG, legacySchema:true}, NOW);
  assert.equal(result.candidateEligibleAt, new Date(row.Original_Due_At__c).toISOString());
  assert.equal(result.storedEligibleAt, new Date(row.Next_Eligible_At__c).toISOString());
  assert.equal(result.eligibleAt, result.candidateEligibleAt);
});

test('daily Flow cycle follows both verified Denver CronTriggers across UTC midnight', () => {
  const previous = '2026-12-09T16:00:03Z', next = '2026-12-10T16:00:00Z';
  const jobs = ['Daily_Lead_Update_Email_Scheduler_p3yatg-17','Daily_Opp_Update_Scheduler-8'].map((Name) => ({
    CronJobDetail:{Name,JobType:'6'},TimeZoneSidKey:'America/Denver',PreviousFireTime:previous,NextFireTime:next,
  }));
  const result = dailyProducerTimes(jobs,Date.parse('2026-12-10T04:50:00Z'));
  assert.equal(result.cycle, '2026-12-09');
  assert.equal(result.fireAt.Lead, Date.parse(previous));
  assert.equal(result.fireAt.Opportunity, Date.parse(previous));
  assert.throws(() => dailyProducerTimes([...jobs,jobs[0]], NOW), /Cannot verify/);
});

test('historic inactive assignments require owner review and an unassigned lender at intake has no missing intro', () => {
  const {source} = assignedInitialInput('New:_Not_Contacted');
  source.Agent__r.Active_on_Website__pc = false;
  source.Next_Contact_Date__c = '2026-03-08';
  source.Lender__c = id('001',7);
  source.Lender__r = source.Agent__r;
  source.LeadSource = 'Contact Lender';
  source.WebFormURL__c = 'https://example.test/contact-lender';
  source.unassignedLenderAtIntake = true;
  const expected = expectedNotices(source,'2026-03-08',NOW);
  const rows = reconcileExpected(expected,[],NOW,NOW);
  assert.ok(rows.filter((item) => item.key.includes('INITIAL_LENDER')).every((item) => item.outcome === 'unassigned-at-intake'));
  assert.ok(rows.filter((item) => !item.key.includes('INITIAL_LENDER')).every((item) => item.outcome === 'assignment-review'));
});
