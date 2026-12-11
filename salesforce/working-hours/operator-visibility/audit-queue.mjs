#!/usr/bin/env node
import { readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { assertSameOrganization, createSalesforceCli, salesforceId, sameSalesforceId }
  from '../../routing-migration/salesforce-cli-adapter.mjs';
import { resolveDestination } from '../../routing-migration/customer-routing.mjs';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const policy = JSON.parse(await readFile(new URL('../../../config/routing/customer-admins.json', import.meta.url), 'utf8'));
const openLead = new Set(policy.openLeadStatuses);
const terminalOpportunity = new Set(policy.terminalOpportunityStages);
const dailyLead = new Set(['New:_Not_Contacted', 'New:_Attempted', 'Contacted:_Interviewing', 'Contacted:_Future Lead']);
const dailyOpportunity = new Set(['Tracking 6+', 'Tracking 3-6', 'Tracking 1-2', 'Tracking <1', 'Under Contract']);
const closingFormTypes = new Map([
  ['Form__c.New_Closing_Info_Form_Created_Alert', 'Closing_Info'],
  ['Form__c.New_Closing_Disclosure_Form_Created_Alert', 'Closing_Disclosure'],
]);
const statesByZone = {
  'America/New_York': 'CT DC DE FL GA IN KY MA MD ME MI NC NH NJ NY OH PA RI SC VA VT WV',
  'America/Chicago': 'AL AR IA IL KS LA MN MO MS ND NE OK SD TN TX WI',
  'America/Denver': 'CO ID MT NM UT WY',
  'America/Phoenix': 'AZ',
  'America/Los_Angeles': 'CA NV OR WA',
  'America/Anchorage': 'AK',
  'Pacific/Honolulu': 'HI',
  'America/Puerto_Rico': 'PR',
};
const zones = new Map(Object.entries(statesByZone).flatMap(([zone, states]) =>
  states.split(' ').map((state) => [state, zone])));
const formatters = new Map();
export function destinationZone(state) {
  return zones.get(resolveDestination(state).state) ?? 'America/New_York';
}
const hour = 3_600_000;
const day = 24 * hour;
const limit = 2000;
const formatMs = (ms) => Number.isFinite(ms) ? new Date(ms).toISOString() : null;
const time = (s) => typeof s === 'string' ? Date.parse(s) : NaN;
const soqlTime = (ms) => formatMs(ms).replace(/\.\d{3}Z$/, 'Z');
const terminalStatuses = {
  sms: new Set(['Sent', 'Captured', 'Canceled', 'Failed']),
  email: new Set(['Accepted', 'Captured', 'Canceled', 'Failed']),
};
const eventFields = ['Id', 'Event_Key__c', 'Source_Record_Id__c', 'Partner_Record_Id__c', 'Kind__c', 'Recipient_Role__c',
  'Expected_Status__c', 'Expected_Next_Contact__c', 'Status_Sequence__c', 'Assignment_Version__c', 'Eligible_At__c',
  'First_Released_At__c', 'First_Captured_At__c', 'Reconciliation_Required__c', 'Delivery_Issue__c'];
const common = ['Id', 'Status__c', 'CreatedDate', 'Original_Due_At__c', 'Last_Attempt_At__c', 'Claim_Job_Id__c',
  'Notification_Event__c', ...eventFields.map((field) => `Notification_Event__r.${field}`)];
const channels = {
  sms: {
    object: 'SMS_Message_Queue__c', statuses: "'New','Retry','Processing','Held'", queued: 'New',
    fields: [...common, 'Eligible_At__c', 'Sent_At__c', 'Event_Key__c', 'Related_Lead__c', 'Related_Opportunity__c',
      'Related_Partner__c', 'Provider_Status__c', 'Message_Id__c', 'Error_Message__c', 'Expected_Next_Contact__c', 'From_Phone_Number__c', 'To_Phone_Number__c'],
    worker: 'VpcsRegionalSmsWorker', eligibleField: 'Eligible_At__c',
  },
  email: {
    object: 'Vpcs_Notification_Email__c', statuses: "'Pending','Processing','Held'", queued: 'Pending',
    fields: [...common, 'Next_Eligible_At__c', 'Released_At__c', 'Captured_At__c', 'Action_Name__c',
      'Action_Record_Id__c', 'Related_Record_Id__c', 'Result_Reason__c', 'Summary_Group__c'],
    worker: 'VpcsNotificationEmail', eligibleField: 'Next_Eligible_At__c',
  },
};
const receiptFields = ['Quo_Receipt_Checked_At__c', 'Quo_Receipt_Result__c'];
const receiptOutcomes = new Set(['delivered', 'failed', 'undelivered', 'Invalid response',
  'Awaiting final receipt', 'Readback unavailable', 'Invalid provider ID', 'Ambiguous provider ID']);

function queueFields(channel, legacySchema) {
  const fields = channels[channel].fields;
  return channel === 'sms' && !legacySchema ? [...fields, ...receiptFields] : fields;
}

function receiptResult(value) {
  if (value == null) return null;
  return receiptOutcomes.has(value) || /^HTTP [1-5][0-9]{2}$/.test(value) ? value : 'Unrecognized result';
}

const sourceFields = ['Id', 'RecordType.DeveloperName', 'OwnerId', 'Destination_State__c', 'Agent__c', 'Lender__c',
  'Agent__r.Active_on_Website__pc', 'Routing_Status_Sequence__c', 'Next_Contact_Date__c',
  ...['Agent', 'Lender'].flatMap((role) => [`${role}__r.PersonEmail`, `${role}__r.PersonMobilePhone`, `${role}__r.Phone`])];
const week = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const hoursFields = week.flatMap((name) => [`${name}StartTime`, `${name}EndTime`]);

function localParts(ms, state) {
  const zone = destinationZone(state);
  if (!formatters.has(zone)) formatters.set(zone, new Intl.DateTimeFormat('en-US', {
    timeZone: zone, year: 'numeric', month: 'numeric', day: 'numeric', hourCycle: 'h23',
    hour: 'numeric', minute: 'numeric', second: 'numeric', fractionalSecondDigits: 3,
  }));
  return Object.fromEntries(formatters.get(zone).formatToParts(ms).filter(({ type }) => type !== 'literal')
    .map(({ type, value }) => [type, Number(value)]));
}

export function isOpen(ms, state) {
  const { hour: localHour } = localParts(ms, state);
  return localHour >= 6 && localHour < 20;
}

export function workingMilliseconds(start, end, state) {
  const metric = (ms) => {
    const parts = localParts(ms, state);
    const wall = parts.hour * hour + parts.minute * 60_000 + parts.second * 1000 + parts.fractionalSecond;
    const dayNumber = Date.UTC(parts.year, parts.month - 1, parts.day) / day;
    return dayNumber * 14 * hour + Math.max(0, Math.min(14 * hour, wall - 6 * hour));
  };
  return Math.max(0, metric(end) - metric(start));
}

export function nextOpening(ms, state) {
  if (!Number.isFinite(ms) || isOpen(ms, state)) return ms;
  const parts = localParts(ms, state);
  const localDay = Date.UTC(parts.year, parts.month - 1, parts.day + (parts.hour >= 20 ? 1 : 0));
  const sample = localDay + 18 * hour;
  const noon = localParts(sample, state);
  const offset = Date.UTC(noon.year, noon.month - 1, noon.day, noon.hour, noon.minute) - sample;
  return localDay + 6 * hour - offset;
}

function rowsById(rows) {
  return new Map(rows.filter((row) => salesforceId(row.Id)).map((row) => [row.Id.slice(0, 15), row]));
}

function find(map, id) {
  return salesforceId(id) ? map.get(id.slice(0, 15)) : undefined;
}

async function getExactRecords(cli, object, fields, ids) {
  const unique = [...new Set(ids.filter(salesforceId).map((id) => id.slice(0, 15)))];
  const rows = [];
  for (let offset = 0; offset < unique.length; offset += 100) {
    const quoted = unique.slice(offset, offset + 100).map((id) => `'${id}'`).join(',');
    rows.push(...await cli.query(`SELECT ${fields.join(',')} FROM ${object} WHERE Id IN (${quoted})`, object));
  }
  return rowsById(rows);
}

async function configStatus(cli, organization) {
  const [calendars, flags, bindings] = await Promise.all([
    cli.query(`SELECT Id, IsActive, IsDefault, TimeZoneSidKey, ${hoursFields.join(',')} FROM BusinessHours ` +
      "WHERE Name = 'VeteranPCS Referral Hours' LIMIT 2", 'referral Business Hours'),
    cli.query("SELECT Enforced__c FROM Vpcs_Referral_Policy__mdt WHERE DeveloperName = 'Default' LIMIT 2", 'policy'),
    cli.query('SELECT DeveloperName, Dispatch_Enabled__c, Sender__c FROM Vpcs_Regional_Admin__mdt ' +
      `WHERE Org_Id__c = '${organization.id.slice(0, 15)}'`, 'regional dispatch flags'),
  ]);
  const calendar = calendars[0];
  const exactCalendar = calendars.length === 1 && calendar?.IsActive === true && calendar?.IsDefault === false &&
    calendar.TimeZoneSidKey === 'America/Los_Angeles' && week.every((name) =>
      /^09:00:00(?:\.0+)?Z?$/.test(calendar[`${name}StartTime`]) && /^17:00:00(?:\.0+)?Z?$/.test(calendar[`${name}EndTime`]));
  const byRegion = new Map(bindings.map((row) => [row.DeveloperName, row]));
  return {
    exactCalendar, enabled: flags.length === 1 && flags[0].Enforced__c === true,
    dispatchEnabled: ['BETH', 'STEPHANIE'].every((region) => byRegion.get(region)?.Dispatch_Enabled__c === true),
    sendersByRegion: new Map(bindings.map((row) => [row.DeveloperName, row.Sender__c])),
  };
}

function sourceSnapshotMatches(event, source) {
  const assignment = event.Assignment_Version__c?.split('|');
  const assignmentFields = [source.OwnerId, source.Destination_State__c, source.Agent__c, source.Lender__c];
  return (event.Expected_Status__c == null || event.Expected_Status__c === (source.Status ?? source.StageName)) &&
    (event.Status_Sequence__c == null || event.Status_Sequence__c === (source.Routing_Status_Sequence__c ?? 0)) &&
    (event.Expected_Next_Contact__c == null || event.Expected_Next_Contact__c === (source.Next_Contact_Date__c ?? 'NONE')) &&
    (!assignment || (assignment.length === 4 && assignment.every((value, index) => {
      const current = assignmentFields[index];
      if (current == null) return value === ''; // Apex joins null assignment fields as empty terms.
      return index === 1 ? value === current : sameSalesforceId(value, current);
    })));
}

function sameTime(first, second) {
  return Number.isFinite(time(first)) && time(first) === time(second);
}

function reminderFreshness(event, source, now) {
  const parts = event.Event_Key__c?.split(':') ?? [];
  const attempt = (parts.length === 4 || parts.length === 5) && /^[1-4]$/.test(parts[2]) ? Number(parts[2]) : NaN;
  if (source.Referral_Offer_Response__c || event.Event_Key__c !== eventKey(source, 'PORTAL_REMINDER:' + attempt)) return 'stale';
  const count = source.Speed_To_Lead_Reminder_Count__c ?? 0;
  const observed = [event.First_Released_At__c, event.First_Captured_At__c].filter(Boolean).sort((a, b) => time(a) - time(b))[0];
  const paired = attempt === count && sameTime(observed, source.Last_Speed_To_Lead_Reminder__c);
  if (source.Status !== 'New:_Not_Contacted' && !(source.Status === 'Urgent' && attempt === 4 && paired)) return 'stale';
  if (paired) return null;
  if (attempt !== count + 1) return 'stale';
  return time(source.Referral_Clock_Due_At__c) <= now &&
    (source.Referral_Initial_Handoff_At__c || source.Referral_Clock_Adopted_At__c) ? null : 'clock-deferred';
}

function normalizedPhone(value) {
  if (typeof value !== 'string' || !/^[+0-9(). -]+$/.test(value.trim())) return null;
  const digits = value.replace(/\D/g, '');
  return /^1?[2-9]\d{2}[2-9]\d{6}$/.test(digits) ? `+1${digits.slice(-10)}` : null;
}

function partnerFreshness(channel, row, event, source, config) {
  const lender = event.Recipient_Role__c === 'LENDER';
  const role = lender ? 'Lender' : 'Agent';
  const partner = source[`${role}__r`];
  if (!sameSalesforceId(event.Partner_Record_Id__c, source[`${role}__c`])) return 'stale';
  if (!partner) return 'unverified';
  if (channel === 'sms') {
    const { state, admin } = resolveDestination(source.Destination_State__c);
    const sender = state ? config.sendersByRegion?.get(admin) : null;
    if (!sender) return 'unverified';
    const phone = normalizedPhone(partner.PersonMobilePhone) ?? normalizedPhone(partner.Phone);
    return phone && phone === row.To_Phone_Number__c && phone !== sender && sender === row.From_Phone_Number__c ? null : 'stale';
  }
  const email = partner.PersonEmail?.trim().toLowerCase();
  const effectiveAddress = row.Action_Name__c === 'DAILY_STATUS' || row.Action_Name__c === 'EMAIL_SIMPLE' ? email :
    source[`${source.attributes.type === 'Lead' ? '' : 'Related_'}${role}_Email__c`]?.trim().toLowerCase();
  return email && email === effectiveAddress ? null : 'stale';
}

function relatedFreshness(row, event, source, records) {
  const purpose = event.Kind__c;
  if (purpose === 'CLOSED_ADMIN') return 'unverified'; // Attachment context is private to the dispatcher.
  if (purpose === 'ROUTING_EXCEPTION') {
    const task = find(records.tasks, row.Related_Record_Id__c);
    if (!task) return 'unverified';
    if (task.IsClosed || !sameSalesforceId(task.OwnerId, source.OwnerId) || (source.attributes.type === 'Lead'
      ? !sameSalesforceId(task.WhoId, source.Id) || task.WhatId != null : !sameSalesforceId(task.WhatId, source.Id))) return 'stale';
  } else if (['FORM_STATUS', 'FORM_ACCEPTED'].includes(purpose) || closingFormTypes.has(row.Action_Name__c)) {
    const form = find(records.forms, row.Related_Record_Id__c);
    if (!form) return 'unverified';
    const isLead = source.attributes.type === 'Lead';
    const expectedType = closingFormTypes.get(row.Action_Name__c) ?? (isLead ? 'Lead_Update' : 'Opp_Update');
    if (!sameSalesforceId(isLead ? form.Lead__c : form.Opportunity__c, source.Id) ||
      form.RecordType?.DeveloperName !== expectedType || (purpose === 'FORM_ACCEPTED' && form.Lead_Status__c !== 'AcceptLead')) return 'stale';
  } else if (row.Related_Record_Id__c && !sameSalesforceId(row.Related_Record_Id__c, source.Id)) {
    return 'unverified';
  }
  return null;
}

export function queueEvidence(channel, row, records, config, now) {
  const scope = channels[channel];
  const event = row.Notification_Event__r;
  const state = find(records.sources, event?.Source_Record_Id__c)?.Destination_State__c;
  const elapsed = (start, end) => channel === 'email' ? Math.max(0, end - start) : workingMilliseconds(start, end, state);
  const original = time(row.Original_Due_At__c);
  const stored = time(row[scope.eligibleField]);
  const proposed = channel === 'email' ? original : nextOpening(original, state);
  const eligible = config.legacySchema && Number.isFinite(proposed) ? proposed :
    Number.isFinite(stored) ? stored : proposed;
  const job = find(records.jobs, row.Claim_Job_Id__c);
  const claimedAt = job?.ApexClass?.Name === scope.worker && job?.JobType === 'Queueable' ? time(job.CreatedDate) : NaN;
  const reporting = {
    channel, rowId: row.Id, eventId: row.Notification_Event__c ?? null, kind: event?.Kind__c ?? null,
    status: row.Status__c, queuedAt: row.CreatedDate ?? null, originalDueAt: row.Original_Due_At__c ?? null,
    eligibleAt: formatMs(eligible), storedEligibleAt: formatMs(stored), candidateEligibleAt: formatMs(proposed), claimedAt: formatMs(claimedAt), lastAttemptAt: row.Last_Attempt_At__c ?? null,
    claimJobId: row.Claim_Job_Id__c ?? null, claimJobStatus: Number.isFinite(claimedAt) ? job.Status : null,
    pickupWorkingSeconds: Number.isFinite(eligible) && Number.isFinite(claimedAt) && claimedAt >= eligible
      ? Math.floor(elapsed(eligible, claimedAt) / 1000) : null,
    emailReleasedAt: row.Released_At__c ?? null, emailCapturedAt: row.Captured_At__c ?? null,
    smsProviderTimestamp: row.Sent_At__c ?? null, providerReceiptId: row.Message_Id__c ?? null,
    providerStatus: row.Provider_Status__c ?? null, zone: channel === 'sms' ? destinationZone(state) : null,
    ...(channel === 'sms' && !config.legacySchema ? {
      receiptCheckedAt: formatMs(time(row.Quo_Receipt_Checked_At__c)),
      receiptResult: receiptResult(row.Quo_Receipt_Result__c),
    } : {}),
    regionalOwner: resolveDestination(state).admin,
    logicalFirstReleasedAt: event?.First_Released_At__c ?? null, logicalFirstCapturedAt: event?.First_Captured_At__c ?? null,
    logicalDeliveryIssue: event?.Delivery_Issue__c === true,
  };
  const category = classify(channel, row, records, config, now, eligible);
  return { ...reporting, category, overdue: category === 'awaiting-pickup' && elapsed(eligible, now) > 600_000 };
}

function classify(channel, row, records, config, now, eligible) {
  const scope = channels[channel];
  const event = row.Notification_Event__r;
  if (row.Status__c === 'Error' || row.Status__c === 'Failed' || ['failed','undelivered'].includes(row.Provider_Status__c)) return 'confirmed-failure';
  if (row.Status__c === 'Canceled') return 'canceled';
  if (row.Status__c === 'Held') {
    if (/uncertain|outcome|reconcil|expired|did not settle/i.test(row.Error_Message__c ?? row.Result_Reason__c ?? '')) return 'uncertain';
    return 'held-for-review';
  }
  if (terminalStatuses[channel].has(row.Status__c)) return 'terminal';
  if (row.Status__c === 'Retry' || event?.Reconciliation_Required__c) return 'uncertain';
  if (row.Status__c === 'Processing') return 'processing';
  if (row.Status__c !== scope.queued || row.Claim_Job_Id__c) return 'unverified';
  const source = find(records.sources, event?.Source_Record_Id__c);
  if (!source || !event?.Id || !Number.isFinite(eligible)) return 'unverified';
  const lead = source.attributes.type === 'Lead';
  if (source.Referral_Held__c === true && event.Recipient_Role__c !== 'ADMIN') return 'manual-hold';
  if (source.RecordType?.DeveloperName !== 'Customer' || (lead && (source.IsConverted || currentSpam(source)))) return 'stale';
  if (lead && !openLead.has(source.Status) && !(event.Kind__c === 'FORM_STATUS' &&
    event.Recipient_Role__c === 'ADMIN' && event.Expected_Status__c != null && event.Status_Sequence__c != null)) return 'stale';
  const isDaily = event.Kind__c === 'STATUS' || row.Action_Name__c === 'DAILY_STATUS';
  if ((isDaily || ['INITIAL_AGENT','PORTAL_REMINDER'].includes(event.Kind__c)) && source.Agent__r?.Active_on_Website__pc !== true &&
      !sameSalesforceId(source.Agent__c, source.Referral_Validated_Agent_Id__c)) return 'assignment-review';
  if (isDaily && (!(lead ? dailyLead.has(source.Status) :
    !source.IsClosed && !terminalOpportunity.has(source.StageName) && dailyOpportunity.has(source.StageName)))) return 'stale';
  const finalPair = event.Kind__c === 'PORTAL_REMINDER' && source.Status === 'Urgent' &&
    event.Status_Sequence__c + 1 === source.Routing_Status_Sequence__c;
  const comparison = finalPair ? { ...source, Status: event.Expected_Status__c,
    Routing_Status_Sequence__c: event.Status_Sequence__c } : source;
  if (!sourceSnapshotMatches(event, comparison)) return 'stale';
  if (event.Kind__c === 'INITIAL_AGENT' && (!lead || source.Referral_Offer_Response__c || (channel === 'sms' && source.Status !== 'New:_Not_Contacted') ||
    (source.Status !== 'New:_Not_Contacted' && (!source.WebToLead__c || source.Status === 'Prospect')) ||
    event.Event_Key__c !== eventKey(source, 'INITIAL_AGENT') ||
    event.Expected_Status__c == null || event.Status_Sequence__c == null || event.Assignment_Version__c == null ||
    !sameSalesforceId(event.Partner_Record_Id__c, source.Agent__c))) return 'stale';
  if (channel === 'sms' && (!sameSalesforceId(row.Related_Lead__c ?? row.Related_Opportunity__c, source.Id) ||
    !sameSalesforceId(row.Related_Partner__c, event.Partner_Record_Id__c) || row.Event_Key__c !== event.Event_Key__c ||
    (isDaily && row.Expected_Next_Contact__c !== (source.Next_Contact_Date__c ?? 'NONE')))) return 'stale';
  if (channel === 'email' && !sameSalesforceId(row.Action_Record_Id__c, source.Id)) return 'stale';
  if (event.Kind__c === 'PORTAL_REMINDER') {
    const disposition = reminderFreshness(event, source, now);
    if (disposition) return disposition;
  }
  if (['AGENT', 'LENDER'].includes(event.Recipient_Role__c)) {
    const disposition = partnerFreshness(channel, row, event, source, config);
    if (disposition) return disposition;
  }
  if (channel === 'sms' && event.Kind__c === 'INITIAL_LENDER' && (source.WebToLead__c !== true ||
    source.LeadSource !== 'Contact Lender' || !/^https?:\/\/[^/?#]+\/contact-lender\/?(?:[?#].*)?$/i.test(source.WebFormURL__c))) return 'stale';
  if (channel === 'email') {
    const disposition = relatedFreshness(row, event, source, records);
    if (disposition) return disposition;
    if (row.Action_Name__c === 'Opportunity.Customer_Opp_TXN_Closed_Alert_to_Agent_REMINDER' &&
      (source.IsClosed || !source.Closing_Disclosure_Sent_At__c || source.Closing_Disclosure_Received_At__c)) return 'stale';
    if (row.Action_Name__c === 'Opportunity.Customer_Opp_Under_Contract_Alert_to_Agent_REMINDER' &&
      (source.IsClosed || !source.Closing_Info_Request_Sent_Timestamp__c || source.Closing_Info_Request_Received_Timestamp__c)) return 'stale';
  }
  if (!config.enabled || !config.dispatchEnabled) return 'dispatch-unavailable';
  if (eligible > now) return 'due-in-future';
  if (channel === 'sms' && !isOpen(now, source.Destination_State__c)) return 'hours-deferred';
  return 'awaiting-pickup';
}

function currentSpam(source) {
  return [source.Description, source.Additional_Comments__c].some((value) => value?.includes('[SPAM-SUSPECTED]'));
}

async function reminderDeadlines(cli, observed) {
  const fields = ['Id', 'Destination_State__c', 'Agent__c', 'Referral_Clock_Due_At__c', 'Referral_Clock_Issue__c', 'Speed_To_Lead_Reminder_Count__c',
    'Description', 'Additional_Comments__c'];
  const leads = await cli.query(`SELECT ${fields.join(',')} FROM Lead WHERE RecordType.DeveloperName = 'Customer' ` +
    "AND Status = 'New:_Not_Contacted' AND IsConverted = false AND Agent__c != null AND Referral_Held__c = false " +
    'AND (Referral_Initial_Handoff_At__c != null OR Referral_Clock_Adopted_At__c != null) ' +
    'AND (Speed_To_Lead_Reminder_Count__c = null OR Speed_To_Lead_Reminder_Count__c < 4) ' +
    `AND Referral_Clock_Due_At__c <= ${soqlTime(observed)} ORDER BY Referral_Clock_Due_At__c LIMIT ${limit + 1}`,
  'due reminder clocks');
  if (leads.length > limit) throw new Error('The visible reminder due list exceeds the bounded audit size.');
  return leads.filter((lead) => !currentSpam(lead));
}

async function reminderSchedules(cli) {
  const rows = await cli.query('SELECT CronJobDetail.Name, CronExpression, State, PreviousFireTime, NextFireTime ' +
    "FROM CronTrigger WHERE CronJobDetail.Name LIKE 'Speed-to-Lead Reminder % (AgentPortalReminderScheduler)' LIMIT 10",
  'existing reminder scheduler');
  const jobs = rows.map((row) => ({ name: row.CronJobDetail?.Name, expression: row.CronExpression,
    state: row.State, previousFireAt: row.PreviousFireTime, nextFireAt: row.NextFireTime }));
  const minutes = jobs.filter((job) => ['WAITING', 'ACQUIRED', 'EXECUTING'].includes(job.state)).map((job) => {
    return Number(/^0 (0|15|30|45) \* \* \* \?(?: \*)?$/.exec(job.expression)?.[1]);
  });
  const matches = jobs.length === 4 && new Set(minutes).size === 4 && minutes.every(Number.isFinite);
  return { observedCadenceMinutes: matches ? 15 : null, jobs };
}

export function deadlineEvidence(lead, matching, config, observed, schedules = null) {
  const due = time(lead.Referral_Clock_Due_At__c);
  const workingSecondsDue = Number.isFinite(due) ? Math.floor(workingMilliseconds(due, observed, lead.Destination_State__c) / 1000) : null;
  const unverified = lead.Referral_Clock_Issue__c && !/^(Historical delivery unverified|Initial SMS rejected)/.test(lead.Referral_Clock_Issue__c);
  const uncertain = Boolean(unverified || (matching.length && matching.every((row) =>
    ['uncertain', 'manual-hold', 'held-for-review', 'unverified', 'stale'].includes(row.category))));
  const nextProducerAt = Math.ceil(due / 900_000) * 900_000;
  const verified = schedules?.observedCadenceMinutes === 15;
  return { leadId: lead.Id, dueAt: formatMs(due), scheduledProducerAt: verified ? formatMs(nextProducerAt) : null, workingSecondsDue, queueRows: matching.map((row) => row.rowId),
    producerEvidenceVisible: matching.length > 0, uncertain,
    overdue: verified && config.enabled && config.dispatchEnabled && !uncertain && matching.length === 0 &&
      Number.isFinite(due) && observed > nextProducerAt };
}

function eventKey(source, purpose) {
  const revised = /^(INITIAL_AGENT|PORTAL_REMINDER)/.test(purpose) && source.Referral_Assignment_Sequence__c > 1;
  return [source.Id, purpose, ...(revised ? ['A' + source.Referral_Assignment_Sequence__c] : []),
    purpose === 'INITIAL_LENDER' ? source.Lender__c : source.Agent__c].join(':');
}

function bound(rows, label) {
  if (rows.length > limit) throw new Error('The ' + label + ' cohort exceeds the bounded audit size.');
  return rows;
}

function nativeAgentRecipient(row, storedField) {
  const current = row.Agent__r?.PersonEmail?.trim().toLowerCase();
  const stored = row[storedField]?.trim().toLowerCase();
  if (!current) return 'account-email-missing';
  if (!stored) return 'stored-email-missing';
  return current === stored ? 'matches' : 'stored-email-different';
}

async function assignmentInventory(cli, legacySchema) {
  const filters = {
    Lead: "IsConverted = false AND Status IN (" + [...openLead].map((s) => "'" + s + "'").join(',') + ')',
    Opportunity: "IsClosed = false AND StageName NOT IN (" + [...terminalOpportunity].map((s) => "'" + s + "'").join(',') + ')',
  };
  const groups = await Promise.all(Object.entries(filters).map(async ([type, filter]) => {
    const storedField = type === 'Lead' ? 'Agent_Email__c' : 'Related_Agent_Email__c';
    const fields = ['Id','OwnerId','SystemModstamp','Agent__c','Agent__r.Active_on_Website__pc','Destination_State__c',
      'Agent__r.PersonEmail', storedField,
      ...(type === 'Lead' ? ['Status','Description','Additional_Comments__c'] : ['StageName']),
      ...(legacySchema ? [] : ['Referral_Validated_Agent_Id__c'])];
    const rows = bound(await cli.query('SELECT ' + fields.join(',') + ' FROM ' + type +
      " WHERE RecordType.DeveloperName = 'Customer' AND Agent__c != null AND " + filter +
      ' LIMIT ' + (limit + 1), 'open assigned ' + type + ' inventory'), type + ' assignments');
    return rows.filter((row) => !currentSpam(row)).map((row) => ({
      recordId: row.Id, expectedVersion: row.SystemModstamp, expectedAgent: row.Agent__c, expectedOwner: row.OwnerId,
      expectedDestination: row.Destination_State__c, expectedStatus: row.Status ?? row.StageName,
      nativeAlertRecipient: nativeAgentRecipient(row, storedField),
      regionalOwner: resolveDestination(row.Destination_State__c).admin,
      disposition: sameSalesforceId(row.Agent__c, row.Referral_Validated_Agent_Id__c) ? 'already-verified' :
        row.Agent__r?.Active_on_Website__pc === true ? 'currently-active' : 'owner-review',
    }));
  }));
  return groups.flat();
}

async function missingAtIntake(cli, sources) {
  const leads = [...sources.values()].filter((source) => source.LeadSource === 'Contact Lender' && source.WebToLead__c);
  const missing = new Set();
  const map = rowsById(leads);
  for (let i = 0; i < leads.length; i += 100) {
    const ids = leads.slice(i, i + 100).map((source) => "'" + source.Id + "'").join(',');
    const issues = bound(await cli.query("SELECT WhoId,CreatedDate,Description FROM Task WHERE WhoId IN (" + ids +
      ") AND Subject='Regional routing exception: Routing setup' LIMIT " + (limit + 1), 'initial lender exception evidence'), 'intake exceptions');
    for (const issue of issues) {
      const source = find(map, issue.WhoId);
      const delay = time(issue.CreatedDate) - time(source?.CreatedDate);
      if (delay >= 0 && delay <= 120000 && issue.Description?.includes('Confirm the assigned lender.')) missing.add(source.Id);
    }
  }
  return missing;
}

async function independentSources(cli, cycle) {
  const common = " WHERE RecordType.DeveloperName = 'Customer' AND ";
  const lead = await cli.query('SELECT Id FROM Lead' + common +
    "IsConverted = false AND ((Agent__c != null AND (Status = 'New:_Not_Contacted' OR " +
    "(Status IN ('New:_Attempted','Contacted:_Interviewing','Contacted:_Future Lead') AND Next_Contact_Date__c <= " + cycle +
    "))) OR (WebToLead__c = true AND LeadSource = 'Contact Lender' AND Lender__c != null AND CreatedDate = LAST_N_DAYS:7))" +
    ' LIMIT ' + (limit + 1), 'independent assigned Lead cohort');
  const opp = await cli.query('SELECT Id FROM Opportunity' + common +
    "IsClosed = false AND Agent__c != null AND StageName IN ('Tracking 6+','Tracking 3-6','Tracking 1-2','Tracking <1','Under Contract')" +
    ' AND Next_Contact_Date__c <= ' + cycle + ' LIMIT ' + (limit + 1), 'independent due Opportunity cohort');
  return [...bound(lead,'assigned Lead'), ...bound(opp,'due Opportunity')].map((row) => row.Id);
}

export function expectedNotices(source, cycle, now) {
  if (source.RecordType?.DeveloperName !== 'Customer' || source.IsConverted || source.IsClosed || currentSpam(source)) return [];
  const lead = source.attributes.type === 'Lead';
  const result = [];
  function add(purpose, action, role = 'Agent') {
    const partner = source[role + '__r'];
    const key = eventKey(source, purpose);
    result.push({ sourceId: source.Id, key, purpose, action, status: source.Status ?? source.StageName,
      partnerId: source[role + '__c'], proofReview: role === 'Agent' && source.Agent__r?.Active_on_Website__pc !== true &&
        !sameSalesforceId(source.Agent__c, source.Referral_Validated_Agent_Id__c),
      unassignedAtIntake: role === 'Lender' && source.unassignedLenderAtIntake === true, regionalOwner: resolveDestination(source.Destination_State__c).admin,
      held: Boolean(source.Referral_Held__c), expectedChannels: {
        email: !!partner?.PersonEmail, sms: !!(normalizedPhone(partner?.PersonMobilePhone) ?? normalizedPhone(partner?.Phone)),
      } });
  }
  if (lead && source.Agent__c && source.Status === 'New:_Not_Contacted' && !source.Referral_Offer_Response__c) {
    add('INITIAL_AGENT', 'Lead.New_Lead_Alert_to_Agent_V2');
    const count = source.Speed_To_Lead_Reminder_Count__c ?? 0;
    if (count < 4 && time(source.Referral_Clock_Due_At__c) <= now &&
        (source.Referral_Initial_Handoff_At__c || source.Referral_Clock_Adopted_At__c)) add('PORTAL_REMINDER:' + (count + 1), 'PORTAL_REMINDER');
  }
  if (lead && openLead.has(source.Status) && source.WebToLead__c && source.Lender__c &&
      source.LeadSource === 'Contact Lender' && /^https?:\/\/[^/?#]+\/contact-lender\/?(?:[?#].*)?$/i.test(source.WebFormURL__c)) {
    add('INITIAL_LENDER', 'Lead.New_Lead_Alert_to_Lender', 'Lender');
  }
  const dueDaily = source.Next_Contact_Date__c ? source.Next_Contact_Date__c <= cycle : lead && source.Status === 'New:_Not_Contacted';
  if (source.Agent__c && dueDaily && (lead ? dailyLead.has(source.Status) : dailyOpportunity.has(source.StageName))) {
    add('STATUS:' + (source.Routing_Status_Sequence__c ?? 0) + ':' + cycle, 'DAILY_STATUS');
  }
  return result;
}

async function exactChannelRows(cli, expected, legacySchema) {
  const keys = [...new Set(expected.map((entry) => entry.key))];
  return Promise.all(Object.entries(channels).map(async ([channel, scope]) => {
    const rows = [];
    for (let i = 0; i < keys.length; i += 100) {
      const chunk = keys.slice(i, i + 100);
      if (!chunk.every((key) => /^[a-zA-Z0-9_:-]+$/.test(key))) throw new Error('Invalid expected event key.');
      const where = channel === 'sms' ? 'Event_Key__c' : 'Notification_Event__r.Event_Key__c';
      rows.push(...bound(await cli.query('SELECT ' + queueFields(channel, legacySchema).join(',') + ' FROM ' + scope.object +
        ' WHERE ' + where + ' IN (' + chunk.map((key) => "'" + key + "'").join(',') + ') LIMIT ' + (limit + 1),
      'exact expected ' + channel + ' receipts'), 'matching ' + channel));
    }
    return [channel, rows];
  }));
}

export function reconcileExpected(expected, loaded, observed, cycleDue, sources = new Map()) {
  const indexed = new Map();
  for (const [channel, rows] of loaded) {
    for (const row of rows) {
      const key = (row.Notification_Event__r?.Event_Key__c ?? row.Event_Key__c) + '|' + channel;
      const group = indexed.get(key) ?? [];
      group.push(row);
      indexed.set(key, group);
    }
  }
  return expected.flatMap((entry) => Object.entries(entry.expectedChannels).map(([channel, sendable]) => {
    const scheduled = typeof cycleDue === 'object' ? cycleDue[entry.sourceId.startsWith('00Q') ? 'Lead' : 'Opportunity'] : cycleDue;
    const matches = (indexed.get(entry.key + '|' + channel) ?? []).filter((row) =>
      channel === 'sms' || row.Action_Name__c === entry.action);
    const source = find(sources, entry.sourceId);
    const rejected = (indexed.get(eventKey(source ?? {}, 'INITIAL_AGENT') + '|sms') ?? [])
      .some((row) => (row.Status__c === 'Error' && ['rejected','failed','undelivered'].includes(row.Provider_Status__c)) ||
        (row.Status__c === 'Sent' && ['failed','undelivered'].includes(row.Provider_Status__c)));
    let outcome = 'missing';
    if (matches.length > 1) outcome = 'duplicate';
    else if (matches.length === 1) {
      const match = matches[0];
      const event = match.Notification_Event__r;
      if (!event || !sameSalesforceId(event.Partner_Record_Id__c, entry.partnerId) ||
          !sameSalesforceId(event.Source_Record_Id__c, entry.sourceId)) outcome = 'unverified';
      else if (source && !sourceSnapshotMatches(event, source)) outcome = 'superseded-snapshot';
      else if (match.Status__c === 'Error' || match.Status__c === 'Failed' || ['failed','undelivered'].includes(match.Provider_Status__c)) outcome = 'confirmed-failure';
      else if (match.Status__c === 'Retry' || event.Reconciliation_Required__c ||
        (match.Status__c === 'Held' && /uncertain|outcome|reconcil|expired|did not settle/i.test(
          match.Error_Message__c ?? match.Result_Reason__c ?? ''))) outcome = 'uncertain';
      else if (match.Status__c === 'Held') outcome = 'held-for-review';
      else if (match.Status__c === 'Canceled') outcome = 'canceled';
      else if (['Sent','Captured','Accepted'].includes(match.Status__c)) outcome = 'handoff-recorded';
      else outcome = entry.held ? 'manual-hold' : 'queued';
    } else if (entry.unassignedAtIntake) outcome = 'unassigned-at-intake';
    else if (entry.proofReview) outcome = 'assignment-review';
    else if (entry.held) outcome = 'manual-hold';
    else if (!sendable) outcome = 'missing-contact';
    else if (channel === 'sms' && entry.purpose.startsWith('PORTAL_REMINDER:') && rejected) outcome = 'email-only';
    else if (entry.purpose.startsWith('STATUS:') && scheduled === null) outcome = 'unverified-schedule';
    else if (entry.purpose.startsWith('STATUS:') && observed < scheduled) outcome = 'before-scheduled-run';
    else if (entry.purpose.startsWith('PORTAL_REMINDER:') && source &&
      observed <= Math.ceil(time(source.Referral_Clock_Due_At__c) / 900_000) * 900_000) outcome = 'before-scheduled-run';
    return { sourceId: entry.sourceId, key: entry.key, status: entry.status, regionalOwner: entry.regionalOwner,
      channel, outcome, rowIds: matches.map((row) => row.Id) };
  }));
}

function cycleInZone(ms, zone) {
  const parts = new Intl.DateTimeFormat('en-US',{timeZone: zone,year:'numeric',month:'2-digit',day:'2-digit'})
    .formatToParts(ms);
  const component = (key) => parts.find((part) => part.type === key).value;
  return [component('year'), component('month'), component('day')].join('-');
}

export function dailyProducerTimes(rows, observed, requestedCycle) {
  const names = { Lead: 'Daily_Lead_Update_Email_Scheduler_p3yatg-', Opportunity: 'Daily_Opp_Update_Scheduler-' };
  const jobs = {};
  const zones = new Set();
  for (const [type, prefix] of Object.entries(names)) {
    const matching = rows.filter((row) => row.CronJobDetail?.Name?.startsWith(prefix) && row.CronJobDetail.JobType === '6');
    if (matching.length !== 1 || !matching[0].TimeZoneSidKey) throw new Error('Cannot verify the active ' + type + ' daily Flow schedule.');
    const row = matching[0];
    zones.add(row.TimeZoneSidKey);
    jobs[type] = { name: row.CronJobDetail.Name, zone: row.TimeZoneSidKey,
      previousFireAt: row.PreviousFireTime, nextFireAt: row.NextFireTime };
  }
  if (zones.size !== 1 && !requestedCycle) throw new Error('Supply the daily Flow cycle for schedules in different zones.');
  const cycle = requestedCycle ?? cycleInZone(observed, jobs.Lead.zone);
  const fireAt = Object.fromEntries(Object.entries(jobs).map(([type, job]) => {
    const candidates = [job.previousFireAt,job.nextFireAt].map(time);
    return [type, candidates.find((ms) => Number.isFinite(ms) && cycleInZone(ms, job.zone) === cycle) ?? null];
  }));
  return { cycle, jobs, fireAt };
}

export async function audit(cli, expected, since, now = Date.now, options = {}) {
  assertSameOrganization(expected, await cli.getOrganization());
  const observed = now();
  const dailySchedules = await cli.query('SELECT CronJobDetail.Name,CronJobDetail.JobType,State,' +
    'PreviousFireTime,NextFireTime,TimeZoneSidKey FROM CronTrigger WHERE ' +
    "(CronJobDetail.Name LIKE 'Daily_Lead_Update_Email_Scheduler_p3yatg-%' OR " +
    "CronJobDetail.Name LIKE 'Daily_Opp_Update_Scheduler-%') AND State IN ('WAITING','ACQUIRED','EXECUTING') LIMIT 10",
    'native daily status schedules');
  const native = dailyProducerTimes(dailySchedules, observed, options.dailyCycle);
  const cycle = native.cycle;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(cycle)) throw new Error('Invalid daily Flow cycle.');
  const override = options.dailyFireAt == null ? null : time(options.dailyFireAt);
  if (override !== null && !Number.isFinite(override)) throw new Error('Invalid daily Flow fire time.');
  const cycleDue = override ?? native.fireAt;
  const [config, pastDueClocks, schedules, independentIds, adoptionInventory, ...loaded] = await Promise.all([
    configStatus(cli, expected), reminderDeadlines(cli, observed), reminderSchedules(cli), independentSources(cli, cycle), assignmentInventory(cli, options.legacySchema),
    ...Object.entries(channels).map(async ([name, scope]) => {
      const rows = await cli.query(`SELECT ${queueFields(name, options.legacySchema).join(',')} FROM ${scope.object} ` +
        `WHERE Notification_Event__c != null AND (Status__c IN (${scope.statuses}) OR SystemModstamp >= ${soqlTime(since)}) ` +
        `ORDER BY SystemModstamp DESC LIMIT ${limit + 1}`, `${name} queue read`);
      if (rows.length > limit) throw new Error('The visible queue exceeds the bounded audit size. Reconcile the snapshot separately.');
      return [name, rows];
    }),
  ]);
  config.legacySchema = Boolean(options.legacySchema);
  const all = loaded.flatMap(([, rows]) => rows);
  const saved = options.baseline?.expectedNotices ?? [];
  if (options.baseline) assertSameOrganization(expected, options.baseline.organization);
  const sourceIds = [...all.map((row) => row.Notification_Event__r?.Source_Record_Id__c), ...independentIds,
    ...pastDueClocks.map((row) => row.Id), ...saved.map((row) => row.sourceId)].filter(salesforceId);
  const isLead = (id) => id.startsWith('00Q');
  const [leads, opportunities, forms, tasks, jobs] = await Promise.all([
    getExactRecords(cli, 'Lead', [...sourceFields, 'Status', 'IsConverted', 'CreatedDate', 'Description', 'Additional_Comments__c',
      'Referral_Held__c', ...(options.legacySchema ? [] : ['Referral_Assignment_Sequence__c','Referral_Offer_Response__c','Referral_Validated_Agent_Id__c']), 'Referral_Clock_Due_At__c', 'Referral_Initial_Handoff_At__c', 'Referral_Clock_Adopted_At__c',
      'Last_Speed_To_Lead_Reminder__c', 'Speed_To_Lead_Reminder_Count__c', 'Agent_Email__c', 'Lender_Email__c',
      'WebToLead__c', 'LeadSource', 'WebFormURL__c'], sourceIds.filter(isLead)),
    getExactRecords(cli, 'Opportunity', [...sourceFields, ...(options.legacySchema ? [] : ['Referral_Held__c','Referral_Validated_Agent_Id__c']), 'StageName', 'IsClosed', 'Related_Agent_Email__c', 'Related_Lender_Email__c',
      'Closing_Disclosure_Sent_At__c', 'Closing_Disclosure_Received_At__c', 'Closing_Info_Request_Sent_Timestamp__c',
      'Closing_Info_Request_Received_Timestamp__c'], sourceIds.filter((id) => id.startsWith('006'))),
    getExactRecords(cli, 'Form__c', ['Id', 'Lead__c', 'Opportunity__c', 'Lead_Status__c', 'RecordType.DeveloperName'], all.filter((row) =>
      ['FORM_STATUS', 'FORM_ACCEPTED'].includes(row.Notification_Event__r?.Kind__c) || closingFormTypes.has(row.Action_Name__c))
      .map((row) => row.Related_Record_Id__c)),
    getExactRecords(cli, 'Task', ['Id', 'IsClosed', 'WhoId', 'WhatId', 'OwnerId'],
      all.filter((row) => row.Action_Name__c === 'ROUTING_EXCEPTION').map((row) => row.Related_Record_Id__c)),
    getExactRecords(cli, 'AsyncApexJob', ['Id', 'ApexClass.Name', 'JobType', 'CreatedDate', 'Status'],
      all.map((row) => row.Claim_Job_Id__c).filter((id) => id?.startsWith('707'))),
  ]);
  const records = { sources: new Map([...leads, ...opportunities]), forms, tasks, jobs };
  const missingLenders = await missingAtIntake(cli, records.sources);
  for (const source of records.sources.values()) source.unassignedLenderAtIntake = missingLenders.has(source.Id);
  const current = new Map([...records.sources.values()].flatMap((source) => expectedNotices(source, cycle, observed))
    .map((item) => [item.key, item]));
  // A daily Flow advances Next Contact before enqueue. Carry forward a pre-run snapshot for
  // the same cycle and live assignment so a missing downstream row remains observable.
  for (const item of saved) {
    const source = find(records.sources, item.sourceId);
    const token = 'STATUS:' + (source?.Routing_Status_Sequence__c ?? 0) + ':' + cycle;
    if (source && item.purpose === token && item.key === eventKey(source, token) && source.RecordType?.DeveloperName === 'Customer' &&
        !source.IsClosed && !source.IsConverted && !currentSpam(source) && item.status === (source.Status ?? source.StageName) &&
        !current.has(item.key)) current.set(item.key, { ...item, held: !!source.Referral_Held__c });
  }
  const expectedNoticesList = [...current.values()];
  const exact = await exactChannelRows(cli, expectedNoticesList, options.legacySchema);
  for (const [channel, rows] of exact) {
    const entry = loaded.find(([kind]) => kind === channel);
    entry[1] = [...new Map([...entry[1], ...rows].map((row) => [row.Id, row])).values()];
  }
  assertSameOrganization(expected, await cli.getOrganization());
  const expectations = reconcileExpected(expectedNoticesList, loaded, observed, cycleDue, records.sources);
  const remindersByLead = new Map();
  const evidence = loaded.flatMap(([name, rows]) => rows.map((row) => {
    const item = queueEvidence(name, row, records, config, observed);
    const source = find(records.sources, row.Notification_Event__r?.Source_Record_Id__c);
    const key = row.Notification_Event__r?.Event_Key__c?.split(':');
    if (source && key?.[1] === 'PORTAL_REMINDER' && row.Notification_Event__r.Event_Key__c ===
      eventKey(source, 'PORTAL_REMINDER:' + ((source.Speed_To_Lead_Reminder_Count__c ?? 0) + 1))) {
      if (!remindersByLead.has(source.Id)) remindersByLead.set(source.Id, []);
      remindersByLead.get(source.Id).push(item);
    }
    return item;
  }));
  const deadlines = pastDueClocks.map((lead) => deadlineEvidence(lead, remindersByLead.get(lead.Id) ?? [], config, observed, schedules));
  const totals = {};
  for (const row of evidence) {
    const key = `${row.channel}:${row.category}`;
    totals[key] = (totals[key] ?? 0) + 1;
  }
  return { organization: expected, observedAt: formatMs(observed), recentSince: formatMs(since),
    dailyCycle: cycle, dailySchedules: native.jobs, dailyFireAt: typeof cycleDue === 'number' ? formatMs(cycleDue) :
      Object.fromEntries(Object.entries(cycleDue).map(([type, ms]) => [type, formatMs(ms)])),
    dailyFireBasis: options.dailyFireAt ? 'operator-verified' : 'native CronTrigger',
    assignmentAdoption: adoptionInventory, expectedNotices: expectedNoticesList, expectations, missingTotal: expectations.filter((item) => item.outcome === 'missing').length,
    legacySchema: Boolean(options.legacySchema), legacyCalendarShapeVerified: config.exactCalendar, policyEnabled: config.enabled,
    dispatchEnabled: config.dispatchEnabled, statusTotals: totals,
    overdueTotal: evidence.filter((row) => row.overdue).length,
    reminderDeadlineOverdueTotal: deadlines.filter((row) => row.overdue).length,
    reminderSchedules: schedules, reminderDeadlines: deadlines, evidence };
}

async function privateOutputPath(path) {
  if (!path || !isAbsolute(path) || !path.endsWith('.json')) throw new Error('Use an absolute private JSON output path.');
  const directory = await realpath(dirname(path));
  const attributes = await stat(directory);
  const fromRepo = relative(await realpath(repo), directory);
  if (!attributes.isDirectory() || attributes.uid !== process.getuid() || (attributes.mode & 0o077) ||
    (!fromRepo.startsWith('..') && !isAbsolute(fromRepo))) throw new Error('Use a mode-0700 directory outside the repository.');
  return join(directory, path.split('/').at(-1));
}

async function main() {
  const { values } = parseArgs({ options: {
    'target-org': { type: 'string' }, 'org-id': { type: 'string' }, environment: { type: 'string' },
    since: { type: 'string' }, output: { type: 'string' }, baseline: { type: 'string' }, 'legacy-schema': { type: 'boolean' },
    'daily-cycle': { type: 'string' }, 'daily-fire-at': { type: 'string' },
  } });
  if (!['webdev', 'production'].includes(values.environment)) throw new Error('Supply --environment webdev or production.');
  const expected = { id: values['org-id'], isSandbox: values.environment === 'webdev' };
  assertSameOrganization(expected, expected);
  const since = time(values.since);
  const now = Date.now();
  if (!values.since?.endsWith('Z') || !Number.isFinite(since) || since > now || since < now - 7 * day) {
    throw new Error('Supply a UTC --since value within the last seven days.');
  }
  const destination = await privateOutputPath(values.output);
  process.env.SF_DISABLE_LOG_FILE = 'true';
  const report = await audit(createSalesforceCli(values['target-org']), expected, since, Date.now, {
    legacySchema: values['legacy-schema'], dailyCycle: values['daily-cycle'], dailyFireAt: values['daily-fire-at'],
    baseline: values.baseline ? JSON.parse(await readFile(await privateOutputPath(values.baseline), 'utf8')) : null,
  });
  await writeFile(destination, JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  process.stdout.write('Private queue evidence saved.\n');
  if (report.expectations.some((item) => ['duplicate','superseded-snapshot','unverified'].includes(item.outcome)) || report.missingTotal || report.overdueTotal || report.reminderDeadlineOverdueTotal) process.exitCode = 2;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await main();
  } catch (error) {
    // Salesforce CLI's wrapper already withholds SOQL results and authentication details.
    process.stderr.write(`Queue audit failed. ${error.message}\n`);
    process.exitCode = 1;
  }
}
