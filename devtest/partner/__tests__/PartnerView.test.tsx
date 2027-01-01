// @vitest-environment jsdom
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { PartnerPort, Result, Summary } from '../contract';
import { PartnerView, SignInSummary } from '../PartnerView';

afterEach(cleanup);

const referral: Summary = { label: 'Agent referral', city: 'Boulder', state: 'CO', version: 3 };
const viewed = {
  kind: 'viewed', referral: { ...referral, version: 4 }, attemptDate:'2027-01-07', viewedAt: '2027-01-04T11:00:00Z',
  customer: { name: 'Casey Example', email: 'casey@example.test', phone: '(202) 555-0132' },
  progress: null,
} as const;
const progress = { status: 'Meeting scheduled', nextContact: '2027-01-06' } as const;
const saved = { ...viewed, referral: { ...referral, version: 5 },
  progress: { ...progress, updatedAt: '2027-01-04T11:01:00Z' } };

function fixture() {
  return {
    summary: vi.fn<PartnerPort['summary']>().mockResolvedValue({ kind: 'summary', referral }),
    submit: vi.fn<PartnerPort['submit']>().mockResolvedValue({ kind: 'unavailable' }),
  };
}

function pending() {
  let resolve!: (value: Result) => void;
  const result = new Promise<Result>(done => { resolve = done; });
  return { result, resolve };
}

function hidden() {
  for (const value of Object.values(viewed.customer)) expect(screen.queryByText(value)).toBeNull();
  expect(screen.queryByRole('form')).toBeNull();
  expect(screen.queryByText('Progress saved.')).toBeNull();
}

async function open() {
  fireEvent.click(await screen.findByRole('button', { name: 'View Lead' }));
}

async function edit() {
  fireEvent.change(await screen.findByLabelText('Progress status'), { target: { value: progress.status } });
  fireEvent.change(screen.getByLabelText('Next contact date'), { target: { value: progress.nextContact } });
  fireEvent.click(screen.getByRole('button', { name: 'Save progress' }));
}

it('only reads the summary until an explicit view, then requires both progress fields and an exact confirmation', async () => {
  const port = fixture();
  const view = pending(), update = pending();
  port.submit.mockReturnValueOnce(view.result).mockReturnValueOnce(update.result);
  const { container } = render(<StrictMode><PartnerView port={port} /></StrictMode>);
  const button = await screen.findByRole('button', { name: 'View Lead' });
  expect(screen.getByText('Boulder, CO')).toBeTruthy();
  expect(port.summary).toHaveBeenCalledTimes(1);
  expect(port.submit).not.toHaveBeenCalled();
  hidden();
  fireEvent.click(button);
  fireEvent.click(button);
  expect(port.submit.mock.calls).toEqual([[{ action: 'view', version: 3 }]]);
  hidden();
  await act(async () => view.resolve(viewed));
  for (const value of Object.values(viewed.customer)) expect(screen.getByText(value)).toBeTruthy();
  expect(container.querySelector('a')).toBeNull();
  expect(screen.getByText('Lead viewed.')).toBeTruthy();
  const form = screen.getByRole('form');
  fireEvent.submit(form);
  fireEvent.change(screen.getByLabelText('Progress status'), { target: { value: progress.status } });
  fireEvent.submit(form);
  expect(port.submit).toHaveBeenCalledTimes(1);
  await edit();
  fireEvent.submit(form);
  expect(port.submit).toHaveBeenCalledTimes(2);
  expect(port.submit).toHaveBeenLastCalledWith({ action: 'progress', version: 4, ...progress });
  expect(screen.queryByText('Progress saved.')).toBeNull();
  await act(async () => update.resolve(saved));
  expect(screen.getByText('Progress saved.')).toBeTruthy();
  expect(screen.getByText(progress.nextContact)).toBeTruthy();
  expect(port.summary).toHaveBeenCalledTimes(1);
});

it('keeps a previously viewed lead hidden until a new explicit open with a same-version result', async () => {
  const port = fixture();
  port.submit.mockResolvedValueOnce({ ...saved, referral });
  render(<PartnerView port={port} />);
  await screen.findByText('Boulder, CO');
  hidden();
  await open();
  expect(await screen.findByText(viewed.customer.name)).toBeTruthy();
  expect(screen.getByText(progress.nextContact)).toBeTruthy();
  expect(screen.queryByText('Progress saved.')).toBeNull();
  expect(port.submit).toHaveBeenCalledTimes(1);
});

it.each(['summary exposes details', 'wrong label', 'view denied', 'view unconfirmed', 'view stale', 'view error'])(
  'does not reveal a customer after %s', async fault => {
    const port = fixture();
    if (fault === 'summary exposes details') port.summary.mockResolvedValueOnce(viewed);
    if (fault === 'wrong label') port.summary.mockResolvedValueOnce({ kind: 'summary', referral: { ...referral, label: viewed.customer.name } });
    if (fault === 'view unconfirmed') port.submit.mockResolvedValueOnce({ kind: 'summary', referral });
    if (fault === 'view stale') port.submit.mockResolvedValueOnce({ ...viewed, referral: { ...referral, version: 2 } });
    if (fault === 'view error') port.submit.mockRejectedValueOnce(Error('Unavailable'));
    render(<PartnerView port={port} />);
    if (fault.startsWith('view')) await open();
    await screen.findByRole('alert');
    hidden();
    expect(screen.queryByRole('button')).toBeNull();
  });

it.each(['denied', 'wrong date', 'other customer', 'stale version', 'missing proof'])(
  'withdraws the details and never confirms an edit after %s', async fault => {
    const port = fixture();
    port.submit.mockResolvedValueOnce(viewed);
    if (fault === 'wrong date') port.submit.mockResolvedValueOnce({ ...saved, progress: { ...saved.progress, nextContact: '2027-01-07' } });
    if (fault === 'other customer') port.submit.mockResolvedValueOnce({ ...saved, customer: { ...viewed.customer, name: 'Other Example' } });
    if (fault === 'stale version') port.submit.mockResolvedValueOnce({ ...saved, referral: viewed.referral });
    if (fault === 'missing proof') port.submit.mockResolvedValueOnce({ ...saved, progress: null });
    render(<PartnerView port={port} />);
    await open();
    await edit();
    await screen.findByRole('alert');
    hidden();
    expect(port.submit).toHaveBeenCalledTimes(2);
  });

it.each(['summary', 'view', 'edit'])('ignores the late %s reply after a change of agent', async phase => {
  const port = fixture(), other = fixture(), late = pending();
  if (phase === 'summary') port.summary.mockReturnValueOnce(late.result);
  if (phase === 'view') port.submit.mockReturnValueOnce(late.result);
  if (phase === 'edit') port.submit.mockResolvedValueOnce(viewed).mockReturnValueOnce(late.result);
  const ui = render(<PartnerView port={port} />);
  if (phase === 'summary') await vi.waitFor(() => expect(port.summary).toHaveBeenCalledOnce());
  else await open();
  if (phase === 'edit') await edit();
  other.summary.mockResolvedValueOnce({ kind: 'unavailable' });
  ui.rerender(<PartnerView port={other} />);
  hidden();
  await screen.findByRole('alert');
  await act(async () => late.resolve(phase === 'summary' ? { kind: 'summary', referral } : phase === 'view' ? viewed : saved));
  hidden();
  expect(screen.queryByRole('button')).toBeNull();
  expect(other.submit).not.toHaveBeenCalled();
});

it('shows only a protected test summary without binding an action port', () => {
  render(<SignInSummary />);
  expect(screen.getByText('Boulder, CO')).toBeTruthy();
  expect(screen.getByText('Sign-in verified')).toBeTruthy();
  expect(screen.queryByRole('button')).toBeNull();
  hidden();
});
