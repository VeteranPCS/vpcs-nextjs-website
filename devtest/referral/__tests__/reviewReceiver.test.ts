import { expect, it, vi } from 'vitest';
import { compareWebsiteAdmission } from '@/lib/hubspot/agentAdmissionProvider';
import { createReviewReceiver } from '../reviewReceiver';

import { fixture } from '../checks/reviewFixture';

vi.mock('server-only', () => ({}));

it('hands off one original, ready for the existing independent admission comparison only', async () => {
  const { port, saved, input, server, choice } = fixture();
  const receive = createReviewReceiver(port);
  expect(await Promise.all([receive(input), receive(input)])).toEqual(['pending', 'hold']);
  expect(await createReviewReceiver(port)(input)).toBe('hold');
  expect(saved).toHaveLength(1);
  const [record] = saved;
  if (!record) throw Error('missing handoff');
  expect(record.original).toEqual(input);
  expect(record.original.answers).not.toBe(input.answers);
  expect(JSON.parse(record.retained).reviewed).toBe(server.reviewed);
  expect(record.action.phone).toBe('2025550100');
  expect(await compareWebsiteAdmission(record.retained, record.action, input.href, choice, record.callback, server))
    .toBe('pending-profile');
});

it.each(['attempt', 'display', 'href', 'context', 'extra', 'answers', 'authority', 'assignment', 'invalid-email',
  'invalid-location', 'other-state', 'phone-only', 'non-boulder', 'unknown-field', 'name'])('holds %s', async reason => {
  const { port, saved, input, answers, display, server } = fixture();
  if (reason === 'attempt') input.attempt = 'bbbbbbbb-0000-4000-8000-000000000001';
  if (reason === 'display') input.display.alias = 'elm';
  if (reason === 'href') input.href += '&area=other';
  if (reason === 'context') input.display.contextKey = 'changed';
  if (reason === 'extra') Object.assign(input, { grant: true });
  if (reason === 'answers') input.answers.firstName = 'Changed';
  if (reason === 'authority') port.current = () => null;
  if (reason === 'assignment') Object.assign(server.current.assignment, { status: 'ineligible' });
  if (reason === 'invalid-email') answers.email = input.answers.email = 'bad';
  if (reason === 'invalid-location') answers.destinationBase = input.answers.destinationBase = '';
  if (reason === 'other-state') answers.state = input.answers.state = 'UT';
  if (reason === 'phone-only') answers.email = input.answers.email = '';
  if (reason === 'non-boulder') display.areaName = input.display.areaName = 'Denver';
  if (reason === 'name') display.displayName = input.display.displayName = 'Another Agent';
  if (reason === 'unknown-field') Object.assign(input.answers, { owner: 'override' });
  expect(await createReviewReceiver(port)(input)).toBe('hold');
  expect(saved).toHaveLength(0);
});

it('refuses disconnected, withdrawn and changed input during validation', async () => {
  const { port, input, saved } = fixture();
  expect(await createReviewReceiver()(input)).toBe('hold');
  const submitted = createReviewReceiver(port)(input);
  input.answers.destinationBase = 'changed';
  expect(await submitted).toBe('hold');
  const another = fixture();
  const pending = createReviewReceiver(another.port)(another.input);
  another.port.current = () => null;
  expect(await pending).toBe('hold');
  expect([...saved, ...another.saved]).toHaveLength(0);
});

it('keeps a lost review response spent without making a follow-up call', async () => {
  const { port, input, saved } = fixture();
  port.retainOnce = async record => { saved.push(record); throw Error('lost'); };
  const submit = createReviewReceiver(port);
  expect(await submit(input)).toBe('hold');
  expect(await submit(input)).toBe('hold');
  expect(saved).toHaveLength(1);
});
