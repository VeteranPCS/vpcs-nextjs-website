// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ColoradoReview } from '../ColoradoReview';

afterEach(cleanup);
const agent = { alias: 'sample', displayName: 'Sample Agent' };
const areas = [{ key: 'north', name: 'North', state: 'CO' }, { key: 'south', name: 'South', state: 'CO' }];
const view = (alias = agent.alias) => <ColoradoReview agent={{ ...agent, alias }} areas={areas} intakeMode="synthetic" />;
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
function choose(area = 'North') {
  click(area + ', CO');
  click(agent.displayName);
}
const field = (name: string) => screen.getByLabelText(name) as HTMLInputElement;
const fill = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });
function details() {
  fill('First name*', 'Example');
  fill('Last name*', 'Sample');
  fill('Current Base/City*', 'Example Base');
  fill('Destination Base/City*', 'Example City');
}

it('requires deliberate selection and keeps destination independent of service area', () => {
  const { container } = render(view());
  expect(screen.queryByRole('textbox')).toBeNull();
  choose();
  expect(screen.getByText('North, CO', { selector: 'dd' })).toBeTruthy();
  expect(screen.getByText('CO', { selector: 'strong' })).toBeTruthy();
  expect(field('Destination Base/City*').value).toBe('');
  expect(screen.getByText(/Do not enter personal information/)).toBeTruthy();
  expect(container.querySelector('a,form,button[type=submit],iframe')).toBeNull();
  expect(screen.getByText('Submission unavailable')).toBeTruthy();
});

it('focuses the first invalid field and associates error messages', () => {
  render(view());
  choose();
  click('Check details');
  expect(document.activeElement).toBe(field('First name*'));
  expect(screen.getByRole('alert')).toBeTruthy();
  for (const name of ['First name*', 'Last name*', 'Email', 'Current Base/City*', 'Destination Base/City*']) {
    const input = field(name);
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById(input.getAttribute('aria-describedby')!)?.textContent).toBeTruthy();
  }
  details();
  click('Check details');
  expect(screen.getByText('Enter an email or phone number.')).toBeTruthy();
  fill('Email', 'invalid');
  fill('Phone', '123');
  click('Check details');
  expect(screen.getByText('Invalid email address')).toBeTruthy();
  expect(screen.getByText(/10–15 digits/)).toBeTruthy();
});

it.each([['Email', 'example@example.invalid'], ['Phone', '+1 (202) 555-0100']])(
  'checks %s alone and clears the local result on editing', (method, value) => {
    render(view());
    choose();
    details();
    fill(method, value);
    click('Check details');
    expect(screen.getByRole('status').textContent).toMatch(/Nothing was submitted/);
    fill('Additional Comments', 'Example');
    expect(screen.queryByRole('status')).toBeNull();
    click('Clear details');
    expect(field('First name*').value).toBe('');
  });

it('retains source values, clears hidden details and checks note limits', () => {
  render(view());
  choose();
  const source = 'How did you hear about us?';
  expect(screen.getAllByRole('option')).toHaveLength(13);
  fill(source, 'Other');
  expect(field('Please tell us more').required).toBe(false);
  details();
  fill('Email', 'sample@example.invalid');
  click('Check details');
  expect(screen.getByRole('status').textContent).toMatch(/Nothing was submitted/);
  fill('Please tell us more', 'Example');
  fill(source, 'Linkedin');
  expect(screen.queryByLabelText('Please tell us more')).toBeNull();
  fill(source, 'Other');
  expect(field('Please tell us more').value).toBe('');
  fill('Additional Comments', 'a'.repeat(5001));
  click('Check details');
  expect(screen.getByText('Use 5000 characters or fewer.')).toBeTruthy();
});

it('drops all draft details on Area and Agent changes', () => {
  const { rerender } = render(view());
  choose();
  details();
  choose('South');
  expect(field('Destination Base/City*').value).toBe('');
  details();
  rerender(view('different'));
  expect(screen.queryByRole('textbox')).toBeNull();
  choose();
  expect(field('First name*').value).toBe('');
});

it.each(['sample@example-.invalid', 'sample@sub-.example.invalid', 'sample@sub.example-.invalid'])(
  'rejects trailing domain hyphens in %s and accepts internal hyphens', email => {
    render(view());
    choose();
    details();
    fill('Email', email);
    click('Check details');
    expect(screen.getByText('Invalid email address')).toBeTruthy();
    expect(screen.queryByRole('status')).toBeNull();
    fill('Email', 'sample@a.example-domain.invalid');
    click('Check details');
    expect(screen.getByRole('status').textContent).toMatch(/Nothing was submitted/);
  });
