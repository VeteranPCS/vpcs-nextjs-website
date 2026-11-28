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
const pacific = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Los_Angeles', year: 'numeric', month: 'numeric', day: 'numeric',
  hourCycle: 'h23', hour: 'numeric', minute: 'numeric', second: 'numeric', fractionalSecondDigits: 3,
});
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
      'Related_Partner__c', 'Expected_Next_Contact__c', 'From_Phone_Number__c', 'To_Phone_Number__c'],
    worker: 'VpcsRegionalSmsWorker', eligibleField: 'Eligible_At__c',
  },
  email: {
    object: 'Vpcs_Notification_Email__c', statuses: "'Pending','Processing','Held'", queued: 'Pending',
    fields: [...common, 'Next_Eligible_At__c', 'Released_At__c', 'Captured_At__c', 'Action_Name__c',
      'Action_Record_Id__c', 'Related_Record_Id__c', 'Summary_Group__c'],
    worker: 'VpcsNotificationEmail', eligibleField: 'Next_Eligible_At__c',
  },
};
const sourceFields = ['Id', 'RecordType.DeveloperName', 'OwnerId', 'Destination_State__c', 'Agent__c', 'Lender__c',
  'Agent__r.Active_on_Website__pc', 'Routing_Status_Sequence__c', 'Next_Contact_Date__c',
  ...['Agent', 'Lender'].flatMap((role) => [`${role}__r.PersonEmail`, `${role}__r.PersonMobilePhone`, `${role}__r.Phone`])];
const week = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const hoursFields = week.flatMap((name) => [`${name}StartTime`, `${name}EndTime`]);

function localParts(ms) {
  return Object.fromEntries(pacific.formatToParts(ms).filter(({ type }) => type !== 'literal')
    .map(({ type, value }) => [type, Number(value)]));
}

export function isOpen(ms) {
  const { hour: localHour } = localParts(ms);
  return localHour >= 9 && localHour < 17;
}

export function workingMilliseconds(start, end) {
  const metric = (ms) => {
    const parts = localParts(ms);
    const wall = parts.hour * hour + parts.minute * 60_000 + parts.second * 1000 + parts.fractionalSecond;
    const dayNumber = Date.UTC(parts.year, parts.month - 1, parts.day) / day;
    return dayNumber * 8 * hour + Math.max(0, Math.min(8 * hour, wall - 9 * hour));
  };
  return Math.max(0, metric(end) - metric(start));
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
  const attempt = parts.length === 4 && /^[1-4]$/.test(parts[2]) ? Number(parts[2]) : NaN;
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
  const eventEligible = time(event?.Eligible_At__c);
  const channelEligible = time(row[scope.eligibleField]);
  const eligible = Number.isFinite(channelEligible) ? Math.max(channelEligible,
    Number.isFinite(eventEligible) ? eventEligible : channelEligible) : eventEligible;
  const job = find(records.jobs, row.Claim_Job_Id__c);
  const claimedAt = job?.ApexClass?.Name === scope.worker && job?.JobType === 'Queueable' ? time(job.CreatedDate) : NaN;
  const reporting = {
    channel, rowId: row.Id, eventId: row.Notification_Event__c ?? null, kind: event?.Kind__c ?? null,
    status: row.Status__c, queuedAt: row.CreatedDate ?? null, originalDueAt: row.Original_Due_At__c ?? null,
    eligibleAt: formatMs(eligible), claimedAt: formatMs(claimedAt), lastAttemptAt: row.Last_Attempt_At__c ?? null,
    claimJobId: row.Claim_Job_Id__c ?? null, claimJobStatus: Number.isFinite(claimedAt) ? job.Status : null,
    pickupWorkingSeconds: Number.isFinite(eligible) && Number.isFinite(claimedAt) && claimedAt >= eligible
      ? Math.floor(workingMilliseconds(eligible, claimedAt) / 1000) : null,
    emailReleasedAt: row.Released_At__c ?? null, emailCapturedAt: row.Captured_At__c ?? null,
    smsProviderTimestamp: row.Sent_At__c ?? null,
    logicalFirstReleasedAt: event?.First_Released_At__c ?? null, logicalFirstCapturedAt: event?.First_Captured_At__c ?? null,
    logicalDeliveryIssue: event?.Delivery_Issue__c === true,
  };
  const category = classify(channel, row, records, config, now, eligible);
  return { ...reporting, category, overdue: category === 'awaiting-pickup' && workingMilliseconds(eligible, now) > 600_000 };
}

function classify(channel, row, records, config, now, eligible) {
  const scope = channels[channel];
  const event = row.Notification_Event__r;
  if (row.Status__c === 'Held') return 'held';
  if (terminalStatuses[channel].has(row.Status__c)) return 'terminal';
  if (row.Status__c === 'Retry' || event?.Reconciliation_Required__c) return 'uncertain';
  if (row.Status__c === 'Processing') return 'processing';
  if (row.Status__c !== scope.queued || row.Claim_Job_Id__c) return 'unverified';
  const source = find(records.sources, event?.Source_Record_Id__c);
  if (!source || !event?.Id || !Number.isFinite(eligible)) return 'unverified';
  const lead = source.attributes.type === 'Lead';
  if (source.Referral_Held__c === true) return 'held';
  if (source.RecordType?.DeveloperName !== 'Customer' || (lead && (source.IsConverted || currentSpam(source)))) return 'stale';
  if (lead && !openLead.has(source.Status) && !(event.Kind__c === 'FORM_STATUS' &&
    event.Recipient_Role__c === 'ADMIN' && event.Expected_Status__c != null && event.Status_Sequence__c != null)) return 'stale';
  const isDaily = event.Kind__c === 'STATUS' || row.Action_Name__c === 'DAILY_STATUS';
  if (isDaily && (source.Agent__r?.Active_on_Website__pc !== true || !(lead ? dailyLead.has(source.Status) :
    !source.IsClosed && !terminalOpportunity.has(source.StageName) && dailyOpportunity.has(source.StageName)))) return 'stale';
  const finalPair = event.Kind__c === 'PORTAL_REMINDER' && source.Status === 'Urgent' &&
    event.Status_Sequence__c + 1 === source.Routing_Status_Sequence__c;
  const comparison = finalPair ? { ...source, Status: event.Expected_Status__c,
    Routing_Status_Sequence__c: event.Status_Sequence__c } : source;
  if (!sourceSnapshotMatches(event, comparison)) return 'stale';
  if (event.Kind__c === 'INITIAL_AGENT' && (!lead || source.WebToLead__c !== true || source.Status === 'Prospect' ||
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
  if (!config.exactCalendar || !config.enabled || !config.dispatchEnabled) return 'dispatch-unavailable';
  if (!isOpen(now) || eligible > now) return 'hours-deferred';
  return 'awaiting-pickup';
}

function currentSpam(source) {
  return [source.Description, source.Additional_Comments__c].some((value) => value?.includes('[SPAM-SUSPECTED]'));
}

async function reminderDeadlines(cli, observed) {
  const fields = ['Id', 'Referral_Clock_Due_At__c', 'Referral_Clock_Issue__c', 'Speed_To_Lead_Reminder_Count__c',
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

export function deadlineEvidence(lead, matching, config, observed) {
  const due = time(lead.Referral_Clock_Due_At__c);
  const workingSecondsDue = Number.isFinite(due) ? Math.floor(workingMilliseconds(due, observed) / 1000) : null;
  const unverified = lead.Referral_Clock_Issue__c && !lead.Referral_Clock_Issue__c.startsWith('Historical delivery unverified.');
  const uncertain = Boolean(unverified || (matching.length && matching.every((row) =>
    ['uncertain', 'held', 'unverified', 'stale'].includes(row.category))));
  return { leadId: lead.Id, dueAt: formatMs(due), workingSecondsDue, queueRows: matching.map((row) => row.rowId),
    producerEvidenceVisible: matching.length > 0, uncertain,
    overdue: config.exactCalendar && config.enabled && config.dispatchEnabled && !uncertain && isOpen(observed) &&
      Number.isFinite(due) && workingMilliseconds(due, observed) > 600_000 };
}

export async function audit(cli, expected, since, now = Date.now) {
  assertSameOrganization(expected, await cli.getOrganization());
  const observed = now();
  const [config, pastDueClocks, schedules, ...loaded] = await Promise.all([
    configStatus(cli, expected), reminderDeadlines(cli, observed), reminderSchedules(cli),
    ...Object.entries(channels).map(async ([name, scope]) => {
      const rows = await cli.query(`SELECT ${scope.fields.join(',')} FROM ${scope.object} ` +
        `WHERE Notification_Event__c != null AND (Status__c IN (${scope.statuses}) OR SystemModstamp >= ${soqlTime(since)}) ` +
        `ORDER BY SystemModstamp DESC LIMIT ${limit + 1}`, `${name} queue read`);
      if (rows.length > limit) throw new Error('The visible queue exceeds the bounded audit size. Reconcile the snapshot separately.');
      return [name, rows];
    }),
  ]);
  const all = loaded.flatMap(([, rows]) => rows);
  const sourceIds = all.map((row) => row.Notification_Event__r?.Source_Record_Id__c).filter(salesforceId);
  const isLead = (id) => id.startsWith('00Q');
  const [leads, opportunities, forms, tasks, jobs] = await Promise.all([
    getExactRecords(cli, 'Lead', [...sourceFields, 'Status', 'IsConverted', 'Description', 'Additional_Comments__c',
      'Referral_Held__c', 'Referral_Clock_Due_At__c', 'Referral_Initial_Handoff_At__c', 'Referral_Clock_Adopted_At__c',
      'Last_Speed_To_Lead_Reminder__c', 'Speed_To_Lead_Reminder_Count__c', 'Agent_Email__c', 'Lender_Email__c',
      'WebToLead__c', 'LeadSource', 'WebFormURL__c'], sourceIds.filter(isLead)),
    getExactRecords(cli, 'Opportunity', [...sourceFields, 'StageName', 'IsClosed', 'Related_Agent_Email__c', 'Related_Lender_Email__c',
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
  assertSameOrganization(expected, await cli.getOrganization());
  const records = { sources: new Map([...leads, ...opportunities]), forms, tasks, jobs };
  const remindersByLead = new Map();
  const evidence = loaded.flatMap(([name, rows]) => rows.map((row) => {
    const item = queueEvidence(name, row, records, config, observed);
    const source = find(records.sources, row.Notification_Event__r?.Source_Record_Id__c);
    const key = row.Notification_Event__r?.Event_Key__c?.split(':');
    if (source && key?.[1] === 'PORTAL_REMINDER' && Number(key[2]) === (source.Speed_To_Lead_Reminder_Count__c ?? 0) + 1) {
      if (!remindersByLead.has(source.Id)) remindersByLead.set(source.Id, []);
      remindersByLead.get(source.Id).push(item);
    }
    return item;
  }));
  const deadlines = pastDueClocks.map((lead) => deadlineEvidence(lead, remindersByLead.get(lead.Id) ?? [], config, observed));
  const totals = {};
  for (const row of evidence) {
    const key = `${row.channel}:${row.category}`;
    totals[key] = (totals[key] ?? 0) + 1;
  }
  return { organization: expected, observedAt: formatMs(observed), recentSince: formatMs(since),
    timeZone: 'America/Los_Angeles', calendarShapeVerified: config.exactCalendar, policyEnabled: config.enabled,
    dispatchEnabled: config.dispatchEnabled, open: isOpen(observed), statusTotals: totals,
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
    since: { type: 'string' }, output: { type: 'string' },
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
  const report = await audit(createSalesforceCli(values['target-org']), expected, since);
  await writeFile(destination, JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  process.stdout.write('Private queue evidence saved.\n');
  if (report.overdueTotal || report.reminderDeadlineOverdueTotal) process.exitCode = 2;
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
