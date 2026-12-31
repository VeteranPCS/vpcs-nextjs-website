// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { BoulderRequestReview } from '../BoulderRequestReview';
import { compareWebsiteAdmission } from '@/lib/hubspot/agentAdmissionProvider';
import { createReviewReceiver, type ReviewRequest } from '../reviewReceiver';
import { fixture } from '../checks/reviewFixture';

vi.mock('server-only', () => ({}));

const card = {
  attempt: 'aaaaaaaa-0000-4000-8000-000000000001',
  href: '/contact-agent?form=agent&agent=aspen&state=colorado&area=boulder',
  display: { alias: 'aspen', displayName: 'Sam Example', state: 'CO', areaName: 'Boulder', areaKey: 'boulder',
    contextKey: 'public-region', requestKey: 'public-choice' },
};
const values = {
  firstName: 'Alex', lastName: 'Example', email: 'alex@example.test', phone: '(202) 555-0100',
  currentBase: 'North / A', destinationBase: 'Base B', howDidYouHear: 'Other',
  tellusMore: 'Résumé night', additionalComments: 'First line\nSecond line',
};
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function open(reviewAction: (request: ReviewRequest) => Promise<'pending' | 'hold'>) {
  vi.stubGlobal('fetch', vi.fn(() => { throw Error('No network'); }));
  const ui = render(<BoulderRequestReview card={card} reviewAction={reviewAction} />);
  expect(screen.queryByRole('button', { name: 'Request review' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Sam Example' }));
  const enter = (name: string, value: string) => {
    const field = ui.container.querySelector('[name="' + name + '"]');
    if (!field) throw Error('missing field');
    fireEvent.change(field, { target: { value } });
  };
  for (const [name, value] of Object.entries(values)) enter(name, value);
  return { button: screen.getByRole('button', { name: 'Request review' }), enter };
}

it('defaults to no handoff and permits only the approved area', () => {
  const ui = render(<BoulderRequestReview card={card} />);
  expect(screen.getByRole('status').textContent).toBe('Review unavailable.');
  ui.rerender(<BoulderRequestReview card={{ ...card, display: { ...card.display, areaName: 'Denver' } }}
    reviewAction={async () => 'pending'} />);
  expect(screen.getByRole('status').textContent).toBe('Review unavailable.');
});

it('preserves the actual chosen card and complete field values once, with no client confirmation or provider call', async () => {
  const delivered: ReviewRequest[] = [];
  const { button, enter } = open(async request => { delivered.push(request); return 'pending'; });
  enter('email', '');
  fireEvent.click(button);
  await screen.findByText('Use the approved fictional email.');
  expect(delivered).toHaveLength(0);
  enter('email', values.email);
  fireEvent.click(button);
  fireEvent.click(button);
  await screen.findByText(/Awaiting independent review/);
  expect(delivered).toEqual([{ ...card, answers: { ...values, state: 'CO' } }]);
  expect(fetch).not.toHaveBeenCalled();
  expect(button.hasAttribute('disabled')).toBe(true);
});

it('refuses stale navigation before the receiver', async () => {
  const receiver = vi.fn(async () => 'pending' as const);
  const { button } = open(receiver);
  window.dispatchEvent(new PopStateEvent('popstate'));
  fireEvent.click(button);
  await screen.findByText(/Review on hold/);
  expect(receiver).not.toHaveBeenCalled();
});

it('never retries a lost review or shows success', async () => {
  const receiver = vi.fn(async () => { throw Error('lost'); });
  const { button } = open(receiver);
  fireEvent.click(button);
  await screen.findByText(/Review on hold/);
  fireEvent.click(button);
  expect(receiver).toHaveBeenCalledTimes(1);
  expect(fetch).not.toHaveBeenCalled();
});

it('compares one actual chooser request and retains its original answer order through independent admission', async () => {
  const { port, server, saved, choice, answers } = fixture();
  const receive = createReviewReceiver(port);
  const sent: ReviewRequest[] = [];
  const { button } = open(request => {
    sent.push(request);
    return receive(request);
  });
  fireEvent.click(button);
  await screen.findByText(/Awaiting independent review/);
  expect(sent).toHaveLength(1);
  expect(saved).toHaveLength(1);
  const [record] = saved;
  const [browser] = sent;
  if (!record || !browser) throw Error('missing request');
  const ordered = Object.entries(browser.answers);
  expect(ordered).not.toEqual(Object.entries(answers));
  expect(record.original).toEqual(browser);
  expect(record.callback).toEqual([...ordered, ['submission_attempt_id', browser.attempt]]);
  expect(JSON.parse(record.retained).original).toEqual(ordered);
  expect(await compareWebsiteAdmission(record.retained, record.action, browser.href, choice, record.callback, server))
    .toBe('pending-profile');
  expect(fetch).not.toHaveBeenCalled();
});
