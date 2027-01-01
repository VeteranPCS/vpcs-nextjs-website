import { expect, it, vi } from 'vitest';
import { partnerPropertyDiff, verifyPartnerProperties, type PartnerPropertyChange,
  type PartnerPropertyPin, type PartnerPropertyRow, type PartnerPropertyCommitment } from '../partnerProperties';

vi.mock('server-only', () => ({}));

const requestId = 'aaaaaaaa-0000-4000-8000-000000000001';
const target = { environment: 'dev-test', account: 'fictional', form: 'synthetic', revision: 'form-one' } as const;
const binding = { issuer: 'https://issuer.example.test', subject: 'sample', session: 'session', agentId: '403',
  target, dealId: '101', requestId, assignmentRevision: 'one' };
// 11:30 p.m. Eastern the evening before the spring DST change.
const viewedAt = '2027-03-14T04:30:00.000Z';
const due = '2027-03-14T14:00:00.000Z';
const updatedAt = '2027-03-14T16:00:00.000Z';
const viewed = { version: 2, viewedAt, unviewedSuppressed: true, firstProgressDue: due, progress: null };
const initial = { version: 1, viewedAt: null, unviewedSuppressed: false, firstProgressDue: null, progress: null };
const progress = { status: 'Attempted', nextContact: '2027-03-17' } as const;
const commands = { view: { action: 'view', version: 1 }, progress: { action: 'progress', version: 2, ...progress } } as const;

function fixture(action: 'view' | 'progress') {
  const viewing = action === 'view';
  const priorUpdatedAt = viewing ? '2027-03-13T20:00:00.000Z' : '2027-03-14T04:30:00.300Z';
  const approved: PartnerPropertyPin = {
    synthetic: [{ active: true, dealId: '101', requestId },
      { active: false, dealId: '102', requestId: 'bbbbbbbb-0000-4000-8000-000000000002' },
      { active: false, dealId: '103', requestId: 'cccccccc-0000-4000-8000-000000000003' }],
    approval: { scope: 'single-synthetic-agent-action', approved: true,
      binding: structuredClone(binding), command: structuredClone(commands[action]) },
    ownerId: '501', customerPipeline: 'customer', newLeadStage: 'new-lead', priorUpdatedAt,
  };
  const change: PartnerPropertyChange = {
    approval: structuredClone(approved.approval), before: structuredClone(viewing ? initial : viewed),
    after: viewing ? { ...viewed } : { ...viewed, version: 3, firstProgressDue: null, progress: { ...progress, updatedAt } },
  };
  const before: PartnerPropertyRow = {
    source: 'independent-readback', coverage: 'complete', target: structuredClone(target), id: '101', archived: false,
    updatedAt: priorUpdatedAt, assignment: { agentId: '403', revision: 'one', soleActiveAgent: true },
    dateOrigin: viewing ? 'unused-synthetic-blank' : 'first-view',
    properties: {
      vpcs_referral_request_id: requestId, hubspot_owner_id: '501', pipeline: 'customer', dealstage: 'new-lead',
      vpcs_next_contact_date: viewing ? null : '2027-03-14', vpcs_agent_acceptance_status: viewing ? 'pending' : 'accepted',
      vpcs_updated_by_agent_at: null, vpcs_ignored_reminder_count: '2',
    },
  };
  const commitment: PartnerPropertyCommitment = {
    outcome: 'committed', change: structuredClone(change), priorUpdatedAt,
    updatedAt: viewing ? '2027-03-14T04:30:00.300Z' : '2027-03-14T16:00:00.300Z',
    properties: viewing ? { vpcs_agent_acceptance_status: 'accepted', vpcs_next_contact_date: '2027-03-14' }
      : { vpcs_next_contact_date: '2027-03-17', vpcs_ignored_reminder_count: '0', vpcs_updated_by_agent_at: updatedAt },
  };
  const after: PartnerPropertyRow = { ...structuredClone(before), updatedAt: commitment.updatedAt,
    dateOrigin: viewing ? 'first-view' : 'progress',
    properties: { ...before.properties, ...commitment.properties } };
  return { change, approved, before, commitment, after };
}

it.each(['view', 'progress'] as const)('proposes only the minimal %s fields and verifies an independent read', action => {
  const f = fixture(action);
  const saved = structuredClone(f);
  const { change, approved, before, commitment, after } = f;
  expect(partnerPropertyDiff(change, approved, before)).toStrictEqual(commitment.properties);
  expect(verifyPartnerProperties(change, approved, before, commitment, after)).toBe('verified');
  expect(f).toStrictEqual(saved);
});

it.each([null, '0'])('leaves reminder count %s and an equal date intact on an explicit meeting', count => {
  const { change, approved, before } = fixture('progress');
  const meeting = { status: 'Meeting scheduled', nextContact: '2027-03-14' };
  Object.assign(approved.approval.command, meeting);
  Object.assign(change.approval.command, meeting);
  Object.assign(change.after.progress!, meeting);
  before.properties.vpcs_ignored_reminder_count = count;
  expect(partnerPropertyDiff(change, approved, before)).toStrictEqual({ vpcs_updated_by_agent_at: updatedAt });
});

it.each(['protected', 'manual', 'unknown', 'historical', 'nonblank', 'changed due', 'reopen', 'invented update'])(
  'holds an ineligible view with %s', defect => {
    const { change, approved, before } = fixture('view');
    if (['protected', 'manual', 'unknown'].includes(defect)) Object.assign(before, { dateOrigin: defect });
    if (defect === 'historical') before.properties.dealstage = 'closed';
    if (defect === 'nonblank') before.properties.vpcs_next_contact_date = '2027-03-12';
    if (defect === 'changed due') Object.assign(change.after, { firstProgressDue: '2027-03-14T15:00:00.000Z' });
    if (defect === 'reopen') Object.assign(change.before, viewed);
    if (defect === 'invented update') Object.assign(change.after, { progress: { ...progress, updatedAt } });
    expect(partnerPropertyDiff(change, approved, before)).toBe('hold');
  });

it.each(['production', 'wrong case', 'duplicate pair', 'other request', 'other physical id', 'other target', 'owner',
  'archived', 'wrong agent', 'revision', 'ambiguous', 'stale', 'pending', 'manual date', 'date provenance',
  'prior update', 'unknown count', 'actor', 'version', 'before view', 'progress label', 'date conflict', 'clock', 'extra'])(
  'holds progress on %s', defect => {
    const { change, approved, before } = fixture('progress');
    if (defect === 'production') Object.assign(approved.approval.binding.target, { environment: 'production' });
    if (defect === 'wrong case') Object.assign(approved.synthetic[0]!, { dealId: '104' });
    if (defect === 'duplicate pair') Object.assign(approved.synthetic[1]!, { requestId });
    if (defect === 'other request') before.properties.vpcs_referral_request_id = approved.synthetic[1]!.requestId;
    if (defect === 'other physical id') Object.assign(before, { id: '102' });
    if (defect === 'other target') Object.assign(before.target, { account: 'another' });
    if (defect === 'owner') before.properties.hubspot_owner_id = '999';
    if (defect === 'archived') Object.assign(before, { archived: true });
    if (defect === 'wrong agent') before.assignment.agentId = '404';
    if (defect === 'revision') before.assignment.revision = 'two';
    if (defect === 'ambiguous') Object.assign(before.assignment, { soleActiveAgent: false });
    if (defect === 'stale') Object.assign(before, { updatedAt });
    if (defect === 'pending') before.properties.vpcs_agent_acceptance_status = 'pending';
    if (defect === 'manual date') before.properties.vpcs_next_contact_date = '2027-03-16';
    if (defect === 'date provenance') Object.assign(before, { dateOrigin: 'manual' });
    if (defect === 'prior update') before.properties.vpcs_updated_by_agent_at = viewedAt;
    if (defect === 'unknown count') before.properties.vpcs_ignored_reminder_count = '-1';
    if (defect === 'actor') Object.assign(change.approval.binding, { session: 'another' });
    if (defect === 'version') Object.assign(change.after, { version: 6 });
    if (defect === 'before view') Object.assign(change.before, initial);
    if (defect === 'progress label') Object.assign(change.after.progress!, { status: 'Meeting scheduled' });
    if (defect === 'date conflict') Object.assign(change.after.progress!, { nextContact: '2027-03-19' });
    if (defect === 'clock') Object.assign(change.after.progress!, { updatedAt: '2027-03-13T10:30:00.000Z' });
    if (defect === 'extra') Object.assign(change.after, { stage: 'contacted' });
    expect(partnerPropertyDiff(change, approved, before)).toBe('hold');
  });

it.each(['missing commitment', 'missing read', 'ambiguous', 'other command', 'stale version', 'extra property',
  'changed owner', 'stage', 'assignment', 'partial', 'date', 'wrong modified time', 'counter', 'acceptance'])(
  'cannot confirm progress on %s', defect => {
    const { change, approved, before, commitment, after } = fixture('progress');
    if (defect === 'ambiguous') Object.assign(commitment, { outcome: 'hold' });
    if (defect === 'other command') Object.assign(commitment.change.approval.binding, { session: 'other' });
    if (defect === 'stale version') Object.assign(commitment, { priorUpdatedAt: viewedAt });
    if (defect === 'extra property') Object.assign(commitment.properties, { dealstage: 'contacted' });
    if (defect === 'changed owner') after.properties.hubspot_owner_id = '900';
    if (defect === 'stage') after.properties.dealstage = 'other';
    if (defect === 'assignment') after.assignment.revision = 'changed';
    if (defect === 'partial') Object.assign(after, { coverage: 'partial' });
    if (defect === 'date') after.properties.vpcs_next_contact_date = null;
    if (defect === 'wrong modified time') Object.assign(after, { updatedAt: before.updatedAt });
    if (defect === 'counter') after.properties.vpcs_ignored_reminder_count = '2';
    if (defect === 'acceptance') after.properties.vpcs_agent_acceptance_status = 'pending';
    expect(verifyPartnerProperties(change, approved, before, defect === 'missing commitment' ? null : commitment,
      defect === 'missing read' ? null : after)).toBe('hold');
  });

it.each([1, 2, 3])('uses one active authorization among %i existing synthetic cases', count => {
  const { change, approved, before, commitment, after } = fixture('view');
  const one = { ...approved, synthetic: approved.synthetic.slice(0, count).reverse() };
  expect(partnerPropertyDiff(change, one, before)).toStrictEqual(commitment.properties);
  expect(verifyPartnerProperties(change, one, before, commitment, after)).toBe('verified');
});

it.each(['empty', 'fourth', 'no active', 'multiple active', 'earlier case', 'duplicate Deal'])(
  'rejects an invalid or superseded selection (%s)', fault => {
    const { change, approved, before } = fixture('view');
    const synthetic = [...approved.synthetic];
    if (fault === 'empty') synthetic.splice(0);
    if (fault === 'fourth') synthetic.push({ active: false, dealId: '104', requestId: 'dddddddd-0000-4000-8000-000000000004' });
    if (fault === 'no active' || fault === 'earlier case') synthetic[0]!.active = false;
    if (fault === 'multiple active' || fault === 'earlier case') synthetic[1]!.active = true;
    if (fault === 'duplicate Deal') Object.assign(synthetic[1]!, { dealId: '101' });
    expect(partnerPropertyDiff(change, { ...approved, synthetic }, before)).toBe('hold');
  });
