import 'server-only';
import { z } from 'zod';
import { exactObservation as same } from '@/lib/hubspot/intakeReadback';
import type { SignedInSummarySource } from './signedInSummary';
import type { PartnerAccess, PartnerHttp } from './partnerHttp';
import type { Command, PartnerPort } from './contract';
import { createPartnerActions, type ActionApproval, type PartnerActionSource } from './partnerActions';
import { createPartnerResume } from './partnerResume';
import { createPartnerLedger, createPartnerLedgerObserver, partnerCaseDigest, type PartnerLedgerBlob } from './partnerLedger';
import { partnerPropertyDiff, verifyPartnerProperties, type PartnerPropertyCommitment, type PartnerPropertyChange,
  type PartnerPropertyPin, type PartnerPropertyRow } from './partnerProperties';

export type PartnerDecision = Omit<PartnerPropertyPin, 'approval'> & Readonly<{
  host: string;
  binding: ActionApproval['binding'];
  initialVersion: number;
  approval: ActionApproval | null;
  reopen: ActionApproval | null;
}>;
export type PartnerPatch = Readonly<{
  dealId: string;
  priorUpdatedAt: string;
  properties: PartnerPropertyCommitment['properties'];
}>;

type Physical = (signal: AbortSignal) => Promise<PartnerPropertyRow | null>;
export type PartnerProviderInputs = Readonly<{
  // Clerk and the assignment crosswalk are independently authenticated server
  // observations. The signed action is never evidence of a current login.
  source: SignedInSummarySource;
  businessDate(at: string): string;
  // The verifier checks signature, expiry, exact environment, containment and
  // revocation. Return null on withdrawal. No request data goes into this port.
  signedDecision(): PartnerDecision | null;
  blob: Pick<PartnerLedgerBlob, 'get'> & Partial<Pick<PartnerLedgerBlob, 'put'>>;
  observe: Physical;
  // Only the selected case's one-use transport may apply this sparse change.
  // Check current and the expected revision immediately at dispatch. No retry.
  patchOnce?(patch: PartnerPatch, current: () => boolean, signal: AbortSignal, change: PartnerPropertyChange):
    Promise<(PartnerPatch & { outcome: 'committed'; updatedAt: string }) | null>;
  readback?: Physical;
}>;
export type PartnerAdmit = (request: Request) => PartnerProviderInputs | null | Promise<PartnerProviderInputs | null>;

const instant = z.iso.datetime({ precision: 3 });
const version = z.number().int().positive().safe();
const cases = z.array(z.strictObject({ requestId: z.uuidv4().lowercase(),
  dealId: z.string().regex(/^[1-9]\d{0,127}$/), active: z.boolean() })).min(1).max(3);
const denied = Object.freeze({ kind: 'unavailable' } as const);

function bind(input: PartnerProviderInputs, request: Request, command: Readonly<Command> | null): PartnerAccess | null {
  const { source, signedDecision, businessDate, blob, observe, patchOnce, readback } = input;
  const { login, crosswalk, assignment, status, now } = source;
  const { current: admission, read } = status;
  const { get, put } = blob;
  const { signal } = request;
  const decision = structuredClone(signedDecision.call(input));
  const who = structuredClone(login.call(source));
  const gate = admission.call(status);
  if (!decision || !who || !gate || signal.aborted || !gate.protected ||
      gate.host !== decision.host || new URL(request.url).origin !== 'https://' + decision.host) return null;
  const { host, binding, initialVersion, approval, reopen, ...pins } = decision;
  const { issuer, subject, session, requestId, dealId, target, agentId, assignmentRevision } = binding;
  const { ownerId, customerPipeline, newLeadStage, priorUpdatedAt, synthetic } = pins;
  const selected = cases.parse(synthetic).filter(row => row.active);
  if (!same(selected, [{ requestId, dealId, active: true }]) ||
      new Set(synthetic.map(x => x.requestId)).size !== synthetic.length ||
      new Set(synthetic.map(x => x.dealId)).size !== synthetic.length ||
      !version.safeParse(initialVersion).success || !instant.safeParse(priorUpdatedAt).success ||
      !instant.safeParse(who.expiresAt).success ||
      !same(who, { verified: true, environment: 'isolated-test', issuer, subject, session, expiresAt: who.expiresAt })) return null;
  const expected = (action: Command) => ({ scope: 'single-synthetic-agent-action', approved: true, binding, command: action });
  if (!same(approval, command ? expected(command) : null) ||
      !same(reopen, command?.action === 'progress' ? expected({ action: 'view', version: initialVersion + 1 }) : null)) return null;

  const grant = { target, dealId, agentId, assignmentRevision, subject: 'fictional-agent-user',
    session, scope: 'synthetic-summary-only', approved: true, role: 'agent' };
  const assigned = { target, revision: assignmentRevision, dealId, agents: [agentId],
    active: true, open: true, confirmed: true, service: 'agent' };
  let closed = false;
  function current(): boolean {
    if (closed || signal.aborted) return false;
    try {
      const at = now.call(source);
      if (instant.safeParse(at).success && at < who!.expiresAt &&
          input.source === source && input.signedDecision === signedDecision && input.businessDate === businessDate &&
          input.blob === blob && blob.get === get && blob.put === put &&
          input.observe === observe && input.patchOnce === patchOnce && input.readback === readback &&
          source.login === login && source.now === now && source.assignment === assignment && source.crosswalk === crosswalk &&
          source.status === status && status.current === admission && status.read === read &&
          admission.call(status) === gate && gate!.protected === true && gate!.host === host &&
          gate!.review.record.requestId === requestId && same(gate!.review.operator.reservation.target, target) &&
          same(login.call(source), who) && same(crosswalk.call(source), [{ issuer, subject, grant }]) &&
          same(assignment.call(source), assigned) && same(signedDecision.call(input), decision) && !signal.aborted) return true;
    } catch { /* fail closed */ }
    closed = true;
    return false;
  }
  if (!current()) return null;
  const selectedDigest = partnerCaseDigest(binding);
  const caseDigests = synthetic.map(({ requestId, dealId }) => partnerCaseDigest({ ...binding, requestId, dealId }));
  const scope = { selectedDigest, caseDigests, blob };
  let observed: PartnerPropertyRow | null = null;
  let verified: PartnerPropertyRow | null = null;
  const ledger = { ...scope, binding, ownerId, customerPipeline, newLeadStage, initialVersion, current,
    async observe(s: AbortSignal) {
      if (s !== signal || !current()) return null;
      const row = await observe.call(input, s);
      if (!row || !current() || (verified ? !same(row, verified) : row.updatedAt !== priorUpdatedAt)) return null;
      observed = structuredClone(row);
      return row;
    } };

  let spent = false;
  const commitOnce: PartnerActionSource['commitOnce'] = async (change, allowed, s) => {
    if (spent || !approval || !observed || !put || !patchOnce || !readback || observe === readback ||
        s !== signal || !current() || !allowed() || !same(change.approval, approval)) return 'hold';
    spent = true;
    const approved = { ...pins, approval };
    const before = observed;
    const properties = partnerPropertyDiff(change, approved, before);
    if (properties === 'hold') return 'hold';
    const patch = Object.freeze({ dealId, priorUpdatedAt, properties });
    let commitment: PartnerPropertyCommitment | null = null;
    const writer = createPartnerLedger({
      ...scope, approved: approval, blob: { get: get.bind(blob), put: put.bind(blob) },
      async perform(delta, valid, cancellation) {
        if (!valid() || !same(await observe.call(input, cancellation), before) || !valid()) return 'hold';
        const receipt = await patchOnce.call(input, patch, valid, cancellation, delta);
        if (!receipt || !valid() || !same(receipt, { ...patch, outcome: 'committed', updatedAt: receipt.updatedAt })) return 'hold';
        commitment = { outcome: 'committed', change: delta, priorUpdatedAt, updatedAt: receipt.updatedAt, properties };
        return 'committed';
      },
      async readback(delta, valid, cancellation) {
        if (!valid()) return 'hold';
        const after = await readback.call(input, cancellation);
        if (!after || !valid() || verifyPartnerProperties(delta, approved, before, commitment, after) !== 'verified') return 'hold';
        verified = structuredClone(after);
        return 'committed';
      },
    });
    return writer.commitOnce(change, () => current() && allowed(), s);
  };

  const actions = {
    login: () => login.call(source), crosswalk: () => crosswalk.call(source),
    assignment: () => assignment.call(source), now: () => now.call(source),
    status: { current: () => current() ? gate : null, async read(s: AbortSignal) {
      if (s !== signal || !current()) return null;
      const initial = await read.call(status, s);
      return current() && initial?.phase === 'spent' && initial.observed.deals.length === 1 &&
        initial.observed.deals[0]?.owner === ownerId ? initial : null;
    } },
    approval: () => current() ? approval : null, commitOnce,
    businessDate: (at: string) => businessDate.call(input, at),
  };
  const coordinator = command?.action === 'progress'
    ? createPartnerResume({ source: actions, ledger, reopen: () => current() ? reopen : null }, signal)
    : createPartnerActions({ ...actions, observe: createPartnerLedgerObserver(ledger) }, signal);
  let used = false;
  const port: PartnerPort = {
    async summary() {
      if (used || command || !current()) return denied;
      used = true;
      const result = await coordinator.summary();
      return current() ? result : denied;
    },
    async submit(value) {
      if (used || !command || !same(value, command) || !current()) return denied;
      used = true;
      const result = await coordinator.submit(value);
      return current() ? result : denied;
    },
  };
  return Object.freeze({ port: Object.freeze(port), current });
}

// Supply this function only to createPartnerHttp on the approved private host.
// The server admits one request. Neither the command nor identity comes from
// query parameters, and admit never receives the parsed action as authority.
export function createPartnerProvider(admit: PartnerAdmit): PartnerHttp['authorize'] {
  return async (request, command) => {
    try {
      if (request.signal.aborted) return null;
      const input = await admit(request);
      return input && !request.signal.aborted ? bind(input, request, command) : null;
    } catch { return null; }
  };
}
