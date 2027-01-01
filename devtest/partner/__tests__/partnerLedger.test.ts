import { expect, it, vi } from 'vitest';
import { createPartnerLedger, createPartnerLedgerObserver, partnerCaseDigest, type PartnerLedgerBlob, type PartnerLedgerInputs } from '../partnerLedger';

vi.mock('server-only', () => ({}));
type Change = Parameters<PartnerLedgerInputs['perform']>[0];
const binding = {
  target: { account: 'sandbox-example', environment: 'dev-test', form: 'synthetic-form', revision: 'form-revision' },
  issuer: 'fictional-issuer', subject: 'fictional-agent-user', session: 'fictional-session',
  requestId: 'fictional-request', agentId: 'fictional-agent', dealId: 'fictional-deal',
  assignmentRevision: 'assignment-one',
} as const;
const before = { version: 1, viewedAt: null, unviewedSuppressed: false, firstProgressDue: null, progress: null };
const viewed = { version: 2, viewedAt: '2027-01-04T20:00:00.000Z', unviewedSuppressed: true,
  firstProgressDue: '2027-01-05T15:00:00.000Z', progress: null };
const view: Change = { approval: { scope: 'single-synthetic-agent-action', approved: true, binding,
  command: { action: 'view', version: 1 } }, before, after: viewed };
const update = { status: 'Attempted', nextContact: '2027-01-07' } as const;
const progress: Change = { approval: { ...view.approval, command: { action: 'progress', version: 2, ...update } },
  before: viewed, after: { ...viewed, version: 3, firstProgressDue: null,
    progress: { ...update, updatedAt: '2027-01-04T21:00:00.000Z' } } };
const selectedDigest = partnerCaseDigest(binding);
const caseDigests = [selectedDigest, 'b'.repeat(64), 'c'.repeat(64)];

function fixture() {
  const controller = new AbortController();
  let text = '', etag = '', version = 0, active = true;
  const trace: string[] = [];
  const get = vi.fn<PartnerLedgerBlob['get']>(async path => {
    trace.push('get');
    return text ? { statusCode: 200, headers: new Headers({ etag }),
      blob: { pathname: path, etag }, stream: new Response(text).body } : null;
  });
  const put = vi.fn<PartnerLedgerBlob['put']>(async (pathname, data, options) => {
    trace.push('put');
    if (options.allowOverwrite ? !text || etag !== options.ifMatch : !!text) throw Error('collision');
    text = data;
    etag = '"e' + ++version + '"';
    return { pathname, etag };
  });
  const perform = vi.fn<PartnerLedgerInputs['perform']>(async () => { trace.push('perform'); return 'committed'; });
  const readback = vi.fn<PartnerLedgerInputs['readback']>(async () => { trace.push('readback'); return 'committed'; });
  const options = (change: Change): PartnerLedgerInputs => ({
    blob: { get, put }, selectedDigest, caseDigests, approved: change.approval, perform, readback,
  });
  function open(change: Change, overrides: Partial<PartnerLedgerInputs> = {}) {
    const { commitOnce } = createPartnerLedger({ ...options(change), ...overrides });
    return () => commitOnce(change, () => active, controller.signal);
  }
  return { options, open, get, put, perform, readback, trace, controller, withdraw() { active = false; },
    bytes: () => text, replace(data: string) { text = data; etag = '"e' + ++version + '"'; } };
}

it('reserves once, reads back before each action, and keeps the prior view under one private version chain', async () => {
  const f = fixture();
  const first = f.open(view);
  expect(await first()).toBe('committed');
  expect(await first()).toBe('hold');
  expect(f.trace).toEqual(['put','get','perform','readback','put','get']);
  const initial = f.bytes();
  expect(JSON.parse(initial).step).toBe('verified-view');
  expect(f.perform.mock.calls[0]![1]()).toBe(false);
  expect(await f.open(progress)()).toBe('committed');
  expect(f.trace.slice(6)).toEqual(['get','put','get','perform','readback','put','get']);
  expect(f.put.mock.calls.map(([, , opts]) => opts.allowOverwrite ? opts.ifMatch : null))
    .toEqual([null, '"e1"', '"e2"', '"e3"']);
  for (const [path, options] of f.get.mock.calls) {
    expect(path).toBe('partner/' + selectedDigest + '.json');
    expect(options).toEqual({ access: 'private', useCache: false, abortSignal: f.controller.signal,
      headers: { 'Accept-Encoding': 'identity', 'Cache-Control': 'no-store' } });
  }
  for (const [path, value, options] of f.put.mock.calls) {
    expect(path).toBe('partner/' + selectedDigest + '.json');
    expect(options).toMatchObject({ access: 'private', abortSignal: f.controller.signal,
      multipart: false, addRandomSuffix: false, contentType: 'application/json' });
    expect(value).not.toMatch(/fictional|sandbox-example|synthetic-form|assignment-one/);
    for (const raw of ['"e1"', '"e2"', '"e3"']) expect(value).not.toContain(JSON.stringify(raw));
  }
  const item = JSON.parse(f.bytes());
  expect(item.step).toBe('verified-progress');
  expect(JSON.stringify(item.reserved.previous)).toBe(initial);
  expect(item.reserved.progress).toEqual(progress.after.progress);
  expect(await f.open(progress)()).toBe('hold');
  expect(f.put).toHaveBeenCalledTimes(4);
  expect(f.perform).toHaveBeenCalledTimes(2);
});

it.each(['view','progress'])('admits only one %s across competing workers', async action => {
  const f = fixture();
  if (action === 'progress') expect(await f.open(view)()).toBe('committed');
  const change = action === 'progress' ? progress : view;
  const one = f.open(change), two = f.open(change);
  const results = await Promise.all([one(), two(), one()]);
  expect(results.sort()).toEqual(['committed','hold','hold']);
  expect(f.perform).toHaveBeenCalledTimes(action === 'progress' ? 2 : 1);
  expect(f.readback).toHaveBeenCalledTimes(action === 'progress' ? 2 : 1);
});

it.each(['lost reservation','weak etag','wrong path','partial','wrong bytes','changed version','aborted','revoked',
  'provider held','readback held','readback threw','concurrent revision','lost completion','missing completion read'])(
  'never repeats or adopts uncertain storage after %s', async fault => {
    const f = fixture();
    const originalPut = f.put.getMockImplementation()!;
    const originalGet = f.get.getMockImplementation()!;
    if (fault === 'lost reservation' || fault === 'weak etag' || fault === 'wrong path') {
      f.put.mockImplementationOnce(async (...args) => {
        const put = await originalPut(...args);
        if (fault === 'lost reservation') throw Error('No reply');
        return fault === 'weak etag' ? { ...put, etag: 'W/"weak"' } : { ...put, pathname: 'other' };
      });
    }
    if (fault === 'lost completion') f.put.mockImplementationOnce(originalPut).mockImplementationOnce(async (...args) => {
      await originalPut(...args);
      throw Error('No reply');
    });
    if (fault === 'missing completion read') f.get.mockImplementationOnce(originalGet).mockResolvedValueOnce(null);
    if (['aborted','revoked','partial','wrong bytes','changed version'].includes(fault)) {
      f.get.mockImplementationOnce(async (...args) => {
        const r = (await originalGet(...args))!;
        if (fault === 'partial') r.headers.set('content-range', 'bytes 0-1/4');
        if (fault === 'aborted') f.controller.abort();
        if (fault === 'revoked') f.withdraw();
        if (fault === 'wrong bytes') return { ...r, stream: new Response(f.bytes() + ' ').body };
        if (fault === 'changed version') r.blob.etag = '"stale"';
        return r;
      });
    }
    if (fault === 'provider held') f.perform.mockResolvedValueOnce('hold');
    if (fault === 'readback held') f.readback.mockResolvedValueOnce('hold');
    if (fault === 'readback threw') f.readback.mockRejectedValueOnce(Error('No observation'));
    if (fault === 'concurrent revision') f.readback.mockImplementationOnce(async () => {
      f.replace(f.bytes());
      return 'committed';
    });
    const call = f.open(view);
    expect(await call()).toBe('hold');
    const puts = f.put.mock.calls.length;
    expect(await call()).toBe('hold');
    expect(f.put).toHaveBeenCalledTimes(puts);
    const late = ['provider held','readback held','readback threw','concurrent revision',
      'lost completion','missing completion read'].includes(fault);
    expect(f.perform).toHaveBeenCalledTimes(late ? 1 : 0);
    if (!['lost completion','missing completion read'].includes(fault)) {
      expect(JSON.parse(f.bytes()).step).toBe('pending-view');
      expect(await f.open(progress)()).toBe('hold');
      expect(f.put).toHaveBeenCalledTimes(puts);
    }
  });

it('ends writer authority before independent review and never restores a withdrawn permit', async () => {
  const f = fixture();
  const results: boolean[] = [];
  f.readback.mockImplementationOnce(async (_, current) => {
    results.push(f.perform.mock.calls[0]![1](), current());
    return 'committed';
  });
  expect(await f.open(view)()).toBe('committed');
  expect(results).toEqual([false, true]);
  let valid = true;
  f.perform.mockImplementationOnce(async (_, current) => {
    valid = false;
    results.push(current());
    valid = true;
    results.push(current());
    return 'committed';
  });
  const next = createPartnerLedger(f.options(progress));
  expect(await next.commitOnce(progress, () => valid, f.controller.signal)).toBe('hold');
  expect(results.slice(2)).toEqual([false, false]);
  expect(JSON.parse(f.bytes()).step).toBe('pending-progress');
  expect(f.readback).toHaveBeenCalledTimes(1);
});

it('retains a pending progress and never repeats an uncertain action', async () => {
  const f = fixture();
  expect(await f.open(view)()).toBe('committed');
  const previous = f.bytes();
  f.perform.mockRejectedValueOnce(Error('Lost provider response'));
  expect(await f.open(progress)()).toBe('hold');
  const pending = f.bytes();
  expect(JSON.stringify(JSON.parse(pending).previous)).toBe(previous);
  expect(await f.open(progress)()).toBe('hold');
  expect(f.bytes()).toBe(pending);
  expect(f.perform).toHaveBeenCalledTimes(2);
  expect(f.readback).toHaveBeenCalledTimes(1);
});

it('requires the approved principal and assignment even when an explicit reopen was independently verified', async () => {
  const f = fixture();
  expect(await f.open(view)()).toBe('committed');
  const initial = f.bytes();
  const next: Change = { ...progress, approval: { ...progress.approval, binding: { ...binding, session:'new-session' } } };
  const reopened = vi.fn(() => true);
  for (const part of ['issuer', 'subject', 'agentId', 'assignmentRevision'] as const) {
    const changed = { ...next, approval: { ...next.approval, binding: { ...next.approval.binding, [part]: 'other' } } };
    expect(await f.open(changed, { reopened })()).toBe('hold');
  }
  expect(await f.open(next)()).toBe('hold');
  expect(reopened).not.toHaveBeenCalled();
  expect(f.bytes()).toBe(initial);
  expect(await f.open(next, { reopened })()).toBe('committed');
  expect(reopened).toHaveBeenCalledWith(next.approval.binding, viewed);
  expect(JSON.stringify(JSON.parse(f.bytes()).reserved.previous)).toBe(initial);
});

it('refuses an unapproved case, additional paths, mismatched state and extra untrusted fields', async () => {
  const f = fixture();
  for (const list of [[], caseDigests.slice(1), [selectedDigest, selectedDigest], [...caseDigests, 'd'.repeat(64)]]) {
    expect(() => f.open(view, { caseDigests: list })).toThrow();
  }
  expect(() => f.open(view, { selectedDigest: caseDigests[1] })).toThrow();
  expect(() => f.open(view, { readback: f.perform })).toThrow();
  expect(await f.open(view, { approved: progress.approval })()).toBe('hold');
  expect(await f.open({ ...view, after: { ...view.after, firstProgressDue: null } })()).toBe('hold');
  expect(await f.open({ ...view, after: Object.assign({}, view.after, { name: 'not stored' }) })()).toBe('hold');
  expect(f.put).not.toHaveBeenCalled();
});

type Observer = Parameters<typeof createPartnerLedgerObserver>[0];
type Physical = NonNullable<Awaited<ReturnType<Observer['observe']>>>;
function physical(state: Change['before']): Physical {
  return {
    source: 'independent-readback', coverage: 'complete', target: binding.target, id: binding.dealId,
    updatedAt: '2027-01-04T21:00:01.000Z', archived: false,
    assignment: { agentId: binding.agentId, revision: binding.assignmentRevision, soleActiveAgent: true },
    dateOrigin: state.progress ? 'progress' : state.viewedAt ? 'first-view' : 'unused-synthetic-blank',
    properties: {
      vpcs_referral_request_id: binding.requestId, hubspot_owner_id: '42001',
      pipeline: 'customer', dealstage: 'new-lead',
      vpcs_agent_acceptance_status: state.viewedAt ? 'accepted' : 'pending',
      vpcs_next_contact_date: state.progress?.nextContact ?? state.firstProgressDue?.slice(0, 10) ?? null,
      vpcs_updated_by_agent_at: state.progress?.updatedAt ?? null,
      vpcs_ignored_reminder_count: state.progress ? '0' : '2',
    },
  };
}

const later = { ...binding, session: 'another-session' };
function observer(f: ReturnType<typeof fixture>, row: Physical, override: Partial<Observer> = {}) {
  const inspect = createPartnerLedgerObserver({
    blob: { get: f.get }, selectedDigest, caseDigests, binding: later, initialVersion: 1,
    ownerId: '42001', customerPipeline: 'customer', newLeadStage: 'new-lead',
    current: () => true, observe: async () => row, ...override,
  });
  return inspect(f.controller.signal);
}

it('reconstructs each version only from a stable private slot and the corresponding physical state', async () => {
  const f = fixture();
  for (const state of [before, viewed, progress.after]) {
    if (state === viewed) expect(await f.open(view)()).toBe('committed');
    if (state === progress.after) expect(await f.open(progress)()).toBe('committed');
    for (const candidate of [before, viewed, progress.after]) {
      const result = await observer(f, physical(candidate));
      expect(result).toStrictEqual(state === candidate ? {
        source: 'independent-readback', coverage: 'complete', eligible: true, binding: later, state,
      } : null);
    }
  }
  expect(f.put).toHaveBeenCalledTimes(4);
  expect(f.perform).toHaveBeenCalledTimes(2);
});

it.each([view, progress])('denies a new session after a physical action with an unverified ledger', async change => {
  const f = fixture();
  if (change.before.viewedAt) expect(await f.open(view)()).toBe('committed');
  f.readback.mockResolvedValueOnce('hold');
  expect(await f.open(change)()).toBe('hold');
  expect(JSON.parse(f.bytes()).step).toBe('pending-' + change.approval.command.action);
  const old = f.bytes();
  expect(await observer(f, physical(change.after))).toBeNull();
  expect(await observer(f, physical(change.before))).toBeNull();
  expect(f.bytes()).toBe(old);
});

it('requires confirmed absence, no concurrent reservation, and a current gate for the initial view', async () => {
  const f = fixture();
  f.get.mockRejectedValueOnce(Error('uncertain'));
  expect(await observer(f, physical(before))).toBeNull();
  expect(await observer(f, physical(before), { observe: async () => {
    f.replace('concurrently reserved');
    return physical(before);
  } })).toBeNull();
  expect(f.put).not.toHaveBeenCalled();
});

it('checks selected user and assignment, current gate, stable private bytes and ETag on reopen', async () => {
  const f = fixture();
  expect(await f.open(view)()).toBe('committed');
  const row = physical(viewed);
  for (const part of ['issuer','subject','agentId','assignmentRevision'] as const) {
    expect(await observer(f, row, { binding: { ...later, [part]: 'other' } })).toBeNull();
  }
  expect(await observer(f, row, { initialVersion: 2 })).toBeNull();
  expect(await observer(f, row, { observe: async () => { f.replace(f.bytes()); return row; } })).toBeNull();
  let active = true;
  expect(await observer(f, row, { current: () => active, observe: async () => {
    active = false;
    return row;
  } })).toBeNull();
  expect(await observer(f, row, { observe: async () => { f.controller.abort(); return row; } })).toBeNull();
});

it('denies wrong physical identity, routing, dates and incomplete or stale progress receipts', async () => {
  const f = fixture();
  expect(await f.open(view)()).toBe('committed');
  expect(await f.open(progress)()).toBe('committed');
  const p = physical(progress.after);
  for (const bad of [
    { id: 'other' }, { dateOrigin: 'manual' as const }, { assignment: { ...p.assignment, revision: 'other' } },
    ...['vpcs_referral_request_id','hubspot_owner_id','pipeline','dealstage','vpcs_next_contact_date',
      'vpcs_updated_by_agent_at','vpcs_ignored_reminder_count'].map(key => ({ properties: { ...p.properties, [key]: '1' } })),
  ]) {
    expect(await observer(f, { ...p, ...bad })).toBeNull();
  }
  const old = f.bytes();
  for (const corrupt of [old + ' ', old.replace('verified-view', 'pending-view'),
    old.replace(selectedDigest, 'c'.repeat(64)), old.replace('2027-01-05', '2027-01-06'),
    old.replace('"version":3', '"version":4'), old.replace('Attempted', 'Unapproved')]) {
    expect(corrupt).not.toBe(old);
    f.replace(corrupt);
    expect(await observer(f, p)).toBeNull();
  }
});
