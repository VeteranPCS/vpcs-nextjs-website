import 'server-only';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';
import { z } from 'zod';
import { firstProgressAt } from './clock';
import type { PartnerPropertyRow } from './partnerProperties';
import type { ActionApproval, PartnerActionSource } from './partnerActions';

type Binding = ActionApproval['binding'];
type Commit = PartnerActionSource['commitOnce'];
type Change = Parameters<Commit>[0];
type Private = { access: 'private'; abortSignal: AbortSignal };
type Version = { pathname: string; etag: string };

// The server supplies a pre-bound, no-retry transport. It must enforce atomic
// create-if-absent and If-Match, with no redirect, listing or public fallback.
// Only a proven miss on this exact private path may return null. Throw on
// uncertainty, incomplete responses, timeouts or any other lookup failure.
export type PartnerLedgerBlob = {
  get(pathname: string, options: Private & {
    useCache: false; headers: Record<string, string>;
  }): Promise<{
    statusCode: number; blob: Version; headers: Headers; stream: ReadableStream<Uint8Array> | null;
  } | null>;
  put(pathname: string, data: string, options: Private & {
    addRandomSuffix: false; multipart: false; contentType: 'application/json';
  } & ({ allowOverwrite: false } | { allowOverwrite: true; ifMatch: string })): Promise<Version>;
};

export type PartnerLedgerInputs = Readonly<{
  blob: PartnerLedgerBlob;
  // Both inputs are from independent server admission. Never take these from the command.
  caseDigests: readonly string[];
  selectedDigest: string;
  approved: ActionApproval;
  perform: Commit;
  readback: Commit;
  // A new session must have deliberately reopened this exact verified view.
  reopened?(binding: Binding, viewedState: Change['before']): boolean;
}>;

const sha = (v: string) => createHash('sha256').update(v, 'utf8').digest('hex');
const digest = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
const strong = (v: unknown): v is string => typeof v === 'string' && /^"[!\x23-\x7e]+"$/.test(v);
const instant = z.iso.datetime({ precision: 3 });
function requireProof(value: unknown): asserts value {
  if (!value) throw Error('Partner ledger held');
}

// The same referral always maps to one slot, even after a session or assignment change.
// Identity, role and assignment must still match the original view to use that slot.
export function partnerCaseDigest({ target, requestId, dealId }: Binding) {
  requireProof(target.environment === 'dev-test' && [target.account, requestId, dealId].every(
    id => typeof id === 'string' && id.trim() && id === id.trim()));
  return sha(JSON.stringify(['partner-v1', target.environment, target.account, requestId, dealId]));
}

export type PartnerLedgerObserverInputs = Readonly<{
  blob: Pick<PartnerLedgerBlob, 'get'>;
  caseDigests: readonly string[];
  selectedDigest: string;
  binding: Binding;
  ownerId: string;
  customerPipeline: string;
  newLeadStage: string;
  initialVersion: number;
  // Independent eligibility, suppression, current assignment and seat checks.
  current(): boolean;
  observe(signal: AbortSignal): Promise<PartnerPropertyRow | null>;
}>;

type Scope = Pick<PartnerLedgerObserverInputs, 'caseDigests' | 'selectedDigest' | 'binding'>;
function scope({ caseDigests, selectedDigest, binding }: Scope) {
  const { issuer, subject, session, target, agentId, assignmentRevision } = binding;
  requireProof(caseDigests.length >= 1 && caseDigests.length <= 3 && caseDigests.every(digest) &&
    new Set(caseDigests).size === caseDigests.length && caseDigests.includes(selectedDigest) &&
    selectedDigest === partnerCaseDigest(binding) &&
    [issuer, subject, session, target.form, target.revision, agentId, assignmentRevision].every(
      id => typeof id === 'string' && id.trim() && id === id.trim()));
  const pathname = 'partner/' + selectedDigest + '.json';
  const bindingDigest = sha(JSON.stringify([
    selectedDigest, 'agent', issuer, subject, target.form, target.revision, agentId, assignmentRevision,
  ]));
  return { pathname, bindingDigest, sessionDigest: sha(session) };
}

async function readSlot(blob: PartnerLedgerObserverInputs['blob'], pathname: string,
  signal: AbortSignal, gate: () => void) {
  gate();
  const r = await blob.get(pathname, { access: 'private', abortSignal: signal, useCache: false,
    headers: { 'Accept-Encoding': 'identity', 'Cache-Control': 'no-store' } });
  gate();
  if (r === null) return null;
  requireProof(r.statusCode === 200 && r.blob.pathname === pathname && strong(r.blob.etag) &&
    r.stream && !r.headers.has('content-range') &&
    (!r.headers.has('etag') || r.headers.get('etag') === r.blob.etag) &&
    [null, 'identity'].includes(r.headers.get('content-encoding')));
  const etag = r.blob.etag;
  const bytes = Buffer.from(await new Response(r.stream).arrayBuffer());
  gate();
  requireProof(bytes.length <= 4096 && bytes.equals(Buffer.from(bytes.toString('utf8'))));
  return { etag, text: bytes.toString('utf8') };
}

const hash = z.string().regex(/^[0-9a-f]{64}$/);
const version = z.number().int().positive().safe();
const verifiedView = z.strictObject({
  step: z.literal('verified-view'),
  reserved: z.strictObject({
    step: z.literal('pending-view'), caseDigest: hash, bindingDigest: hash, sessionDigest: hash,
    version, viewedAt: instant, firstProgressDue: instant,
  }),
  reservedETagDigest: hash,
});
const verified = z.discriminatedUnion('step', [verifiedView, z.strictObject({
  step: z.literal('verified-progress'),
  reserved: z.strictObject({
    step: z.literal('pending-progress'), previous: verifiedView, priorETagDigest: hash,
    sessionDigest: hash, version, progress: z.strictObject({
      status: z.enum(['Attempted', 'Meeting scheduled']), nextContact: z.iso.date(), updatedAt: instant,
    }),
  }),
  reservedETagDigest: hash,
})]);

function recorded(text: string | undefined, selectedDigest: string, bindingDigest: string,
  initialVersion: number): Change['before'] {
  if (text === undefined) return { version: initialVersion, viewedAt: null, unviewedSuppressed: false,
    firstProgressDue: null, progress: null };
  const item = verified.parse(JSON.parse(text));
  const view = item.step === 'verified-view' ? item.reserved : item.reserved.previous.reserved;
  const { viewedAt, firstProgressDue } = view;
  const progress = item.step === 'verified-progress' ? item.reserved.progress : null;
  requireProof(text === JSON.stringify(item) && view.caseDigest === selectedDigest &&
    view.bindingDigest === bindingDigest && view.version === initialVersion + 1 &&
    firstProgressDue === firstProgressAt(viewedAt) && (!progress ||
      (item.reserved.version === view.version + 1 && progress.updatedAt >= viewedAt)));
  return { version: item.reserved.version, viewedAt, unviewedSuppressed: true,
    firstProgressDue: progress ? null : firstProgressDue, progress };
}

// Reopen never invokes commitOnce. Require the same stable private receipt on
// both sides of the independent Deal read, including absence for the first view.
// Only the coordinator can authorize disclosure to the current session.
export function createPartnerLedgerObserver(input: PartnerLedgerObserverInputs): PartnerActionSource['observe'] {
  const { blob, current, observe, ...original } = input;
  const { get } = blob;
  const pin = structuredClone(original);
  const { binding, ownerId, customerPipeline, newLeadStage, initialVersion, selectedDigest } = pin;
  const { pathname, bindingDigest } = scope(pin);
  const { target, dealId, requestId, agentId, assignmentRevision } = binding;
  requireProof(version.safeParse(initialVersion + 2).success && version.safeParse(initialVersion).success &&
    [ownerId, customerPipeline, newLeadStage].every(id => typeof id === 'string' && id.trim() && id === id.trim()));
  return async signal => {
    try {
      const gate = () => {
        const { blob: active, current: check, observe: read, ...pins } = input;
        requireProof(!signal.aborted && active === blob && blob.get === get && check === current &&
          read === observe && same(pins, pin) && current.call(input) === true && !signal.aborted);
      };
      const slot = await readSlot(blob, pathname, signal, gate);
      const state = recorded(slot?.text, selectedDigest, bindingDigest, initialVersion);
      const { progress, viewedAt, firstProgressDue } = state;
      gate();
      const physical = await observe.call(input, signal);
      gate();
      const count = physical?.properties.vpcs_ignored_reminder_count;
      requireProof(count === null || (typeof count === 'string' &&
        (progress ? count === '0' : /^(0|[1-9][0-9]*)$/.test(count))));
      const expected: PartnerPropertyRow = {
        source: 'independent-readback', coverage: 'complete', target, id: dealId,
        updatedAt: instant.parse(physical?.updatedAt), archived: false,
        assignment: { agentId, revision: assignmentRevision, soleActiveAgent: true },
        dateOrigin: progress ? 'progress' : viewedAt ? 'first-view' : 'unused-synthetic-blank',
        properties: {
          vpcs_referral_request_id: requestId, hubspot_owner_id: ownerId,
          pipeline: customerPipeline, dealstage: newLeadStage,
          vpcs_agent_acceptance_status: viewedAt ? 'accepted' : 'pending',
          vpcs_next_contact_date: progress?.nextContact ?? firstProgressDue?.slice(0, 10) ?? null,
          vpcs_updated_by_agent_at: progress?.updatedAt ?? null, vpcs_ignored_reminder_count: count,
        },
      };
      requireProof(same(physical, expected) && same(slot, await readSlot(blob, pathname, signal, gate)));
      gate();
      requireProof(same(physical, expected));
      return { source: 'independent-readback', coverage: 'complete', eligible: true,
        binding: structuredClone(binding), state };
    } catch { return null; }
  };
}

export function createPartnerLedger(input: PartnerLedgerInputs): Pick<PartnerActionSource, 'commitOnce'> {
  const { blob, selectedDigest, perform, readback, reopened } = input;
  const { get, put } = blob;
  const cases = [...input.caseDigests];
  const approved = structuredClone(input.approved);
  const { binding, command } = approved;
  const { pathname, bindingDigest, sessionDigest } = scope({ caseDigests: cases, selectedDigest, binding });
  requireProof(approved.approved === true && approved.scope === 'single-synthetic-agent-action' &&
    perform !== readback && [get, put, perform, readback].every(fn => typeof fn === 'function'));
  let consumed = false;

  const commitOnce: Commit = async (inputChange, current, signal) => {
    if (consumed) return 'hold';
    consumed = true;
    let open = true;
    try {
      const change = structuredClone(inputChange);
      const { before, after } = change;
      let needReopen = false;
      const live = () => {
        try {
          return open && !signal.aborted && input.blob === blob && blob.get === get && blob.put === put &&
            input.perform === perform && input.readback === readback && input.reopened === reopened &&
            input.selectedDigest === selectedDigest && same(input.caseDigests, cases) &&
            same(input.approved, approved) && same(inputChange, change) && current() === true &&
            (!needReopen || reopened?.(structuredClone(binding), structuredClone(before)) === true) &&
            !signal.aborted;
        } catch { return false; }
      };
      const gate = () => requireProof(live());
      const access = { access: 'private', abortSignal: signal } as const;

      async function read() {
        const value = await readSlot(blob, pathname, signal, gate);
        requireProof(value);
        return value;
      }

      async function write(value: object, prior?: string) {
        gate();
        const text = JSON.stringify(value);
        const result = await put.call(blob, pathname, text, { ...access, addRandomSuffix: false,
          multipart: false, contentType: 'application/json',
          ...(prior === undefined ? { allowOverwrite: false as const } :
            { allowOverwrite: true as const, ifMatch: prior }) });
        gate();
        requireProof(result.pathname === pathname && strong(result.etag) && result.etag !== prior);
        const etag = result.etag;
        const confirmed = await read();
        requireProof(confirmed.etag === etag && confirmed.text === text);
        return etag;
      }

      requireProof(same(change.approval, approved) && Number.isSafeInteger(before.version) &&
        before.version >= 1 && command.version === before.version &&
        Number.isSafeInteger(after.version) && after.version === before.version + 1);
      const viewed = command.action === 'view' ? after : before;
      const viewedAt = instant.parse(viewed.viewedAt);
      const firstProgressDue = firstProgressAt(viewedAt);
      requireProof(same(viewed, { version: viewed.version, viewedAt, unviewedSuppressed: true,
        firstProgressDue, progress: null }));
      const view = (actor: string) => ({ step: 'pending-view', caseDigest: selectedDigest,
        bindingDigest, sessionDigest: actor, version: viewed.version, viewedAt, firstProgressDue });
      let pending: object;
      let priorETag: string | undefined;
      if (command.action === 'view') {
        requireProof(same(before, { version: before.version, viewedAt: null, unviewedSuppressed: false,
          firstProgressDue: null, progress: null }));
        pending = view(sessionDigest);
      } else {
        requireProof(command.action === 'progress' && after.progress &&
          (command.status === 'Attempted' || command.status === 'Meeting scheduled'));
        const updatedAt = instant.parse(after.progress.updatedAt);
        const nextContact = z.iso.date().parse(command.nextContact);
        const progress = { status: command.status, nextContact, updatedAt };
        requireProof(updatedAt >= viewedAt && same(after, { ...before, version: after.version,
          firstProgressDue: null, progress }));
        const prior = await read();
        const previous = JSON.parse(prior.text);
        const actor = previous?.reserved?.sessionDigest;
        const tag = previous?.reservedETagDigest;
        requireProof(digest(actor) && digest(tag) &&
          prior.text === JSON.stringify({ step: 'verified-view', reserved: view(actor), reservedETagDigest: tag }));
        needReopen = actor !== sessionDigest;
        priorETag = prior.etag;
        pending = { step: 'pending-progress', previous, priorETagDigest: sha(prior.etag),
          sessionDigest, version: after.version, progress };
      }

      // Only the creator of this exact pending version may call either port or
      // complete it. No separate invocation can resume an uncertain reservation.
      const reservedETag = await write(pending, priorETag);
      for (const action of [perform, readback]) {
        gate();
        const copy = structuredClone(change);
        // A checked action cannot regain authority or outlive its own callback.
        let inScope = true;
        const valid = () => {
          if (inScope && (!live() || !same(change, copy))) inScope = false;
          return inScope;
        };
        try {
          requireProof(await action(copy, valid, signal) === 'committed' && valid());
        } finally {
          inScope = false;
        }
      }
      await write({ step: command.action === 'view' ? 'verified-view' : 'verified-progress',
        reserved: pending, reservedETagDigest: sha(reservedETag) }, reservedETag);
      gate();
      return 'committed';
    } catch {
      return 'hold';
    } finally {
      open = false;
    }
  };
  return Object.freeze({ commitOnce });
}
