import 'server-only';
import { z } from 'zod';
import type { SyntheticAgentReview } from '@/components/ContactAgents/SelectedAgentCapture';
import { prefillConfirmedSelection } from '@/lib/hubspot/bindConfirmedSelection';
import { exactObservation } from '@/lib/hubspot/intakeReadback';
import { prepareWebsiteAgentAnswers } from '@/lib/hubspot/websiteAgentAnswers';
import { CUSTOMER_FIELDS } from '@/lib/validation/contactForms';

export type ReviewCard = Pick<SyntheticAgentReview, 'attempt' | 'href' | 'display'>;
export type ReviewRequest = ReviewCard & Pick<SyntheticAgentReview, 'answers'>;
export type ReviewResult = 'pending' | 'hold';
type Server = Parameters<typeof prepareWebsiteAgentAnswers>[3];

export type ReviewOnlyRecord = Readonly<{
  requestId: string;
  original: ReviewRequest;
  // Preserve the full ordered website callback and normalized action for independent comparison.
  callback: readonly (readonly [string, string])[];
  retained: string;
  action: Record<string, string>;
}>;

export type ReviewPort = {
  // Request-local, independently authenticated protected session and exact synthetic fixture.
  // Return the same immutable admission while current, null on withdrawal or expiry.
  current(): { review: SyntheticAgentReview; server: Server } | null;
  // Atomically check current and retain at most once per request AND attempt across instances.
  // Review only. Never reserve a request, contact a provider or grant dispatch.
  retainOnce(record: ReviewOnlyRecord, current: () => boolean): Promise<'retained' | 'hold'>;
};

/** Private boundary for a single attempt. No route, default admission, persistence or retry. */
export function createReviewReceiver(port?: ReviewPort) {
  let used = false;
  return async (input: unknown): Promise<ReviewResult> => {
    if (!port || used) return 'hold';
    used = true;
    try {
      const { current, retainOnce } = port;
      const admitted = current.call(port);
      if (!admitted) return 'hold';
      const { review, server } = admitted;
      const { attempt, href, display, answers } = review;
      const { directory, ...evidence } = server;
      const { alias, areaName, state } = display;
      const { requestId } = server.form;
      const choice = { alias, area: areaName, state };
      if (review.synthetic !== true || attempt !== server.retainedAttempt ||
          !z.uuidv4().lowercase().safeParse(attempt).success || attempt === requestId ||
          areaName !== 'Boulder' || state !== 'CO' || server.current?.area?.city !== areaName ||
          href !== '/contact-agent?form=agent&agent=' + alias + '&state=colorado&area=boulder' ||
          !exactObservation(input, { attempt, href, display, answers }) ||
          Object.keys(answers).length !== CUSTOMER_FIELDS.length ||
          !CUSTOMER_FIELDS.every(key => typeof Object.getOwnPropertyDescriptor(answers, key)?.value === 'string') ||
          (answers.tellusMore && answers.howDidYouHear !== 'Other')) return 'hold';
      // Exact comparison above verifies the supplied fields. Keep the visitor's original
      // entry order, including optional blanks, independently of the fixture's key order.
      const original = structuredClone(input as ReviewRequest);
      const expected = structuredClone(evidence);
      const valid = () => {
        const { directory: latest, ...rest } = server;
        return port.current === current && port.retainOnce === retainOnce && current.call(port) === admitted &&
          admitted.server === server && latest === directory && exactObservation(rest, expected) &&
          exactObservation(admitted.review, { ...original, synthetic: true }) && exactObservation(input, original);
      };
      const hints = prefillConfirmedSelection(directory, href, choice, server.reviewed, server.form, server.current);
      if (!valid() || hints?.display.agent !== display.displayName) return 'hold';
      const callback = Object.entries({ ...original.answers, submission_attempt_id: attempt });
      const prepared = await prepareWebsiteAgentAnswers(href, choice, callback, server);
      if (typeof prepared === 'string' || prepared.kind !== 'pending-profile' || !valid()) return 'hold';
      const { retained } = prepared;
      const action = { ...JSON.parse(retained).answers, submission_attempt_id: attempt };
      const result = await retainOnce.call(port, { requestId, original, callback, retained, action }, valid);
      return result === 'retained' && valid() ? 'pending' : 'hold';
    } catch {
      return 'hold';
    }
  };
}
