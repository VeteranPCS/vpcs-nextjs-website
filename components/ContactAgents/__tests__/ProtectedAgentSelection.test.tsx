// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ProtectedAgentSelection, type OperatorPin } from '../ProtectedAgentSelection';

vi.mock('server-only', () => ({}));
const post = vi.fn<typeof fetch>();
beforeEach(() => { post.mockReset(); vi.stubGlobal('fetch', post); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function fixture() {
  const agent = { alias: 'sample', displayName: 'Example Agent' };
  const areas = ['Boulder', 'Denver', 'Pueblo'].map(name => ({ name, key: name.toLowerCase(), state: 'CO' }));
  const projection = { agent, areas, reviewedPortrait: {
    alias: agent.alias, path: '/directory/reviewed-portrait.webp', verified: true,
  } } as const;
  const attempt = '00000000-0000-4000-8000-000000000471';
  const review = {
    synthetic: true, attempt, href: '/contact-agent?form=agent&agent=sample&state=colorado&area=boulder',
    display: { ...agent, areaName: 'Boulder', areaKey: 'boulder', state: 'CO', contextKey: 'example', requestKey: 'review' },
    answers: { firstName: 'Sample', lastName: 'Example', email: 'sample@example.invalid', phone: '',
      currentBase: 'Example Base', destinationBase: 'Boulder', state: 'CO', howDidYouHear: 'Other',
      tellusMore: 'Synthetic source', additionalComments: 'Synthetic notes' },
  } as const;
  const pin: OperatorPin = JSON.parse(JSON.stringify({ hostedGate: 'approved-dev-test', operatorVerified: true,
    wire: 'reserved-requestRef-verified', attempt, projection, review }));
  return { projection, runtime: { review, readPin: () => pin }, pin };
}

const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const confirm = 'Confirm Dev Test capture';
const noCapture = () => expect(screen.queryByRole('button', { name: confirm })).toBeNull();

it('keeps static and gate failures local without disclosing the approved answers', () => {
  const { projection, runtime, pin } = fixture();
  const { rerender } = render(<ProtectedAgentSelection projection={projection} />);
  click('Boulder, CO');
  click('Example Agent');
  click('Check details');
  for (const invalid of [null, { ...pin, hostedGate: 'closed' }, { ...pin, operatorVerified: false },
    { ...pin, wire: 'unknown' }, { ...pin, attempt: 'other' }, { ...pin, review: { ...pin.review,
      answers: { ...pin.review.answers, additionalComments: 'Different' } } }]) {
    rerender(<ProtectedAgentSelection projection={projection}
      runtime={{ ...runtime, readPin: () => invalid as OperatorPin | null }} />);
    noCapture();
    expect(screen.queryByDisplayValue('sample@example.invalid')).toBeNull();
  }
  expect(post).not.toHaveBeenCalled();
});

it('holds inconsistent agent, area, link and photo even if the supplied pin repeats the error', () => {
  const { projection, runtime, pin } = fixture();
  const { rerender } = render(<ProtectedAgentSelection projection={projection} />);
  for (const review of [
    { ...pin.review, display: { ...pin.review.display, alias: 'another' } },
    { ...pin.review, display: { ...pin.review.display, areaKey: 'denver' } },
    { ...pin.review, href: pin.review.href.replace('boulder', 'denver') },
    { ...pin.review, answers: { ...pin.review.answers, email: '' } },
  ]) {
    rerender(<ProtectedAgentSelection projection={projection} runtime={{ review, readPin: () => ({ ...pin, review }) }} />);
    expect(screen.getByText('Submission unavailable')).toBeTruthy();
  }
  rerender(<ProtectedAgentSelection projection={{ ...projection, reviewedPortrait: undefined }} runtime={runtime} />);
  expect(screen.getByText('Submission unavailable')).toBeTruthy();
  expect(post).not.toHaveBeenCalled();
});

it('keeps rejected fields out of client props before rendering either mode', () => {
  const { projection, runtime } = fixture();
  const unexpected = { internal: 'synthetic-private' };
  for (const invalid of [
    { ...projection, ...unexpected },
    { ...projection, agent: { ...projection.agent, ...unexpected } },
    { ...projection, areas: projection.areas.map(area => ({ ...area, ...unexpected })) },
    { ...projection, reviewedPortrait: { ...projection.reviewedPortrait, ...unexpected } },
  ]) {
    for (const input of [{ projection: invalid }, { projection: invalid, runtime }]) {
      const result = ProtectedAgentSelection(input);
      expect(JSON.stringify(result.props)).not.toContain('synthetic-private');
      expect(result.type).toBe('p');
    }
  }
  const fallback = ProtectedAgentSelection({ projection, runtime: { ...runtime, readPin: () => null } });
  expect(fallback.props).toStrictEqual({ ...projection, temporaryPortrait: undefined, intakeMode: 'synthetic' });
  expect(fallback.props.agent).not.toBe(projection.agent);
  expect(fallback.props.areas).not.toBe(projection.areas);
});

it.each([
  { email: 'Example@Example.invalid' }, { email: ' sample@example.invalid' },
  { currentBase: ' Example Base' }, { destinationBase: 'Boulder ' }, { destinationBase: '   ' },
  { currentBase: 'Example\nBase' }, { destinationBase: 'Boul\nder' },
  { currentBase: 'Example\u200bBase' }, { destinationBase: 'Boul\u200bder' },
])('holds noncanonical answers even when pinned %#', change => {
  const { projection, pin } = fixture();
  const review = { ...pin.review, answers: { ...pin.review.answers, ...change } };
  render(<ProtectedAgentSelection projection={projection} runtime={{ review, readPin: () => ({ ...pin, review }) }} />);
  click('Boulder, CO');
  click('Example Agent');
  noCapture();
  expect(screen.getByText('Submission unavailable')).toBeTruthy();
  expect(post).not.toHaveBeenCalled();
});

it('requires fresh explicit area and agent selection, then uses the reservation and confirmation client once', async () => {
  const { projection, runtime } = fixture();
  const requestRef = '0123456789abcdef'.repeat(2);
  post.mockResolvedValueOnce(Response.json({ status: 'reserved', requestRef }, { status: 201 }))
    .mockResolvedValueOnce(Response.json({ status: 'verified' }));
  const { rerender } = render(<ProtectedAgentSelection projection={projection} runtime={runtime} />);
  click('Boulder, CO');
  noCapture();
  click('Example Agent');
  expect(screen.getByDisplayValue('sample@example.invalid')).toBeTruthy();
  click('Denver, CO');
  click('Example Agent');
  click('Check details');
  noCapture();
  click('Boulder, CO');
  noCapture();
  click('Example Agent');
  rerender(<ProtectedAgentSelection projection={projection} runtime={{ ...runtime, readPin: () => null }} />);
  noCapture();
  rerender(<ProtectedAgentSelection projection={projection} runtime={runtime} />);
  noCapture();
  click('Boulder, CO');
  click('Example Agent');
  expect(post).not.toHaveBeenCalled();
  click(confirm);
  click(confirm);
  await screen.findByText('The server verified this Dev Test capture.');
  expect(post.mock.calls.map(([url]) => url)).toEqual(['/api/v1/hubspot/agent-reservations', '/api/v1/hubspot/agent-confirmations']);
  const body = JSON.parse(String(post.mock.calls[0]?.[1]?.body));
  expect(body).toContainEqual(['submission_attempt_id', runtime.review.attempt]);
  expect(body).toContainEqual(['vpcs_destination_base', 'Boulder']);
  expect(post.mock.calls[1]?.[1]?.body).toBe(JSON.stringify({ requestRef }));
});
