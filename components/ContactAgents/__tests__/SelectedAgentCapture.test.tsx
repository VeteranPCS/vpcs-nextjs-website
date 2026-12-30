// @vitest-environment jsdom
import { StrictMode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { SelectedAgentCapture, type SyntheticAgentReview } from '../SelectedAgentCapture';

const post = vi.fn<typeof fetch>();
beforeEach(() => { post.mockReset(); vi.stubGlobal('fetch', post); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const display = { alias: 'sample', displayName: 'Sample Agent', state: 'CO', areaKey: 'north',
  areaName: 'North Hills', requestKey: 'example', contextKey: 'sample-directory' };
const href = '/contact-agent?form=agent&agent=sample&state=colorado&area=north-hills';
const answers = { firstName: 'Synthetic', lastName: 'Example', email: 'sample@example.invalid',
  phone: '202-555-0100', currentBase: 'Sample Base', destinationBase: 'Example City', state: 'CO',
  howDidYouHear: 'Other', tellusMore: 'Example details', additionalComments: 'Synthetic notes' };
const requestRef = '0123456789abcdef'.repeat(2);
const reserved = { status: 'reserved', requestRef };
let serial = 0;
function approved(): SyntheticAgentReview {
  return { display: { ...display }, href, synthetic: true, answers: { ...answers },
    attempt: '00000000-0000-4000-8000-' + String(++serial).padStart(12, '0') };
}
const view = (review: SyntheticAgentReview) => <StrictMode>
  <SelectedAgentCapture display={display} href={href} mode="approved-dev-test" review={review} />
</StrictMode>;
const click = () => fireEvent.click(screen.getByRole('button', { name: 'Confirm Dev Test capture' }));
const response = (status: number, data: unknown) => Response.json(data, { status });

it('posts only complete ordered answers and then only the opaque reference, once per attempt', async () => {
  const review = approved();
  post.mockResolvedValueOnce(response(201, reserved)).mockResolvedValueOnce(response(200, { status: 'verified' }));
  const { unmount, container } = render(view(review));
  expect(post).not.toHaveBeenCalled();
  expect(container.querySelector('form,a,iframe')).toBeNull();
  click();
  click();
  await screen.findByText('The server verified this Dev Test capture.');
  const options = { method: 'POST', mode: 'same-origin', credentials: 'same-origin', redirect: 'error',
    cache: 'no-store', referrerPolicy: 'origin', headers: { 'Content-Type': 'application/json' } };
  expect(post.mock.calls).toStrictEqual([
    ['/api/v1/hubspot/agent-reservations', { ...options, body: JSON.stringify([
      ['firstname', 'Synthetic'], ['lastname', 'Example'], ['email', 'sample@example.invalid'],
      ['mobilephone', '2025550100'], ['vpcs_destination_base', 'Example City'], ['vpcs_destination_state', 'co'],
      ['vpcs_customer_intake_bucket', 'chose_an_agent'], ['vpcs_current_base', 'Sample Base'],
      ['vpcs_how_heard', 'other'], ['vpcs_how_heard_details', 'Example details'],
      ['vpcs_additional_comments', 'Synthetic notes'], ['submission_attempt_id', review.attempt],
    ]) }],
    ['/api/v1/hubspot/agent-confirmations', { ...options, body: JSON.stringify({ requestRef }) }],
  ]);
  expect(container.innerHTML).not.toContain(requestRef);
  unmount();
  render(view(review));
  click();
  expect(post).toHaveBeenCalledTimes(2);
});

it('uses the local-only preview by default and holds phone-only or mismatched reviews', () => {
  const { rerender } = render(<SelectedAgentCapture display={display} href={href} />);
  fireEvent.click(screen.getByRole('button', { name: 'Check details' }));
  const review = approved();
  rerender(view({ ...review, answers: { ...answers, email: '' } }));
  click();
  expect(screen.getByText(/Phone-only capture pending/)).toBeTruthy();
  rerender(view({ ...review, display: { ...display, areaName: 'South' } }));
  expect(screen.queryByRole('button')).toBeNull();
  expect(post).not.toHaveBeenCalled();
});

it.each([{ currentBase: 'Example\nBase' }, { destinationBase: 'Boul\u200bder' }])(
  'stops invalid location before reservation %#', change => {
    render(view({ ...approved(), answers: { ...answers, ...change } }));
    click();
    expect(post).not.toHaveBeenCalled();
  });

it.each([{ status: 'reserved' }, { ...reserved, assignment: 'unexpected' }, { status: 'verified' },
  ...[requestRef.toUpperCase(), requestRef.slice(1), requestRef + '0', 'g'.repeat(32), 'opaque_example_reference_one']
    .map(value => ({ status: 'reserved', requestRef: value })),
  { status: 'reserved', requestRef: 'invalid' }])('holds ambiguous reservation %#', async result => {
  post.mockResolvedValueOnce(response(201, result));
  render(view(approved()));
  click();
  await screen.findByText(/Verification pending/);
  expect(post).toHaveBeenCalledTimes(1);
});

it.each([[202, { status: 'pending' }], [200, { status: 'accepted' }], [200, { status: 'verified', id: 'extra' }],
  [409, { status: 'verified' }]] as const)('requires exact verified server receipt %#', async (code, body) => {
  post.mockResolvedValueOnce(response(201, reserved)).mockResolvedValueOnce(response(code, body));
  render(view(approved()));
  click();
  await screen.findByText(/Verification pending/);
  click();
  expect(post).toHaveBeenCalledTimes(2);
});

it.each(['navigation', 'replacement', 'unmount'])('stops after reservation on %s', async change => {
  let finish!: (value: Response) => void;
  post.mockImplementationOnce(() => new Promise<Response>(resolve => { finish = resolve; }));
  const { rerender, unmount } = render(view(approved()));
  click();
  if (change === 'replacement') rerender(view(approved()));
  if (change === 'unmount') unmount();
  await act(async () => {
    if (change === 'navigation') window.dispatchEvent(new PopStateEvent('popstate'));
    finish(response(201, reserved));
  });
  expect(post).toHaveBeenCalledTimes(1);
});

it('does not expose transport errors or repeat an uncertain dispatch', async () => {
  post.mockRejectedValueOnce(new Error('hidden transport details'));
  render(view(approved()));
  click();
  await screen.findByText(/Verification pending/);
  click();
  expect(screen.queryByText(/hidden transport/)).toBeNull();
  expect(post).toHaveBeenCalledTimes(1);
});
