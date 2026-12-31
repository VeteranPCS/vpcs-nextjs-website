import 'server-only';
import { z } from 'zod';
import { claimSelectedAgent, type AcceptedSubmission, type SelectedAgentClaim,
  type SelectedAgentClaimStore } from '@/lib/hubspot/claimSelectedAgent';
import { exactObservation as same, matchesSelectedCustomer, type CustomerExpectation } from '@/lib/hubspot/intakeReadback';
import { buildSelectedAgentDealCreate } from '@/lib/hubspot/selectedAgentDealCreate';
import { planSelectedAgentForm } from '@/lib/hubspot/selectedAgentForm';
import type { CaptureEvidence } from './boulderCaptureServer';
import { verifyCaptureReadback, type CaptureReadback } from './captureReadback';
import { compareOperatorReview, type OperatorReview } from './compareOperatorReview';

type Build = Parameters<typeof buildSelectedAgentDealCreate>;
type Command = Exclude<ReturnType<typeof buildSelectedAgentDealCreate>, 'hold'>;

// Independent private observations, never assembled from the browser response.
// Settlement fences earlier Deal operations. An empty search alone cannot establish it.
export type CaptureSettlement = Readonly<{
  source: 'independent-server'; coverage: 'complete'; status: 'settled-no-effect';
  target: Build[6]['lifecycle']['target']; requestId: string; attempt: string; reference: string;
  startMs: number; endMs: number; throughMs: number; submittedAt: number;
  byRequest: readonly [{ requestId: string; conversionId: string }];
  byConversion: readonly [{ requestId: string; conversionId: string }];
  originalSelection: string; customerBinding: string; role: 'customer';
  claim: 'absent'; requestDeals: readonly []; customerDeals: readonly []; pendingWriters: readonly [];
}>;

export type CaptureContinuation = Readonly<{
  review: OperatorReview;
  proof: Readonly<{
    receipt: CaptureEvidence; original: CaptureReadback; settlement: CaptureSettlement;
    accepted: AcceptedSubmission; customer: CustomerExpectation; configured: Build[6]; verified: Build[7];
  }>;
}>;

export type CaptureContinuationPort = {
  // Same authenticated, independently authorized case while current, null on withdrawal.
  current(): CaptureContinuation | null;
  claims: SelectedAgentClaimStore;
  // Inspect only the winning invocation. Never grant on a prior claim or read.
  grant(winner: SelectedAgentClaim): Build[2] | null;
  // Caller must check current and atomically consume the grant before dispatch.
  // An acknowledgment here is not independent Deal or relationship verification.
  handoff(winner: SelectedAgentClaim, command: Command, current: () => boolean): Promise<void>;
};

/** One initial Deal handoff for a settled capture. No browser input, native submit,
 * reservation, recovery retry or default writer. Existing claims require reconciliation. */
export function createCaptureContinuation(port?: CaptureContinuationPort) {
  let spent = false;
  return async (): Promise<'handed-off' | 'hold'> => {
    if (spent || !port) return 'hold';
    spent = true;
    try {
      const { current, claims, grant, handoff } = port;
      const source = current.call(port);
      if (!source || typeof grant !== 'function' || typeof handoff !== 'function') return 'hold';
      const { review, proof } = source;
      const { createIfAbsent } = claims;
      const { receipt, original, settlement, accepted, customer, configured, verified } = proof;
      const { requestId, attempt, reference, conversionId, startMs, endMs } = receipt;
      const { record, operator, wire, admission } = review;
      const server = operator.website[3];
      const { form, current: assignment, reviewed } = server;
      const target = form.observed;
      const { originalSelection } = JSON.parse(reviewed);
      const directories = () => [admission.server.directory, server.directory].flatMap(directory =>
        [directory, directory.snapshot, directory.snapshot.confirmAgentCard, directory.resolverForCard]);
      const bindings = directories();
      const projection = () => {
        const { directory: _local, ...browser } = review.admission.server;
        const [href, choice, callback, { directory: _remote, ...independent }] = operator.website;
        return { proof, record: review.record, wire: review.wire, review: review.admission.review,
          browser, href, choice, callback, independent, action: operator.action,
          retained: operator.retained, reservation: operator.reservation };
      };
      const initial = projection();
      if (!same(initial, initial)) return 'hold';
      const frozen = structuredClone(initial);
      const fresh = () => current.call(port) === source && source.review === review && source.proof === proof &&
        review.operator === operator && review.admission === admission && operator.website[3] === server &&
        directories().every((entry, i) => entry === bindings[i]) &&
        same(receipt.original.callback, [...Object.entries(receipt.original.original.answers), ['submission_attempt_id', attempt]]) &&
        port.current === current && port.claims === claims && claims.createIfAbsent === createIfAbsent &&
        port.grant === grant && port.handoff === handoff && same(projection(), frozen);
      if (!fresh() || !assignment || target.environment !== 'dev-test' || !z.uuidv4().safeParse(requestId).success ||
          conversionId === requestId || conversionId === attempt ||
          !same(receipt, { requestId: record.requestId, attempt: record.original.attempt, reference, conversionId,
            startMs, endMs, original: record, ...(receipt.recovered === true ? { recovered: true } : {}) }) ||
          !Number.isSafeInteger(endMs) || original.fromMs !== startMs || endMs < startMs ||
          endMs - startMs > 30_000 || original.throughMs < endMs ||
          await compareOperatorReview(() => fresh() ? review : null) !== 'reviewed' || !fresh()) return 'hold';

      const expected = [...wire.slice(0, -1).map(([name, value]) => ({ name, value })),
        { name: 'synthetic_join', value: reference }];
      const result = verifyCaptureReadback(original);
      if (result.status !== 'verified' || result.conversionId !== conversionId ||
          !same(original.expected, expected) || !expected.every(x => typeof x.value === 'string' && x.value) ||
          [requestId, attempt, ...Object.values(record.original.answers)].some(value =>
            value.replaceAll('-', '').toLowerCase() === reference)) return 'hold';
      const row = original.results.find(item => item.conversionId === conversionId);
      const pair = { requestId, conversionId };
      if (!row || !same(settlement, {
        source: 'independent-server', coverage: 'complete', status: 'settled-no-effect',
        target, requestId, attempt, reference, startMs, endMs, throughMs: original.throughMs,
        submittedAt: row.submittedAt, byRequest: [pair], byConversion: [pair], originalSelection,
        customerBinding: accepted.customerBinding, role: 'customer', claim: 'absent',
        requestDeals: [], customerDeals: [], pendingWriters: [],
      }) || JSON.parse(accepted.customerBinding).resolution !== 'verified-new-native') return 'hold';

      // Use only the actual original's planner subset after all twelve fields match.
      const fields = row.values.filter(({ name }) => ['firstname', 'lastname', 'email', 'mobilephone',
        'vpcs_destination_state', 'vpcs_customer_intake_bucket', 'vpcs_destination_base'].includes(name))
        .map(({ name, value }) => [name, value]);
      const args = [fields, JSON.parse(originalSelection), form, assignment, server.evidence] as const;
      const plan = planSelectedAgentForm(...args);
      const links = configured.relationships;
      if (server.evidence.outcome !== 'new' || plan.kind !== 'plan' || plan.attempt !== 1 ||
          !same(accepted.binding, plan.binding) || accepted.originalSelection !== originalSelection ||
          !matchesSelectedCustomer(plan, customer, accepted.customerBinding) || !same(configured, verified) ||
          configured.uniqueDealProperty !== 'vpcs_referral_request_id' || !same(configured.lifecycle.target, target) ||
          !same(links.target, target) || links.requestId !== requestId || links.customerId !== customer.contactId ||
          links.agentId !== plan.referral.agent?.id || links.areaId !== plan.referral.area?.id || !fresh()) return 'hold';

      let winner: SelectedAgentClaim | undefined;
      const proposal = await claimSelectedAgent({
        async createIfAbsent(id, claim) {
          if (!fresh() || id !== requestId) return { status: 'uncertain' };
          const result = await createIfAbsent.call(claims, id, claim);
          if (result.status === 'created') winner = claim;
          return result;
        },
      }, 5000, accepted, customer, ...args);
      if (!winner || proposal === 'hold' || !fresh()) return 'hold';
      const authority = grant.call(port, winner);
      if (!authority || !fresh()) return 'hold';
      const command = buildSelectedAgentDealCreate(proposal, winner.holderId, authority, winner, customer,
        { originalSelection, current: assignment, accepted }, configured, verified);
      if (command === 'hold' || !fresh()) return 'hold';
      await handoff.call(port, winner, command, fresh);
      return fresh() ? 'handed-off' : 'hold';
    } catch {
      return 'hold';
    }
  };
}
