import { expect, it, vi } from 'vitest';
import { prepareWebsiteAgentAnswers } from '@/lib/hubspot/websiteAgentAnswers';
import { fixture } from '../checks/reviewFixture';
import { compareOperatorReview, type OperatorReview } from '../compareOperatorReview';
import { createReviewReceiver } from '../reviewReceiver';

vi.mock('server-only', () => ({}));

// Use the existing example twice so operator inputs do not come from the receiver.
async function handoff() {
  const browser = fixture();
  const { server, choice, input } = fixture();
  const { attempt, href, answers } = input;
  // Match the chooser's order, which differs from the admission's object order.
  const fields = ({ firstName, lastName, email, phone, currentBase, state, destinationBase,
    howDidYouHear, tellusMore, additionalComments }: typeof answers) =>
    ({ firstName, lastName, email, phone, currentBase, state, destinationBase,
      howDidYouHear, tellusMore, additionalComments });
  const callback = Object.entries({ ...fields(answers), submission_attempt_id: attempt });
  const website: OperatorReview['operator']['website'] = [href, choice, callback, server];
  const prepared = await prepareWebsiteAgentAnswers(...website);
  if (typeof prepared === 'string' || prepared.kind !== 'pending-profile') throw Error('No operator input');
  const operator = {
    website, retained: prepared.retained,
    action: { ...JSON.parse(prepared.retained).answers, submission_attempt_id: attempt },
    reservation: { requestId: server.form.requestId, target: server.form.observed },
  };
  const wire = Object.entries({
    firstname: answers.firstName, lastname: answers.lastName, email: answers.email,
    mobilephone: answers.phone.replace(/\D/g, ''), vpcs_destination_base: answers.destinationBase,
    vpcs_destination_state: answers.state.toLowerCase(), vpcs_customer_intake_bucket: server.form.bucket,
    vpcs_current_base: answers.currentBase, vpcs_how_heard: answers.howDidYouHear.toLowerCase(),
    vpcs_how_heard_details: answers.tellusMore, vpcs_additional_comments: answers.additionalComments,
    submission_attempt_id: attempt,
  });
  const receive = createReviewReceiver(browser.port);
  const submitted = { ...browser.input, answers: fields(browser.input.answers) };
  expect(await receive(submitted)).toBe('pending');
  const [record] = browser.saved;
  const admission = browser.port.current();
  if (!record || !admission) throw Error('No retained review');
  return { record, admission, operator, wire } satisfies OperatorReview;
}

it('compares the full ordered review to a separately prepared operator input without dispatch', async () => {
  const source = await handoff();
  const before = structuredClone(source.record);
  expect(source.record.callback).not.toEqual(source.wire);
  expect(Object.keys(source.record.original.answers)).not.toEqual(Object.keys(source.admission.review.answers));
  expect(await compareOperatorReview(() => source)).toBe('reviewed');
  expect(source.record).toEqual(before);
});

it.each(['request', 'target', 'attempt', 'card', 'directory', 'assignment', 'eligibility', 'action', 'retained',
  'callback order', 'answer order', 'wire order', 'wire field', 'raw callback'])('holds a changed %s', async reason => {
  const source = await handoff();
  const { operator, record, wire } = source;
  const [, , , server] = operator.website;
  if (reason === 'request') Object.assign(operator.reservation, { requestId: record.original.attempt });
  if (reason === 'target') Object.assign(operator.reservation, { target: { ...server.form.observed, revision: 'other' } });
  if (reason === 'attempt') Object.assign(record.original, { attempt: record.requestId });
  if (reason === 'card') Object.assign(record.original.display, { requestKey: 'changed' });
  if (reason === 'directory') {
    const { snapshot } = server.directory;
    const { confirmAgentCard } = snapshot;
    snapshot.confirmAgentCard = (...args) => ({ ...confirmAgentCard(...args), displayName: 'Changed' });
  }
  if (reason === 'assignment') Object.assign(server.current?.assignment ?? {}, { revision: 'changed' });
  if (reason === 'eligibility') {
    Object.assign(server.current?.assignment ?? {}, { status: 'ineligible' });
    Object.assign(source.admission.server.current?.assignment ?? {}, { status: 'ineligible' });
  }
  if (reason === 'action') operator.action.phone = '';
  if (reason === 'retained') operator.retained += ' ';
  if (reason === 'callback order') operator.website[2] = [...record.callback].reverse();
  if (reason === 'answer order') Object.assign(record.original, {
    answers: Object.fromEntries(Object.entries(record.original.answers).reverse()),
  });
  if (reason === 'wire order') wire.reverse();
  if (reason === 'wire field') wire.pop();
  if (reason === 'raw callback') wire.splice(0, wire.length, ...record.callback.map(([k, v]): [string, string] => [k, v]));
  expect(await compareOperatorReview(() => source)).toBe('hold');
});

it('holds without an independent comparison or on withdrawal or a late change', async () => {
  expect(await compareOperatorReview()).toBe('hold');
  expect(await compareOperatorReview(() => null)).toBe('hold');
  const source = await handoff();
  let current = true;
  const pending = compareOperatorReview(() => current ? source : null);
  current = false;
  expect(await pending).toBe('hold');
  const changed = compareOperatorReview(() => source);
  source.wire.pop();
  expect(await changed).toBe('hold');
});
