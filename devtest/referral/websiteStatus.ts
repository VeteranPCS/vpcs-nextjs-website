import 'server-only';
import { z } from 'zod';
import type { readHubSpotInitialObservation } from '@/lib/hubspot/hubspotInitialReadback';
import { exactObservation as same, matchesSelectedCustomer, verifyInitialAgentReadback,
  type CustomerExpectation, type IntakeReadbackExpectation } from '@/lib/hubspot/intakeReadback';
import { planSelectedAgentForm } from '@/lib/hubspot/selectedAgentForm';
import type { CaptureEvidence } from './boulderCaptureServer';
import { verifyCaptureReadback, type CaptureReadback } from './captureReadback';
import { compareOperatorReview, type OperatorReview } from './compareOperatorReview';

export type WebsiteStatusAdmission = Readonly<{
  host: string;
  protected: true;
  review: OperatorReview;
  reference: string;
}>;

type Scope = Readonly<{
  source: 'independent-server'; coverage: 'complete';
  target: OperatorReview['operator']['reservation']['target'];
  requestId: string; attempt: string; reference: string;
}>;
type Capture = Readonly<{
  receipt: CaptureEvidence; original: CaptureReadback;
  customer: CustomerExpectation; customerBinding: string;
  attribution: Readonly<{
    contactId: string; sourceType: 'FORM'; sourceId: string; marker: string; createdMs: number;
  }>;
}>;
type Observation = Exclude<Awaited<ReturnType<typeof readHubSpotInitialObservation>>, string>;

export type WebsiteStatusEvidence = Scope & (
  | { phase: 'pending' }
  | (Capture & { phase: 'received'; claim: 'absent'; deals: readonly [] })
  | (Capture & {
      phase: 'spent';
      // Independent join of the consumed receipt with the unique physical Deal.
      spent: Readonly<{
        requestId: string; attempt: string; reference: string;
        conversionId: string; contactId: string; dealId: string;
      }>;
      expected: IntakeReadbackExpectation;
      observed: Observation;
    })
);

export interface WebsiteStatusPort {
  // A protected session bound to one retained case on this immutable deployment.
  // Return the same immutable object until withdrawal or expiry, then null.
  current(): WebsiteStatusAdmission | null;
  // Authenticate target, original form, marker history and receipt custody separately.
  // Supply complete request-scoped reads only. Pending needs positive evidence of the
  // in-flight attempt. Return null for unavailable, ambiguous or interrupted evidence.
  read(signal: AbortSignal): Promise<WebsiteStatusEvidence | null>;
}

type Status = 'pending' | 'received' | 'verified' | 'hold';
const attemptId = z.uuidv4().lowercase();
const hostPattern = /^vpcs-nextjs-website-[a-z0-9]{5,32}-veteranpcs\.vercel\.app$/;
const endpoint = '/api/v1/hubspot/agent-status?attempt=';
const plannerFields = new Set(['firstname', 'lastname', 'email', 'mobilephone',
  'vpcs_destination_state', 'vpcs_customer_intake_bucket', 'vpcs_destination_base']);

function reply(status: Status = 'hold') {
  return Response.json({ status }, {
    status: status === 'hold' ? 409 : 200,
    headers: { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' },
  });
}

type Spent = Extract<WebsiteStatusEvidence, {phase: 'spent'}>;
type Evidence = Exclude<WebsiteStatusEvidence, Spent> | Omit<Spent, 'observed'>;

// Validate the request before the first Deal read. Recheck the same evidence
// after collection so a change of receipt or assignment invalidates the result.
export function retainedPlan(review: OperatorReview, reference: string, proof: Evidence) {
  const { record, operator, wire } = review;
  const { requestId, original: { attempt } } = record;
  const server = operator.website[3];
  const target = operator.reservation.target;
  const scope = { source: 'independent-server', coverage: 'complete', target, requestId, attempt, reference };
  if (target.environment !== 'dev-test' || !same(proof, proof)) return 'hold' as const;
  if (proof.phase === 'pending') return same(proof, { ...scope, phase: 'pending' }) ? 'pending' : 'hold';
  const { receipt, original, customer, customerBinding, attribution } = proof;
  const { conversionId, startMs, endMs } = receipt;
  if (!same(receipt, { requestId, attempt, reference, conversionId, startMs, endMs, original: record,
        ...(receipt.recovered === true ? { recovered: true } : {}) }) ||
      !same(receipt.original.callback, [...Object.entries(receipt.original.original.answers), ['submission_attempt_id', attempt]]) ||
      !Number.isSafeInteger(endMs) || original.fromMs !== startMs || endMs < startMs ||
      endMs - startMs > 30_000 || original.throughMs < endMs || original.throughMs > Date.now() ||
      conversionId === requestId || conversionId === attempt || conversionId === target.form) return 'hold';

  const checked = verifyCaptureReadback(original);
  const fields = [...wire.slice(0, -1).map(([name, value]) => ({ name, value })),
    { name: 'synthetic_join', value: reference }];
  if (checked.status !== 'verified' || checked.conversionId !== conversionId ||
      !same(original.expected, fields) || !fields.every(x => typeof x.value === 'string' && x.value)) return 'hold';
  const row = original.results.find(item => item.conversionId === conversionId);
  const { contactId } = customer;
  if (!row || (receipt.recovered && row.submittedAt > endMs) || !same(attribution, { contactId, sourceType: 'FORM', sourceId: conversionId,
        marker: reference, createdMs: row.submittedAt })) return 'hold';

  const entries = row.values.filter(item => plannerFields.has(item.name)).map(x => [x.name, x.value]);
  const { originalSelection } = JSON.parse(server.reviewed);
  const plan = planSelectedAgentForm(entries, JSON.parse(originalSelection), server.form, server.current, server.evidence);
  if (server.evidence.outcome !== 'new' || plan.kind !== 'plan' || plan.attempt !== 1 ||
      !plan.referral.area || !plan.binding.regionalOwner ||
      !matchesSelectedCustomer(plan, customer, customerBinding) ||
      JSON.parse(customerBinding).resolution !== 'verified-new-native') return 'hold';

  const captured = { ...scope, receipt, original, customer, customerBinding, attribution };
  if (proof.phase === 'received') {
    return same(proof, { ...captured, phase: 'received', claim: 'absent', deals: [] }) ? 'received' : 'hold';
  }
  const { expected } = proof;
  const { dealId, ownerByRegion, original: intent } = expected;
  const spent = { requestId, attempt, reference, conversionId, contactId, dealId };
  if (!same(proof, { ...captured, phase: 'spent', spent, expected }) ||
      !same(expected, { ...customer, dealId, original: intent, ownerByRegion }) ||
      !same(intent.target, target) || plan.binding.regionalOwner.ownerId !== ownerByRegion[intent.region] ||
      !plan.referral.agent || plan.referral.agent.id !== intent.agentId ||
      plan.referral.area.id !== intent.areaId || plan.referral.title !== intent.title ||
      !same(JSON.parse(intent.retainedBinding), plan.binding)) return 'hold';
  return plan;
}

function reconcile(review: OperatorReview, reference: string, proof: WebsiteStatusEvidence): Status {
  if (!same(proof, proof)) return 'hold';
  if (proof.phase !== 'spent') {
    const status = retainedPlan(review, reference, proof);
    return typeof status === 'string' ? status : 'hold';
  }
  const { observed, ...retained } = proof;
  const plan = retainedPlan(review, reference, retained);
  return typeof plan !== 'string' && observed.links.length === 6 &&
    verifyInitialAgentReadback(plan, retained.expected, observed) === 'verified' ? 'verified' : 'hold';
}

type SummarySelection = Readonly<{
  target: WebsiteStatusEvidence['target']; dealId: string; agentId: string; assignmentRevision: string;
}>;

// The server-only summary uses the same original, custody and readback checks.
// A browser request can select only its own status, never a partner or Deal.
async function checkedStatus(port: WebsiteStatusPort, signal: AbortSignal,
  scope: { request: Request } | { selection: SummarySelection }): Promise<Status> {
    try {
      if (signal.aborted) return 'hold';
      const { current, read } = port;
      const admitted = current.call(port);
      if (!admitted || admitted.protected !== true || !hostPattern.test(admitted.host)) return 'hold';
      const { host, review, reference } = admitted;
      const { requestId, original: { attempt, answers } } = review.record;
      if (!attemptId.safeParse(attempt).success || !attemptId.safeParse(requestId).success ||
          review.operator.reservation.target.environment !== 'dev-test' || !/^[a-f0-9]{32}$/.test(reference) ||
          [requestId, attempt, ...Object.values(answers)].some(v => v.replaceAll('-', '').toLowerCase() === reference)) return 'hold';
      if ('request' in scope) {
        const { url, headers } = scope.request;
        const origin = 'https://' + host;
        if (url !== origin + endpoint + attempt || (headers.has('host') && headers.get('host') !== host) ||
            (headers.has('origin') && headers.get('origin') !== origin)) return 'hold';
      } else if (review.admission.review.synthetic !== true ||
          !same(scope.selection.target, review.operator.reservation.target)) return 'hold';

      const snapshot = () => {
        const { directory, ...local } = review.admission.server;
        const [href, choice, callback, provider] = review.operator.website;
        const { directory: other, ...server } = provider;
        return {
          data: { local, server, href, choice, callback, record: review.record, review: review.admission.review,
            wire: review.wire, retained: review.operator.retained, action: review.operator.action,
            reservation: review.operator.reservation },
          bindings: [directory, other].flatMap(d => [d, d.snapshot, d.snapshot.confirmAgentCard, d.resolverForCard]),
        };
      };
      const start = snapshot();
      if (!same(start.data, start.data)) return 'hold';
      const saved = structuredClone(start.data);
      const fresh = () => {
        if (signal.aborted || port.current !== current || port.read !== read || current.call(port) !== admitted ||
            admitted.review !== review || admitted.protected !== true || admitted.host !== host ||
            admitted.reference !== reference) return false;
        const latest = snapshot();
        return start.bindings.every((v, i) => v === latest.bindings[i]) && same(latest.data, saved);
      };
      if (await compareOperatorReview(() => fresh() ? review : null) !== 'reviewed' || !fresh()) return 'hold';
      const proof = await read.call(port, signal);
      if (!proof || !fresh()) return 'hold';
      const result = reconcile(review, reference, proof);
      if ('selection' in scope) {
        if (result !== 'verified' || proof.phase !== 'spent') return 'hold';
        const { dealId, original: { target, agentId, assignmentRevision, city, state } } = proof.expected;
        if (city !== 'Boulder' || state !== 'CO' ||
            !same(scope.selection, { target, dealId, agentId, assignmentRevision })) return 'hold';
      }
      return fresh() ? result : 'hold';
    } catch { return 'hold'; }
}

export async function verifiedSummarySelection(port: WebsiteStatusPort, signal: AbortSignal, selection: SummarySelection) {
  return await checkedStatus(port, signal, { selection }) === 'verified';
}

export function createWebsiteStatusGet(port?: WebsiteStatusPort) {
  return async function GET(request: Request): Promise<Response> {
    try {
      const { headers, signal } = request;
      if (!port || signal.aborted || request.method !== 'GET' || request.body !== null ||
          headers.has('content-encoding') || headers.has('transfer-encoding') ||
          (headers.has('content-length') && headers.get('content-length') !== '0') ||
          (headers.has('sec-fetch-site') && headers.get('sec-fetch-site') !== 'same-origin')) return reply();
      return reply(await checkedStatus(port, signal, { request }));
    } catch {
      return reply();
    }
  };
}
