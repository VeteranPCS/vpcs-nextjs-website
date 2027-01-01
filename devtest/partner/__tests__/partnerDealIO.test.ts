import { expect, it, vi } from 'vitest';
import { partnerPropertyDiff, verifyPartnerProperties, type PartnerPropertyChange,
  type PartnerPropertyPin, type PartnerPropertyRow, type PartnerPropertyCommitment } from '../partnerProperties';

import { createPartnerDealIO, type PartnerDealInputs } from '../partnerDealIO';
import type { PartnerDecision } from '../partnerProvider';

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

const root = 'https://api.hubapi.com/crm/v3/objects/deals/101';
const readUrl = root + '?properties=' + encodeURIComponent(['vpcs_referral_request_id', 'hubspot_owner_id', 'pipeline',
  'dealstage', 'vpcs_agent_acceptance_status', 'vpcs_next_contact_date', 'vpcs_updated_by_agent_at',
  'vpcs_ignored_reminder_count'].join(',')) + '&archived=false';

function raw(row: PartnerPropertyRow) {
  return { id: row.id, archived: false, updatedAt: row.updatedAt,
    properties: { hs_object_id: row.id, hs_lastmodifieddate: row.updatedAt, ...row.properties } };
}

function response(url: string, body: unknown, status = 200, headers: Record<string, string> = {}) {
  const r = new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers },
  });
  return { target, response: Object.defineProperty(r, 'url', { value: url }) };
}

function setup(action: 'view' | 'progress' = 'view') {
  const f = fixture(action);
  const { before, approved, after, commitment, change } = f;
  const controller = new AbortController();
  const { signal } = controller;
  const decision: PartnerDecision = { ...approved, initialVersion: 1, binding: structuredClone(binding),
    host: 'vpcs-nextjs-website-example-veteranpcs.vercel.app',
    reopen: action === 'progress' ? { ...approved.approval, command: { action: 'view', version: 2 } } : null };
  const patch = { priorUpdatedAt: before.updatedAt, dealId: before.id, properties: structuredClone(commitment.properties) };
  const active = vi.fn(() => true);
  const valid = vi.fn(() => true);
  const evidence = vi.fn<PartnerDealInputs['evidence']>(async phase => {
    const row = phase === 'before' ? before : after;
    return { source: 'independent-readback', coverage: 'complete', target, requestId, matchingDeals: ['101'],
      activeAgents: ['403'], role: 'agent', assignmentRevision: 'one', ownerId: '501', region: 'test-region',
      updatedAt: row.updatedAt, dateOrigin: row.dateOrigin, unrelatedChanges: false };
  });
  const trace: string[] = [];
  type Send = PartnerDealInputs['reader']['send'];
  let row = before;
  const reader = vi.fn<Send>(async () => { trace.push('read'); return response(readUrl, raw(row)); });
  const writer = vi.fn<Send>(async () => {
    trace.push('patch');
    row = after;
    return response(root, { ...raw(after), properties: structuredClone(commitment.properties) });
  });
  const readback = vi.fn<Send>(async () => { trace.push('readback'); return response(readUrl, raw(row)); });
  const ports: PartnerDealInputs = {
    region: 'test-region', current: active, signedDecision: () => decision, before, evidence,
    reader: { role: 'reader', boundTarget: target, current: () => true, send: reader },
    writer: { role: 'writer', boundTarget: target, current: () => true, send: writer },
    readback: { role: 'readback', boundTarget: target, current: () => true, send: readback },
  };
  const io = createPartnerDealIO(ports);
  return { ...f, ports, active, valid, signal, controller, decision, trace, reader, writer, readback, evidence,
    patch, io, apply: () => io.patchOnce!(patch, valid, signal, change) };
}

it.each(['view', 'progress'] as const)('rechecks before one sparse %s PATCH then independently reads its exact revision', async action => {
  const f = setup(action);
  expect(await f.io.observe(f.signal)).toStrictEqual(f.before);
  expect(partnerPropertyDiff(f.change, f.approved, f.before)).toStrictEqual(f.patch.properties);
  const [receipt, repeated] = await Promise.all([f.apply(), f.apply()]);
  expect(receipt).toStrictEqual({ ...f.patch, outcome: 'committed', updatedAt: f.after.updatedAt });
  expect(repeated).toBeNull();
  const after = await f.io.readback!(f.signal);
  expect(after).toStrictEqual(f.after);
  expect(verifyPartnerProperties(f.change, f.approved, f.before, f.commitment, after)).toBe('verified');
  expect(await f.io.observe(f.signal)).toStrictEqual(f.after);
  expect(f.trace).toEqual(['read', 'read', 'patch', 'readback', 'read']);
  const common = { redirect: 'error', cache: 'no-store', credentials: 'omit', signal: f.signal };
  for (const [url, init, current] of [...f.reader.mock.calls, ...f.readback.mock.calls]) {
    expect(url).toBe(readUrl);
    expect(init).toStrictEqual({ ...common, method: 'GET' });
    expect(current()).toBe(false);
  }
  expect(f.writer).toHaveBeenCalledOnce();
  const [url, init, current] = f.writer.mock.calls[0]!;
  expect(url).toBe(root);
  expect(init).toMatchObject({ ...common, method: 'PATCH', headers: { 'Content-Type': 'application/json' } });
  expect(JSON.parse(String(init.body))).toStrictEqual({ properties: f.commitment.properties });
  expect(current()).toBe(false);
});

it('normalizes UTC midnight dates and UTC seconds without converting a date to a local day', async () => {
  const f = setup('progress');
  const first = raw(f.before);
  first.properties.vpcs_next_contact_date = '2027-03-14T00:00:00Z';
  f.reader.mockResolvedValueOnce(response(readUrl, first));
  const changed = raw(f.after);
  changed.properties.vpcs_next_contact_date = '2027-03-17T00:00:00.000Z';
  changed.properties.vpcs_updated_by_agent_at = '2027-03-14T16:00:00Z';
  f.writer.mockResolvedValueOnce(response(root, changed));
  f.readback.mockResolvedValueOnce(response(readUrl, changed));
  expect((await f.apply())?.outcome).toBe('committed');
  expect(await f.io.readback!(f.signal)).toStrictEqual(f.after);
});

it('exposes no writer with summary-only authorization or missing independent readback', async () => {
  const f = setup();
  const reader = createPartnerDealIO({ ...f.ports, signedDecision: () => ({ ...f.decision, approval: null }) });
  expect(reader.patchOnce).toBeUndefined();
  expect(await reader.observe(f.signal)).toStrictEqual(f.before);
  expect(createPartnerDealIO({ ...f.ports, readback: undefined }).patchOnce).toBeUndefined();
  expect(() => createPartnerDealIO({ ...f.ports, readback: { ...f.ports.readback!, send: f.reader } })).toThrow();
});

it.each(['view', 'progress'] as const)('withholds the preclaim %s read when either mutation role is unavailable', async action => {
  for (const role of ['writer', 'readback'] as const) {
    const f = setup(action);
    const io = createPartnerDealIO({ ...f.ports, [role]: { ...f.ports[role], current: () => false } });
    expect(await io.observe(f.signal)).toBeNull();
    expect(f.trace).toEqual([]);
    expect(f.evidence).not.toHaveBeenCalled();
  }
});

it.each(['writer', 'readback'] as const)('stops before reservation if %s withdraws during the physical GET', async role => {
  const f = setup();
  let enabled = true;
  const io = createPartnerDealIO({ ...f.ports, [role]: { ...f.ports[role], current: () => enabled } });
  f.reader.mockImplementationOnce(async () => { enabled = false; return response(readUrl, raw(f.before)); });
  expect(await io.observe(f.signal)).toBeNull();
  enabled = true;
  expect(await io.patchOnce!(f.patch, f.valid, f.signal, f.change)).toBeNull();
  expect(f.writer).not.toHaveBeenCalled();
});

it.each(['summary', 'reopen'])('needs only the reader for %s on an acknowledged referral', async mode => {
  const f = setup('progress');
  const blocked = vi.fn(() => false);
  const decision = { ...f.decision, approval: mode === 'summary' ? null : f.decision.reopen, reopen: null };
  const io = createPartnerDealIO({ ...f.ports, signedDecision: () => decision,
    writer: { ...f.ports.writer!, current: blocked }, readback: { ...f.ports.readback!, current: blocked } });
  expect(await io.observe(f.signal)).toStrictEqual(f.before);
  expect(io.patchOnce).toBeUndefined();
  expect(io.readback).toBeUndefined();
  expect(blocked).not.toHaveBeenCalled();
  expect(f.trace).toEqual(['read']);
});

it.each(['changed request', 'another Deal', 'different owner', 'stale', 'changed count', 'unknown field', 'missing date',
  'non-midnight', 'unrecognized date', 'wrong field type', 'role swap', 'wrong account', 'late withdrawal', 'abort',
  'wrong key', 'wrong revision', 'extra patch field', 'mutated delta', 'wrong date', 'no approval'])(
  'stops before mutation after %s', async fault => {
    const f = setup('progress');
    const row = raw(f.before);
    if (fault === 'changed request') row.properties.vpcs_referral_request_id = 'other';
    if (fault === 'another Deal') row.id = '102';
    if (fault === 'different owner') row.properties.hubspot_owner_id = '502';
    if (fault === 'stale') row.updatedAt = f.after.updatedAt;
    if (fault === 'changed count') row.properties.vpcs_ignored_reminder_count = '1';
    if (fault === 'unknown field') Object.assign(row.properties, { arbitrary: 'value' });
    if (fault === 'missing date') Reflect.deleteProperty(row.properties, 'vpcs_next_contact_date');
    if (fault === 'non-midnight') row.properties.vpcs_next_contact_date = '2027-03-14T13:00:00Z';
    if (fault === 'unrecognized date') row.properties.vpcs_next_contact_date = '03/14/2027';
    if (fault === 'wrong field type') Object.assign(row.properties, { vpcs_ignored_reminder_count: 2 });
    if (fault === 'role swap') Object.assign(f.ports.writer!, { role: 'reader' });
    if (fault === 'wrong account') Object.assign(f.ports.readback!, { boundTarget: { ...target, account: 'other' } });
    if (fault === 'wrong key') f.patch.dealId = '102';
    if (fault === 'wrong revision') f.patch.priorUpdatedAt = f.after.updatedAt;
    if (fault === 'extra patch field') Object.assign(f.patch.properties, { dealstage: 'other' });
    if (fault === 'mutated delta') Object.assign(f.change.after, { version: 4 });
    if (fault === 'wrong date') Object.assign(f.patch.properties, { vpcs_next_contact_date: '2027-03-21' });
    if (fault === 'no approval') Object.assign(f.decision, { approval: null });
    f.reader.mockImplementationOnce(async () => {
      if (fault === 'late withdrawal') f.valid.mockReturnValue(false);
      if (fault === 'abort') f.controller.abort();
      return response(readUrl, row);
    });
    expect(await f.apply()).toBeNull();
    expect(await f.apply()).toBeNull();
    expect(f.writer).not.toHaveBeenCalled();
  });

it.each([{ role: 'lender' }, { activeAgents: ['403', '405'] }, { matchingDeals: ['101', '102'] },
  { region: 'other' }, { assignmentRevision: 'changed' }, { ownerId: '502' }, { unrelatedChanges: true },
  { dateOrigin: 'manual' }, { dateOrigin: 'protected' }, { coverage: 'partial' }])(
  'requires independent evidence before writing %#', async mismatch => {
    const f = setup();
    const facts = (await f.evidence('before', f.signal))!;
    f.evidence.mockResolvedValueOnce(Object.assign(facts, mismatch));
    expect(await f.apply()).toBeNull();
    expect(f.writer).not.toHaveBeenCalled();
  });

it.each(['lost', 'conflict', 'wrong URL', 'redirect', 'target', 'partial', 'wrong type', 'duplicate', 'old revision',
  'missing echo', 'wrong acceptance', 'bad timestamp', 'contradiction', 'cancelled'])(
  'holds without retry after %s in the PATCH response', async fault => {
    const f = setup();
    const row = raw(f.after);
    if (fault === 'old revision') row.updatedAt = f.before.updatedAt;
    if (fault === 'missing echo') Reflect.deleteProperty(row.properties, 'vpcs_next_contact_date');
    if (fault === 'wrong acceptance') row.properties.vpcs_agent_acceptance_status = 'pending';
    if (fault === 'bad timestamp') row.updatedAt = '2027-03-14';
    if (fault === 'contradiction') row.properties.hs_lastmodifieddate = f.before.updatedAt;
    f.writer.mockImplementationOnce(async () => {
      if (fault === 'lost') throw Error('interrupted');
      if (fault === 'cancelled') f.controller.abort();
      const data = fault === 'duplicate' ? JSON.stringify(row).replace('{"id":', '{"id":"102","id":') : row;
      const reply = response(fault === 'wrong URL' ? readUrl : root, data, fault === 'conflict' ? 409 : 200);
      if (fault === 'redirect') Object.defineProperty(reply.response, 'redirected', { value: true });
      if (fault === 'target') return { ...reply, target: { ...target, account: 'other' } };
      if (fault === 'partial') reply.response.headers.set('content-range', 'bytes 0-1/2');
      if (fault === 'wrong type') reply.response.headers.set('content-type', 'text/plain');
      return reply;
    });
    expect(await f.apply()).toBeNull();
    expect(await f.apply()).toBeNull();
    expect(f.writer).toHaveBeenCalledOnce();
    expect(await f.io.readback!(f.signal)).toBeNull();
  });

it.each(['other request', 'new revision', 'owner', 'time lost', 'wrong date', 'wrong assignment', 'history drift'])(
  'denies confirmation for %s despite a valid PATCH receipt', async fault => {
    const f = setup('progress');
    const row = raw(f.after);
    if (fault === 'other request') row.properties.vpcs_referral_request_id = 'another';
    if (fault === 'new revision') row.updatedAt = row.properties.hs_lastmodifieddate = '2027-03-14T16:00:01Z';
    if (fault === 'owner') row.properties.hubspot_owner_id = '502';
    if (fault === 'time lost') row.properties.vpcs_updated_by_agent_at = '2027-03-14';
    if (fault === 'wrong date') row.properties.vpcs_next_contact_date = '2027-03-16';
    expect((await f.apply())?.outcome).toBe('committed');
    if (fault === 'wrong assignment' || fault === 'history drift') {
      const facts = (await f.evidence('after', f.signal))!;
      f.evidence.mockResolvedValueOnce(Object.assign(facts, fault === 'wrong assignment' ?
        { assignmentRevision: 'other' } : { unrelatedChanges: true }));
    }
    f.readback.mockResolvedValueOnce(response(readUrl, row));
    expect(await f.io.readback!(f.signal)).toBeNull();
    expect(await f.io.observe(f.signal)).toBeNull();
    expect(await f.apply()).toBeNull();
    expect(f.writer).toHaveBeenCalledOnce();
  });
