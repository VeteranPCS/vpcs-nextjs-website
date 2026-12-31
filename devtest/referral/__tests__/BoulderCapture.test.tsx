// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { BoulderCaptureProps } from '../BoulderCapture';
import type { ReviewRequest } from '../reviewReceiver';
import { fixture } from '../checks/reviewFixture';

type Capture = NonNullable<BoulderCaptureProps['onCapture']>;
let BoulderCapture: typeof import('../BoulderCapture')['BoulderCapture'];
beforeEach(async () => {
  // Isolate the in-document attempt guard without changing the approved example.
  vi.resetModules();
  ({ BoulderCapture } = await import('../BoulderCapture'));
  vi.stubGlobal('fetch', vi.fn(() => { throw Error('No network'); }));
});
afterEach(() => {
  cleanup();
  expect(fetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

function open(onCapture: Capture) {
  const { input: { answers, ...card } } = fixture();
  const ui = render(<BoulderCapture card={card} onCapture={onCapture} />);
  expect(screen.queryByRole('button', { name: 'Submit test request' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: card.display.displayName }));
  const enter = (key: string, value: string) => {
    const control = ui.container.querySelector('[name="' + key + '"]');
    if (!control) throw Error('Missing control');
    fireEvent.change(control, { target: { value } });
  };
  for (const [key, value] of Object.entries(answers)) if (key !== 'state') enter(key, value);
  const button = screen.getByRole('button', { name: 'Submit test request' }) as HTMLButtonElement;
  return { ui, enter, card, answers, button };
}

it('requires an injected receiver and the exact server-supplied Boulder card', () => {
  const { input: { display, href, attempt } } = fixture();
  const card = { display, href, attempt };
  const ui = render(<BoulderCapture card={card} />);
  const send = vi.fn();
  expect(screen.queryByRole('button')).toBeNull();
  expect(screen.queryByRole('img')).toBeNull();
  for (const bad of [{ ...card, attempt: '' }, { ...card, href: href + '&area=other' },
    { ...card, display: { ...display, alias: 'other' } },
    { ...card, display: { ...display, requestKey: '' } },
    { ...card, display: { ...display, areaKey: 'other' } }]) {
    ui.rerender(<BoulderCapture card={bad} onCapture={send} />);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByRole('img')).toBeNull();
  }
  expect(send).not.toHaveBeenCalled();
});

it('displays the pinned local portrait without selecting or submitting the agent', () => {
  const { input: { display, href, attempt } } = fixture();
  const send = vi.fn();
  render(<BoulderCapture card={{ display, href, attempt }} onCapture={send} />);
  const portrait = screen.getByRole('img', { name: display.displayName });
  expect(portrait.getAttribute('src')).toBe('/directory/reviewed-portrait.webp');
  expect(portrait.hasAttribute('srcset')).toBe(false);
  const choice = screen.getByRole('button', { name: display.displayName });
  expect(choice.getAttribute('aria-pressed')).toBe('false');
  expect(screen.queryByRole('button', { name: 'Submit test request' })).toBeNull();
  fireEvent.click(choice);
  expect(choice.getAttribute('aria-pressed')).toBe('true');
  expect(screen.getByRole('img')).toBe(portrait);
  expect(screen.getByRole('button', { name: 'Submit test request' })).toBeTruthy();
  expect(send).not.toHaveBeenCalled();
});

it('hands off the original selection and complete ordered answers exactly once and reports only capture', async () => {
  const reply = Promise.withResolvers<'accepted'>();
  const send = vi.fn((_request: ReviewRequest) => reply.promise);
  const { button, card, answers } = open(send);
  fireEvent.click(button);
  fireEvent.click(button);
  await screen.findByText('Submitting the test request…');
  expect(button.disabled).toBe(true);
  expect(send).toHaveBeenCalledTimes(1);
  const request = send.mock.calls[0]?.[0];
  expect(request).toEqual({ ...card, answers });
  expect(Object.keys(request!)).toEqual(['attempt', 'href', 'display', 'answers']);
  expect(Object.keys(request!.answers)).toEqual(['firstName', 'lastName', 'email', 'phone', 'currentBase',
    'state', 'destinationBase', 'howDidYouHear', 'tellusMore', 'additionalComments']);
  expect(screen.queryByText(/request accepted/i)).toBeNull();
  await act(async () => reply.resolve('accepted'));
  expect(screen.getByRole('status').textContent).toContain('Test request accepted.');
  expect(screen.queryByText(/Deal|referral verified/i)).toBeNull();
  fireEvent.click(button);
  expect(send).toHaveBeenCalledTimes(1);
});

it('reports the server recovery separately and never offers another submission', async () => {
  const send = vi.fn(async () => 'recovered' as const);
  const { button, ui, card } = open(send);
  fireEvent.click(button);
  await screen.findByText('HubSpot received this request. Do not submit again. Deal verification is pending.');
  expect(button.disabled).toBe(true);
  fireEvent.click(button);
  ui.unmount();
  render(<BoulderCapture card={structuredClone(card)} onCapture={send} />);
  fireEvent.click(screen.getByRole('button', { name: card.display.displayName }));
  const again = screen.getByRole('button', { name: 'Submit test request' }) as HTMLButtonElement;
  expect(again.disabled).toBe(true);
  fireEvent.click(again);
  expect(send).toHaveBeenCalledTimes(1);
});

it('allows local corrections before capture and retains empty optional answers', async () => {
  const send = vi.fn(async (_request: ReviewRequest) => 'accepted' as const);
  const { button, enter, answers } = open(send);
  enter('email', '');
  enter('phone', '');
  fireEvent.click(button);
  await screen.findByText('Enter the approved fictional email.');
  expect(send).not.toHaveBeenCalled();
  expect(button.disabled).toBe(false);
  enter('phone', answers.phone);
  enter('email', answers.email);
  enter('howDidYouHear', '');
  enter('additionalComments', '');
  fireEvent.click(button);
  await screen.findByText(/Test request accepted/);
  expect(send.mock.calls[0]?.[0].answers).toEqual({ ...answers, howDidYouHear: '', tellusMore: '', additionalComments: '' });
});

it.each(['hold', 'lost', 'unexpected'])('stops after a %s response through remount', async outcome => {
  const send = vi.fn(async () => {
    if (outcome === 'lost') throw Error('Connection lost');
    return (outcome === 'hold' ? 'hold' : 'unknown') as 'hold';
  });
  const { button, ui, card } = open(send);
  fireEvent.click(button);
  await screen.findByText(/Submission on hold/);
  fireEvent.click(button);
  ui.unmount();
  render(<BoulderCapture card={structuredClone(card)} onCapture={send} />);
  fireEvent.click(screen.getByRole('button', { name: card.display.displayName }));
  const again = screen.getByRole('button', { name: 'Submit test request' }) as HTMLButtonElement;
  expect(again.disabled).toBe(true);
  fireEvent.click(again);
  expect(send).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(/request accepted/i)).toBeNull();
});

it('does not send after a stale selection or accept a late result after navigation', async () => {
  const reply = Promise.withResolvers<'accepted'>();
  const send = vi.fn(() => reply.promise);
  const first = open(send);
  act(() => window.dispatchEvent(new PopStateEvent('popstate')));
  fireEvent.click(first.button);
  expect(send).not.toHaveBeenCalled();
  first.ui.unmount();
  const { button } = open(send);
  fireEvent.click(button);
  await screen.findByText('Submitting the test request…');
  act(() => window.dispatchEvent(new Event('pagehide')));
  await act(async () => reply.resolve('accepted'));
  expect(screen.getByRole('status').textContent).toContain('Submission on hold');
  expect(send).toHaveBeenCalledTimes(1);
});

it('holds a late reply if the receiver changed without creating a replacement request', async () => {
  const reply = Promise.withResolvers<'accepted'>();
  const send = vi.fn(() => reply.promise);
  const replacement = vi.fn();
  const { ui, button, card } = open(send);
  fireEvent.click(button);
  await screen.findByText('Submitting the test request…');
  ui.rerender(<BoulderCapture card={card} onCapture={replacement} />);
  await act(async () => reply.resolve('accepted'));
  expect(screen.getByRole('status').textContent).toContain('Submission on hold');
  expect(send).toHaveBeenCalledTimes(1);
  expect(replacement).not.toHaveBeenCalled();
});

it('only offers a single explicit status check for a locked capture, even with a submission callback', async () => {
  const { input: { display, href, attempt } } = fixture();
  const pending = Promise.withResolvers<'recovered'>();
  const onVerify = vi.fn(() => pending.promise);
  const onCapture = vi.fn();
  const props = { card: { display, href, attempt }, onVerify, onCapture };
  const ui = render(<BoulderCapture {...props} recoveryOnly />);
  expect(ui.container.querySelector('input, textarea, select')).toBeNull();
  expect(screen.queryByRole('button', { name: display.displayName })).toBeNull();
  const check = screen.getByRole('button', { name: 'Check submitted request' }) as HTMLButtonElement;
  fireEvent.click(check);
  expect(onVerify).not.toHaveBeenCalled();
  ui.rerender(<BoulderCapture {...props} recoveryOnly verifyReady />);
  fireEvent.click(check);
  fireEvent.click(check);
  expect(onVerify).toHaveBeenCalledExactlyOnceWith();
  expect(check.disabled).toBe(true);
  await act(async () => pending.resolve('recovered'));
  expect(screen.getByRole('status').textContent).toContain('Deal verification is pending.');
  fireEvent.click(check);
  expect(onVerify).toHaveBeenCalledTimes(1);
  expect(onCapture).not.toHaveBeenCalled();
});

it('cannot turn a stale status result into confirmation after navigation', async () => {
  const { input: { display, href, attempt } } = fixture();
  const pending = Promise.withResolvers<'recovered'>();
  render(<BoulderCapture card={{ display, href, attempt }} recoveryOnly verifyReady onVerify={() => pending.promise} />);
  fireEvent.click(screen.getByRole('button', { name: 'Check submitted request' }));
  act(() => window.dispatchEvent(new Event('pagehide')));
  await act(async () => pending.resolve('recovered'));
  expect(screen.getByRole('status').textContent).toContain('Verification on hold');
});
