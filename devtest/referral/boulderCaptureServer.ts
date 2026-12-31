import 'server-only';
import { isDeepStrictEqual } from 'node:util';
import { createReviewReceiver, type ReviewOnlyRecord, type ReviewPort } from './reviewReceiver';
import { compareOperatorReview, type OperatorReview } from './compareOperatorReview';
import { verifyCaptureReadback } from './captureReadback';

type Field = Readonly<{ name: string; value: string }>;
type Approval = Omit<OperatorReview, 'record'> & {
  /** Non-PII one-use reference retained independently, never supplied by the browser. */
  reference: string;
};
export type CaptureEvidence = Readonly<{
  requestId: string; attempt: string; reference: string; startMs: number;
  endMs: number; conversionId: string; original: ReviewOnlyRecord;
  // A recovered observation never substitutes for a verified response or permits a Deal.
  recovered?: true;
}>;
export type CapturePort = {
  /** Bound to one independently cleared build, synthetic fixture and signed action. */
  current(): Approval | null;
  /** Persist the exact review in the approved private custody model. Consume the
   * attempt before invoking a non-idempotent transport, including on timeout. */
  claimOnce(original: ReviewOnlyRecord, fields: readonly Field[], fresh: () => boolean): Promise<boolean>;
  /** Revalidate environment, original form and suppression, and verify absence. */
  ready(fresh: () => boolean): Promise<boolean>;
  /** One anonymous native submission, with no cookies or tracking context. */
  submitOnce(fields: readonly Field[], fresh: () => boolean): Promise<{
    startMs: number; endMs: number; submissionId?: string;
  }>;
  /** Read-only reconciliation after an indeterminate response. Only a provider
   * that recorded this invocation and validated the prepared claim may opt in. */
  interrupted?(fresh: () => boolean): Promise<{ startMs: number; observedMs: number; submissionId?: string } | null>;
  /** Complete, independently authenticated original-answer read after acceptance. */
  originals(fresh: () => boolean): Promise<{ coverage: 'complete'; results: unknown[]; throughMs: number }>;
  /** Must verify the attributed Contact separately and retain the evidence before success. */
  verifyContact(evidence: CaptureEvidence, fresh: () => boolean): Promise<boolean>;
};

// Strict capture boundary. No Deal writer, workflow, delivery, Salesforce or retry port.
export function makeBoulderCapture(port: CapturePort) {
  let spent = false;
  return async (request: unknown): Promise<'accepted' | 'recovered' | 'hold'> => {
    if (spent) return 'hold';
    spent = true;
    try {
      const approved = port.current();
      if (!approved) return 'hold';
      const { reference, admission, operator, wire } = approved;
      const { attempt, answers } = admission.review;
      const { requestId } = operator.reservation;
      const snapshot = () => {
        const { directory, ...server } = approved.admission.server;
        const [href, choice, callback, provider] = approved.operator.website;
        const { directory: operatorDirectory, ...remote } = provider;
        return {
          evidence: { reference: approved.reference, review: approved.admission.review, server, href,
            choice, callback, remote, reservation: approved.operator.reservation,
            retained: approved.operator.retained, action: approved.operator.action, wire: approved.wire },
          bindings: [directory, directory.snapshot, directory.snapshot.confirmAgentCard, directory.resolverForCard,
            operatorDirectory, operatorDirectory.snapshot, operatorDirectory.snapshot.confirmAgentCard,
            operatorDirectory.resolverForCard],
        };
      };
      const { evidence, bindings } = snapshot();
      const expected = structuredClone(evidence);
      const fresh = () => {
        if (port.current() !== approved || approved.admission !== admission ||
            approved.operator !== operator || approved.wire !== wire) return false;
        const current = snapshot();
        return bindings.every((value, i) => value === current.bindings[i]) &&
          isDeepStrictEqual(expected, current.evidence);
      };
      const names = ['firstname', 'lastname', 'email', 'mobilephone', 'vpcs_destination_base',
        'vpcs_destination_state', 'vpcs_customer_intake_bucket', 'vpcs_current_base', 'vpcs_how_heard',
        'vpcs_how_heard_details', 'vpcs_additional_comments'];
      if (!/^[a-f0-9]{32}$/.test(reference) || [requestId, attempt, ...Object.values(answers)]
        .some(v => v.replaceAll('-', '').toLowerCase() === reference) ||
        !isDeepStrictEqual(wire.map(([name]) => name), [...names, 'submission_attempt_id']) ||
        !wire.every(([, value]) => typeof value === 'string' && value.length > 0) || !fresh()) return 'hold';
      const fields = Object.freeze([...wire.slice(0, -1).map(([name, value]) =>
        Object.freeze({ name, value: String(value) })), Object.freeze({ name: 'synthetic_join', value: reference })]);
      let retained: ReviewOnlyRecord | undefined;
      const verify: ReviewPort = {
        current: () => fresh() ? admission : null,
        async retainOnce(record, valid) {
          const review = { record, admission, operator, wire };
          const current = () => fresh() && valid();
          if (retained || !current() ||
              await compareOperatorReview(() => current() ? review : null) !== 'reviewed' ||
              !current() || !await port.claimOnce(record, fields, current) || !current()) return 'hold';
          retained = structuredClone(record);
          return 'retained';
        },
      };
      if (await createReviewReceiver(verify)(request) !== 'pending' || !retained || !fresh() ||
          !await port.ready(fresh) || !fresh()) return 'hold';
      let observation: Awaited<ReturnType<CapturePort['submitOnce']>>;
      let recovered = false;
      try {
        observation = await port.submitOnce(fields, fresh);
      } catch {
        if (!fresh() || !port.interrupted) return 'hold';
        const interrupted = await port.interrupted(fresh);
        if (!interrupted || !fresh()) return 'hold';
        recovered = true;
        observation = { startMs: interrupted.startMs, endMs: interrupted.observedMs,
          ...('submissionId' in interrupted ? { submissionId: interrupted.submissionId } : {}) };
      }
      const { startMs, endMs, submissionId } = observation;
      if (!fresh() || !Number.isSafeInteger(startMs) || !Number.isSafeInteger(endMs) ||
          startMs <= 0 || endMs < startMs || endMs - startMs > 30_000) return 'hold';
      const original = await port.originals(fresh);
      if (!fresh() || original.coverage !== 'complete' || original.throughMs < endMs) return 'hold';
      const result = verifyCaptureReadback({ source: 'independent-server', coverage: original.coverage,
        results: original.results, expected: fields, fromMs: startMs, throughMs: original.throughMs, submissionId });
      if (result.status !== 'verified' || !fresh()) return 'hold';
      const receipt: CaptureEvidence = { requestId, attempt, reference, startMs, endMs,
        ...(recovered ? { recovered: true as const } : {}),
        conversionId: result.conversionId, original: retained };
      if (!await port.verifyContact(receipt, fresh) || !fresh()) return 'hold';
      return recovered ? 'recovered' : 'accepted';
    } catch {
      return 'hold';
    }
  };
}
