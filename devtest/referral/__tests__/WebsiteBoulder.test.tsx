// @vitest-environment jsdom
import { StrictMode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { prepareWebsiteAgentAnswers } from '@/lib/hubspot/websiteAgentAnswers';
import { WebsiteBoulder, type WebsiteBoulderProps } from '../WebsiteBoulder';
import { makeBoulderCapture, type CapturePort } from '../boulderCaptureServer';
import type { ReviewRequest } from '../reviewReceiver';
import { fixture } from '../checks/reviewFixture';

vi.mock('server-only', () => ({}));
const { input: { answers, ...card } } = fixture();

beforeEach(() => {
  history.replaceState(null, '', card.href);
  vi.stubGlobal('fetch', vi.fn(() => { throw Error('No network'); }));
});
afterEach(() => {
  cleanup();
  expect(fetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  sessionStorage.clear();
});

function open(onCapture: WebsiteBoulderProps['onCapture'], checkStatus: WebsiteBoulderProps['checkStatus']) {
  const ui = render(<WebsiteBoulder card={card} onCapture={onCapture} checkStatus={checkStatus} />);
  const enter = (key: string, value: string) => {
    const field = ui.container.querySelector('[name="' + key + '"]');
    if (!field) throw Error('Missing control ' + key);
    fireEvent.change(field, { target: { value } });
  };
  for (const [key, value] of Object.entries(answers)) if (key !== 'state') enter(key, value);
  return { ...ui, enter, send: screen.getByRole('button', { name: 'Send request' }) };
}

it('uses the reviewed display and hands the actual ordered answers through the 12-field capture once', async () => {
  const { port, server, choice } = fixture();
  const admission = port.current();
  const { attempt, href } = card;
  const { firstName, lastName, email, phone, currentBase, state, destinationBase,
    howDidYouHear, tellusMore, additionalComments } = answers;
  const fields = { firstName, lastName, email, phone, currentBase, state, destinationBase,
    howDidYouHear, tellusMore, additionalComments };
  const callback = Object.entries({ ...fields, submission_attempt_id: attempt });
  const website = [href, choice, callback, server] as const;
  const prepared = await prepareWebsiteAgentAnswers(...website);
  if (!admission || typeof prepared === 'string' || prepared.kind !== 'pending-profile') throw Error('Fixture unavailable');
  const operator = { website: [...website] as Parameters<typeof prepareWebsiteAgentAnswers>, retained: prepared.retained,
    action: { ...JSON.parse(prepared.retained).answers, submission_attempt_id: attempt },
    reservation: { requestId: server.form.requestId, target: server.form.observed } };
  const wire = [...prepared.entries, ['submission_attempt_id', attempt] as const];
  const approval = { operator, admission, wire, reference: 'f'.repeat(32) };
  let values: Parameters<CapturePort['submitOnce']>[0] = [];
  const capture = makeBoulderCapture({
    current: () => approval,
    async claimOnce(record, _submitted, valid) {
      return valid() && JSON.stringify(record.callback) === JSON.stringify(callback);
    },
    async ready(valid) { return valid(); },
    async submitOnce(projected) { values = projected; return { startMs: 11, endMs: 13 }; },
    async originals() {
      return { coverage: 'complete', throughMs: 14,
        results: [{ conversionId: 'result-one', submittedAt: 12, pageUrl: '', values }] };
    },
    async verifyContact(receipt, valid) { return valid() && receipt.conversionId === 'result-one'; },
  });
  const submit = vi.fn((request: ReviewRequest) => capture(request));
  const status = vi.fn<WebsiteBoulderProps['checkStatus']>().mockResolvedValueOnce('hold').mockResolvedValue('verified');
  const { send, container } = open(submit, status);
  expect(screen.getByRole('img', { name: card.display.displayName }).getAttribute('src')).toBe('/directory/reviewed-portrait.webp');
  expect(container.querySelector('input[type=password], details')).toBeNull();
  expect(container.textContent).not.toMatch(/operator|clearance|dispatch|salesforce|hubspot/i);
  fireEvent.click(send);
  fireEvent.click(send);
  await screen.findByText(/We received your request/);
  expect(submit).toHaveBeenCalledExactlyOnceWith({ ...card, answers: fields });
  expect(values).toEqual([...prepared.entries.map(([name, value]) => ({ name, value })),
    { name: 'synthetic_join', value: approval.reference }]);
  expect(values).toHaveLength(12);
  expect(status).toHaveBeenCalledExactlyOnceWith(expect.any(AbortSignal));
  expect(screen.queryByRole('form')).toBeNull();
  expect(Object.entries(sessionStorage)).toEqual([['vpcs:boulder:sent:' + attempt, '1']]);
  fireEvent.click(screen.getByRole('button', { name: 'Check request status' }));
  await screen.findByText('Your referral is confirmed.');
  expect(status).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole('button')).toBeNull();
});

it('focuses invalid answers and clears hidden Other detail before accepting a corrected complete example', async () => {
  const submit = vi.fn(async () => 'recovered' as const);
  const { send, enter } = open(submit, vi.fn());
  enter('phone', '');
  enter('howDidYouHear', 'Google');
  enter('additionalComments', ' ');
  expect(screen.queryByLabelText(/Please tell us more/)).toBeNull();
  fireEvent.click(send);
  await screen.findByText('Choose Other for this example.');
  expect(document.activeElement).toBe(screen.getByLabelText(/Phone/));
  enter('phone', answers.phone);
  enter('howDidYouHear', 'Other');
  expect((screen.getByLabelText(/Please tell us more/) as HTMLInputElement).value).toBe('');
  enter('additionalComments', answers.additionalComments);
  fireEvent.click(send);
  await screen.findByText('Tell us how you heard about VeteranPCS.');
  expect(submit).not.toHaveBeenCalled();
  enter('tellusMore', answers.tellusMore);
  fireEvent.click(send);
  await screen.findByText(/We received your request/);
  expect(submit).toHaveBeenCalledTimes(1);
});

it('rejects the wrong address, altered selection and stale navigation', async () => {
  const props = { card, onCapture: vi.fn(), checkStatus: vi.fn() };
  history.replaceState(null, '', card.href + '&area=other');
  const page = render(<WebsiteBoulder {...props} />);
  expect(screen.queryByRole('form')).toBeNull();
  history.replaceState(null, '', card.href);
  page.rerender(<WebsiteBoulder {...props} card={{ ...card, display: { ...card.display, areaName: 'Denver' } }} />);
  expect(screen.queryByRole('form')).toBeNull();
  page.unmount();
  const { send } = open(props.onCapture, props.checkStatus);
  fireEvent.click(send);
  act(() => window.dispatchEvent(new PopStateEvent('popstate')));
  await screen.findByText(/link is unavailable/);
  expect(props.onCapture).not.toHaveBeenCalled();
  expect(props.checkStatus).not.toHaveBeenCalled();
});

it.each(['hold', 'lost'])('checks status immediately on %s and once after a reload, even under strict mode', async reply => {
  const submit = vi.fn(async () => {
    if (reply === 'lost') throw Error('No reply');
    return 'hold' as const;
  });
  const read = vi.fn<WebsiteBoulderProps['checkStatus']>().mockResolvedValueOnce('pending').mockResolvedValue('verified');
  const { send, unmount } = open(submit, read);
  fireEvent.click(send);
  await screen.findByText(/still being checked/);
  expect(read).toHaveBeenCalledTimes(1);
  unmount();
  render(<StrictMode><WebsiteBoulder card={card} onCapture={submit} checkStatus={read} /></StrictMode>);
  await screen.findByText('Your referral is confirmed.');
  expect(submit).toHaveBeenCalledTimes(1);
  expect(read).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole('form')).toBeNull();
});

it('resolves a lost capture reply by observing pending, received and verified without another submission', async () => {
  vi.useFakeTimers();
  const submit = vi.fn(async () => { throw Error('Lost reply'); });
  const read = vi.fn<WebsiteBoulderProps['checkStatus']>().mockResolvedValueOnce('pending')
    .mockResolvedValueOnce('received').mockResolvedValue('verified');
  const { send } = open(submit, read);
  fireEvent.click(send);
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(screen.getByText(/still being checked/)).toBeTruthy();
  await act(() => vi.advanceTimersByTimeAsync(2_999));
  expect(read).toHaveBeenCalledTimes(1);
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(read).toHaveBeenCalledTimes(2);
  expect(screen.getByText(/We received your request/)).toBeTruthy();
  await act(() => vi.advanceTimersByTimeAsync(7_999));
  expect(read).toHaveBeenCalledTimes(2);
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(screen.getByText('Your referral is confirmed.')).toBeTruthy();
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(read).toHaveBeenCalledTimes(3);
  expect(submit).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('form')).toBeNull();
});

it('waits for each slow status reply and stops after two follow-ups, even if still pending', async () => {
  vi.useFakeTimers();
  const submit = vi.fn(async () => 'accepted' as const);
  const slow = Promise.withResolvers<'pending'>();
  const read = vi.fn<WebsiteBoulderProps['checkStatus']>().mockResolvedValueOnce('received')
    .mockReturnValueOnce(slow.promise).mockResolvedValue('pending');
  const { send } = open(submit, read);
  fireEvent.click(send);
  await act(() => vi.advanceTimersByTimeAsync(0));
  await act(() => vi.advanceTimersByTimeAsync(3_000));
  expect(read).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByRole('button', { name: 'Check request status' }));
  await act(() => vi.advanceTimersByTimeAsync(14_999));
  expect(read).toHaveBeenCalledTimes(2);
  await act(async () => slow.resolve('pending'));
  await act(() => vi.advanceTimersByTimeAsync(7_999));
  expect(read).toHaveBeenCalledTimes(2);
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(read).toHaveBeenCalledTimes(3);
  expect(submit).toHaveBeenCalledTimes(1);
  expect(screen.getByText(/We received your request/)).toBeTruthy();
  expect(screen.queryByRole('form')).toBeNull();
});

it.each(['manual', 'unmount', 'navigation', 'port', 'card', 'hold', 'error', 'timeout'])(
  'stops automatic checks on %s after restoring the submitted case', async cause => {
    vi.useFakeTimers();
    sessionStorage.setItem('vpcs:boulder:sent:' + card.attempt, '1');
    const late = Promise.withResolvers<'verified'>();
    const onCapture = vi.fn();
    const checkStatus = vi.fn<WebsiteBoulderProps['checkStatus']>().mockResolvedValueOnce('received');
    if (cause === 'error') checkStatus.mockRejectedValueOnce(Error('Unavailable'));
    else if (cause === 'timeout') checkStatus.mockReturnValueOnce(late.promise);
    else checkStatus.mockResolvedValue(cause === 'hold' ? 'hold' : 'pending');
    const props = { card, onCapture, checkStatus };
    const page = render(<StrictMode><WebsiteBoulder {...props} /></StrictMode>);
    await act(() => vi.advanceTimersByTimeAsync(0));
    const other = vi.fn();
    if (cause === 'manual') fireEvent.click(screen.getByRole('button', { name: 'Check request status' }));
    if (cause === 'unmount') page.unmount();
    if (cause === 'navigation') act(() => window.dispatchEvent(new Event('pagehide')));
    if (cause === 'port') page.rerender(<StrictMode><WebsiteBoulder {...props} checkStatus={other} /></StrictMode>);
    if (cause === 'card') page.rerender(<StrictMode><WebsiteBoulder {...props} card={{ ...card,
      display: { ...card.display, displayName: 'Other Example' } }} /></StrictMode>);
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    await act(async () => late.resolve('verified'));
    const readTwice = ['manual', 'hold', 'error', 'timeout'].includes(cause);
    expect(checkStatus).toHaveBeenCalledTimes(readTwice ? 2 : 1);
    expect(other).not.toHaveBeenCalled();
    expect(onCapture).not.toHaveBeenCalled();
    expect(screen.queryByRole('form')).toBeNull();
    if (readTwice) expect(screen.getByText(/We received your request/)).toBeTruthy();
  });

it('caps a stalled capture and status check, ignores late replies and never reopens submission', async () => {
  vi.useFakeTimers();
  const capture = Promise.withResolvers<'accepted'>();
  const status = Promise.withResolvers<'verified'>();
  const sendOnce = vi.fn(() => capture.promise);
  const check = vi.fn(() => status.promise);
  const { send } = open(sendOnce, check);
  fireEvent.click(send);
  await act(() => vi.advanceTimersByTimeAsync(59_999));
  expect(check).not.toHaveBeenCalled();
  expect(screen.queryByRole('form')).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(15_001));
  await act(async () => { capture.resolve('accepted'); status.resolve('verified'); });
  expect(screen.getByText(/couldn’t confirm/)).toBeTruthy();
  expect(sendOnce).toHaveBeenCalledTimes(1);
  expect(check).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ aborted: true }));
  expect(screen.queryByRole('form')).toBeNull();
});

it('cancels the old GET on a reader change and discards a late success', async () => {
  vi.useFakeTimers();
  sessionStorage.setItem('vpcs:boulder:sent:' + card.attempt, '1');
  const late = Promise.withResolvers<'verified'>();
  const onCapture = vi.fn();
  const first = vi.fn<WebsiteBoulderProps['checkStatus']>().mockReturnValue(late.promise);
  const next = vi.fn<WebsiteBoulderProps['checkStatus']>();
  const page = render(<WebsiteBoulder card={card} onCapture={onCapture} checkStatus={first} />);
  await act(() => vi.advanceTimersByTimeAsync(0));
  const signal = first.mock.calls[0]![0];
  expect(signal.aborted).toBe(false);
  page.rerender(<WebsiteBoulder card={card} onCapture={onCapture} checkStatus={next} />);
  expect(signal.aborted).toBe(true);
  await act(async () => late.resolve('verified'));
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(screen.getByText(/link is unavailable/)).toBeTruthy();
  expect(screen.queryByRole('form')).toBeNull();
  expect(first).toHaveBeenCalledTimes(1);
  expect(next).not.toHaveBeenCalled();
  expect(onCapture).not.toHaveBeenCalled();
});
