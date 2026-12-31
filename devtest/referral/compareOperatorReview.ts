import 'server-only';
import { compareWebsiteAdmission } from '@/lib/hubspot/agentAdmissionProvider';
import { prefillConfirmedSelection } from '@/lib/hubspot/bindConfirmedSelection';
import type { DevTestReferralRuntime } from '@/lib/hubspot/devTestReferralRoutes';
import { exactObservation as same } from '@/lib/hubspot/intakeReadback';
import { prepareWebsiteAgentAnswers } from '@/lib/hubspot/websiteAgentAnswers';
import { CUSTOMER_FIELDS } from '@/lib/validation/contactForms';
import type { ReviewOnlyRecord, ReviewPort } from './reviewReceiver';

type Original = NonNullable<Awaited<ReturnType<DevTestReferralRuntime['admit']>>>;

// The server supplies the independently retained review, current eligibility and
// intended operator input. Neither the browser nor this comparison can admit one.
export type OperatorReview = Readonly<{
  record: ReviewOnlyRecord;
  admission: NonNullable<ReturnType<ReviewPort['current']>>;
  operator: Pick<Original, 'website' | 'retained' | 'action'> & {
    reservation: Pick<Original['reservation'], 'requestId' | 'target'>;
  };
  wire: readonly (readonly [string, unknown])[];
}>;

/** Read-only comparison. Supply the same authenticated snapshot until withdrawal.
 * A match grants no reservation, dispatch, confirmation or permission to retry. */
export async function compareOperatorReview(current?: () => OperatorReview | null): Promise<'reviewed' | 'hold'> {
  try {
    const source = current?.();
    if (!source || !current) return 'hold';
    const { record, admission, operator, wire } = source;
    const { review, server } = admission;
    const { original, callback, requestId, retained, action } = record;
    const { attempt, href, display, answers } = original;
    const { alias, areaName, state } = display;
    const choice = { alias, area: areaName, state };
    const [link, selected, entries, independent] = operator.website;
    const { directory, ...context } = server;
    const { directory: operatorDirectory, ...operatorContext } = independent;
    const ordered = () => [...Object.entries(record.original.answers), ['submission_attempt_id', attempt]];
    if (!same(record, { requestId, original, callback, retained, action }) ||
        !same(original, { attempt, href, display, answers }) || !same(review, { ...original, synthetic: true }) ||
        Object.keys(answers).length !== CUSTOMER_FIELDS.length ||
        !CUSTOMER_FIELDS.every(name => typeof Object.getOwnPropertyDescriptor(answers, name)?.value === 'string') ||
        areaName !== 'Boulder' || state !== 'CO' || display.areaKey !== 'boulder' ||
        server.current?.area?.city !== areaName ||
        href !== '/contact-agent?form=agent&agent=' + alias + '&state=colorado&area=boulder' ||
        attempt !== server.retainedAttempt || requestId !== server.form.requestId || requestId === attempt ||
        requestId !== operator.reservation.requestId || !same(operator.reservation.target, server.form.observed) ||
        !same(operatorContext, context) || link !== href || !same(selected, choice) ||
        !same(callback, ordered()) || !same(entries, callback) ||
        operator.retained !== retained || !same(operator.action, action) ||
        !answers.phone || !Array.isArray(wire)) return 'hold';

    const snapshot = () => {
      const { directory: activeDirectory, ...live } = admission.server;
      const [url, card, pairs, remote] = operator.website;
      const { directory: remoteDirectory, ...other } = remote;
      if (current() !== source || source.record !== record || source.admission !== admission ||
          source.operator !== operator || source.wire !== wire || activeDirectory !== directory ||
          remoteDirectory !== operatorDirectory || !same(record.callback, ordered())) return null;
      return { record, review: admission.review, live, url, card, pairs, other, wire,
        action: operator.action, retained: operator.retained, reservation: operator.reservation };
    };
    const start = snapshot();
    if (!start || !same(start, start)) return 'hold';
    const saved = structuredClone(start);
    if (await compareWebsiteAdmission(retained, action, ...operator.website) !== 'pending-profile' ||
        !same(snapshot(), saved)) return 'hold';

    const projected = await prepareWebsiteAgentAnswers(href, choice, callback, server);
    if (typeof projected === 'string' || projected.kind !== 'pending-profile' ||
        projected.retained !== retained || !same(snapshot(), saved) ||
        !same(wire, [...projected.entries, ['submission_attempt_id', attempt]])) return 'hold';
    const hints = prefillConfirmedSelection(directory, href, choice, server.reviewed, server.form, server.current);
    const observed = prefillConfirmedSelection(operatorDirectory, link, selected,
      independent.reviewed, independent.form, independent.current);
    return hints && hints.display.agent === display.displayName && same(observed, hints) && same(snapshot(), saved)
      ? 'reviewed' : 'hold';
  } catch {
    return 'hold';
  }
}
