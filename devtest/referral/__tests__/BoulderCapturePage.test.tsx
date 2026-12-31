// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { fixture } from '../checks/reviewFixture';

const endpoint = '/api/v1/hubspot/agent-presentations';
const clearance = 'Y2xlYXI.YWFh';
const dispatch = 'dGVzdA.YmJi';
const accepted = '{"capture":"accepted"}';
const recovered = '{"capture":"recovered"}';
let BoulderCapturePage: typeof import('../BoulderCapturePage')['BoulderCapturePage'];

function reply(body = accepted, status = 200, content = 'application/json', redirected = false,
  url = new URL(endpoint, window.location.origin).href) {
  return Object.defineProperties(new Response(body, { status, headers: { 'content-type': content } }), {
    redirected: { value: redirected }, url: { value: url },
  });
}

beforeEach(async () => {
  vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockImplementation(async () => reply()));
  vi.resetModules();
  ({ BoulderCapturePage } = await import('../BoulderCapturePage'));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function open() {
  const { input: { answers, ...card } } = fixture();
  const ui = render(<BoulderCapturePage card={card} />);
  const details = ui.container.querySelector('details')!;
  expect(details.open).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: card.display.displayName }));
  for (const [name, value] of Object.entries(answers)) {
    if (name === 'state') continue;
    const field = ui.container.querySelector('[name="' + name + '"]');
    if (!field) throw Error('Missing field');
    fireEvent.change(field, { target: { value } });
  }
  fireEvent.click(screen.getByText('Operator only'));
  const first = screen.getByLabelText('Clearance') as HTMLInputElement;
  const second = screen.getByLabelText('Dispatch') as HTMLInputElement;
  const button = screen.getByRole('button', { name: 'Submit test request' }) as HTMLButtonElement;
  function fill(a = clearance, b = dispatch) {
    fireEvent.input(first, { target: { value: a } });
    fireEvent.input(second, { target: { value: b } });
  }
  return { ui, card, answers, first, second, button, fill };
}

it('posts the complete fictional request once with two ephemeral assertions and same-origin SSO', async () => {
  const pending = Promise.withResolvers<Response>();
  vi.mocked(fetch).mockReturnValueOnce(pending.promise);
  const { ui, card, answers, first, second, button, fill } = open();
  for (const field of [first, second]) {
    expect(field.type).toBe('password');
    expect(field.name).toBe('');
    expect(field.autocomplete).toBe('off');
    expect(field.maxLength).toBe(4096);
  }
  fill();
  expect(screen.getByText(/Both values entered/)).toBeTruthy();
  expect(fetch).not.toHaveBeenCalled();
  expect(ui.container.innerHTML).not.toContain(clearance);
  expect(ui.container.innerHTML).not.toContain(dispatch);
  fireEvent.click(button);
  fireEvent.click(button);
  await screen.findByText(/Submitting the test request/);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(first.value).toBe('');
  expect(second.value).toBe('');
  const [path, init] = vi.mocked(fetch).mock.calls[0]!;
  expect(path).toBe(endpoint);
  expect(init).toEqual({
    method: 'POST', mode: 'same-origin', credentials: 'same-origin', cache: 'no-store',
    redirect: 'error', referrerPolicy: 'origin', headers: { 'Content-Type': 'application/json' },
    body: expect.any(String),
  });
  const body = JSON.parse(String(init!.body));
  expect(body).toEqual({ request: { ...card, answers }, clearance, dispatch });
  expect(Object.keys(body.request.answers)).toEqual(['firstName', 'lastName', 'email', 'phone', 'currentBase',
    'state', 'destinationBase', 'howDidYouHear', 'tellusMore', 'additionalComments']);
  expect(window.sessionStorage.length + window.localStorage.length).toBe(0);
  await act(async () => pending.resolve(reply('{ "capture": "accepted" }', 200, 'application/json; charset=utf-8')));
  expect(screen.getByRole('status').textContent).toContain('Test request accepted.');
  expect(button.disabled && first.disabled && second.disabled).toBe(true);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('shows recovery only on the explicit 200 server receipt and makes no further request', async () => {
  vi.mocked(fetch).mockResolvedValueOnce(reply(recovered));
  const { fill, first, second, button } = open();
  fill();
  fireEvent.click(button);
  await screen.findByText('HubSpot received this request. Do not submit again. Deal verification is pending.');
  expect(screen.queryByText(/Test request accepted\./)).toBeNull();
  expect(button.disabled && first.disabled && second.disabled).toBe(true);
  expect(first.value + second.value).toBe('');
  fireEvent.click(button);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('requires both contact fields only on the synthetic capture page', async () => {
  const { ui } = open();
  expect(screen.getByText(/requires both the approved email and phone number/)).toBeTruthy();
  expect(screen.queryByText(/Enter an email or phone number/)).toBeNull();
  for (const label of ['Email', 'Phone']) {
    expect((screen.getByLabelText(label + '*') as HTMLInputElement).required).toBe(true);
  }
  ui.unmount();
  const { ColoradoIntakePreview } = await import('@/components/ContactAgents/ColoradoIntakePreview');
  render(<ColoradoIntakePreview />);
  expect(screen.getByText(/Enter an email or phone number/)).toBeTruthy();
  for (const label of ['Email', 'Phone']) {
    expect((screen.getByLabelText(label) as HTMLInputElement).required).toBe(false);
  }
  expect(fetch).not.toHaveBeenCalled();
});

it.each(['missing', 'malformed', 'long', 'whitespace'])('blocks %s approval before HTTP and clears both fields', async reason => {
  const { fill, first, second, button } = open();
  if (reason === 'missing') fill('', dispatch);
  if (reason === 'malformed') fill(clearance, 'a.b.c');
  if (reason === 'long') fill('a'.repeat(4095) + '.b', dispatch);
  if (reason === 'whitespace') fill(clearance, dispatch + ' ');
  fireEvent.click(button);
  await screen.findByText(/Submission on hold/);
  expect(fetch).not.toHaveBeenCalled();
  expect(first.value + second.value).toBe('');
});

it.each([
  ['extra', () => reply('{"capture":"accepted","deal":"verified"}')],
  ['duplicate', () => reply('{"capture":"hold","capture":"accepted"}')],
  ['missing evidence', () => reply('{}')],
  ['duplicate recovery', () => reply('{"capture":"recovered","capture":"recovered"}')],
  ['conflicting recovery', () => reply('{"capture":"hold","capture":"recovered"}')],
  ['extra recovery field', () => reply('{"capture":"recovered","deal":"verified"}')],
  ['recovery without 200', () => reply(recovered, 202)],
  ['malformed', () => reply('{"capture":"accepted"')],
  ['held', () => reply('{"capture":"hold"}')],
  ['status', () => reply(accepted, 201)],
  ['non-JSON', () => reply(accepted, 200, 'text/html')],
  ['redirect', () => reply(accepted, 200, 'application/json', true)],
  ['different endpoint', () => reply(accepted, 200, 'application/json', false, 'https://elsewhere.invalid/')],
  ['lost', () => { throw Error('Response lost'); }],
] as const)('holds a %s response without another attempt', async (_reason, respond) => {
  vi.mocked(fetch).mockImplementationOnce(async () => respond());
  const { fill, button } = open();
  fill();
  fireEvent.click(button);
  await screen.findByText(/Submission on hold/);
  expect(screen.queryByText(/Test request accepted\./)).toBeNull();
  expect(screen.queryByText(/HubSpot received this request/)).toBeNull();
  fireEvent.click(button);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('discards both inputs on navigation without submitting', () => {
  const { fill, first, second, button } = open();
  fill();
  act(() => window.dispatchEvent(new Event('pagehide')));
  expect(first.value + second.value).toBe('');
  expect(button.disabled).toBe(true);
  expect(fetch).not.toHaveBeenCalled();
});

const verifyClearance = 'cmVhZA.Y2xlYXI';
const verifyDispatch = 'b25seQ.ZGlzcGF0Y2g';
function statusControls() {
  fireEvent.click(screen.getByText('Operator only'));
  const first = screen.getByLabelText('Clearance') as HTMLInputElement;
  const second = screen.getByLabelText('Dispatch') as HTMLInputElement;
  const button = screen.getByRole('button', { name: 'Check submitted request' }) as HTMLButtonElement;
  expect(first.value + second.value).toBe('');
  expect(button.disabled).toBe(true);
  expect(screen.queryByRole('button', { name: 'Submit test request' })).toBeNull();
  expect(document.querySelector('input[name],textarea,select')).toBeNull();
  fireEvent.input(first, { target: { value: verifyClearance } });
  fireEvent.input(second, { target: { value: verifyClearance } });
  expect(button.disabled).toBe(true);
  fireEvent.input(second, { target: { value: verifyDispatch } });
  expect(button.disabled).toBe(false);
  return { button, first, second };
}

it('opens recovery-only with no answer form or automatic check and sends only the two fresh assertions', async () => {
  const { input: { attempt, href, display } } = fixture();
  const pending = Promise.withResolvers<Response>();
  vi.mocked(fetch).mockReturnValueOnce(pending.promise);
  const ui = render(<BoulderCapturePage card={{ attempt, href, display }} recoveryOnly />);
  const { button, first, second } = statusControls();
  expect(fetch).not.toHaveBeenCalled();
  expect(ui.container.innerHTML).not.toContain(verifyClearance);
  expect(ui.container.innerHTML).not.toContain(verifyDispatch);
  fireEvent.click(button);
  fireEvent.click(button);
  expect(first.value + second.value).toBe('');
  expect(first.disabled && second.disabled && button.disabled).toBe(true);
  expect(fetch).toHaveBeenCalledExactlyOnceWith(endpoint, {
    method: 'POST', mode: 'same-origin', credentials: 'same-origin', cache: 'no-store',
    redirect: 'error', referrerPolicy: 'origin', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'verify-capture', clearance: verifyClearance, dispatch: verifyDispatch }),
  });
  await act(async () => pending.resolve(reply(recovered)));
  expect(screen.getByRole('status').textContent).toContain('Deal verification is pending.');
  expect(window.sessionStorage.length + window.localStorage.length).toBe(0);
  fireEvent.click(button);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('locks the previous submission after a lost reply and replaces the operator controls before checking', async () => {
  vi.mocked(fetch).mockRejectedValueOnce(Error('lost')).mockResolvedValueOnce(reply(recovered));
  const first = open();
  first.fill();
  fireEvent.click(first.button);
  await screen.findByText(/Submission on hold/);
  expect(fetch).toHaveBeenCalledTimes(1);
  const check = statusControls();
  expect(check.first).not.toBe(first.first);
  expect(first.first.value + first.second.value).toBe('');
  fireEvent.click(check.button);
  await screen.findByText(/Deal verification is pending/);
  expect(vi.mocked(fetch).mock.calls.map(([, init]) => Object.keys(JSON.parse(String(init?.body))))).toEqual([
    ['request', 'clearance', 'dispatch'], ['action', 'clearance', 'dispatch'],
  ]);
  expect(JSON.parse(String(vi.mocked(fetch).mock.calls[1]![1]!.body))).toEqual({
    action: 'verify-capture', clearance: verifyClearance, dispatch: verifyDispatch,
  });
});

it.each([
  ['ordinary acceptance', () => reply(accepted)],
  ['duplicate recovery', () => reply('{"capture":"recovered","capture":"recovered"}')],
  ['extra field', () => reply('{"capture":"recovered","deal":"verified"}')],
  ['hold', () => reply('{"capture":"hold"}', 409)],
  ['wrong status', () => reply(recovered, 202)],
  ['non-JSON', () => reply(recovered, 200, 'text/html')],
  ['different endpoint', () => reply(recovered, 200, 'application/json', false, 'https://elsewhere.invalid/')],
  ['redirect', () => reply(recovered, 200, 'application/json', true)],
  ['lost reply', () => { throw Error('lost'); }],
] as const)('keeps a %s status check on hold without a submission or recheck', async (_reason, respond) => {
  const { input: { attempt, href, display } } = fixture();
  vi.mocked(fetch).mockImplementationOnce(async () => respond());
  render(<BoulderCapturePage card={{ attempt, href, display }} recoveryOnly />);
  const { button } = statusControls();
  fireEvent.click(button);
  await screen.findByText(/Verification on hold/);
  expect(button.disabled).toBe(true);
  expect(screen.queryByText(/HubSpot received this request/)).toBeNull();
  fireEvent.click(button);
  expect(fetch).toHaveBeenCalledTimes(1);
});
