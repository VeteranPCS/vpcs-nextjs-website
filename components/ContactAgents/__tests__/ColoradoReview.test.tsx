// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { ColoradoReview } from '../ColoradoReview';

afterEach(cleanup);

const agent = { alias: 'sample-aspen', displayName: 'Sample Aspen' };
const north = { key: 'north', name: 'North Hills', state: 'CO' };
const south = { key: 'south', name: 'South & West', state: 'CO' };
const areas = [north, south];

function choose(name: string) {
  fireEvent.click(screen.getByRole('button', { name: new RegExp(name) }));
  expect(screen.queryByText('Selected agent')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: agent.displayName }));
}

it('renders the exact selected coverage while keeping media and submission pending', () => {
  const { container } = render(<ColoradoReview agent={agent} areas={areas} />);
  expect(screen.queryByText('Selected agent')).toBeNull();
  expect(screen.getByText('Photo verification pending')).toBeTruthy();
  choose(north.name);
  expect(screen.getByText('Selected agent').nextElementSibling?.textContent).toBe(agent.displayName);
  expect(screen.getByText('Service area').nextElementSibling?.textContent).toBe('North Hills, CO');
  choose(south.name);
  expect(screen.getByText('Service area').nextElementSibling?.textContent).toBe('South & West, CO');
  expect(screen.getByText('Submission unavailable')).toBeTruthy();
  expect(screen.getByText('Photo verification pending')).toBeTruthy();
  expect(container.querySelector('a,img,svg,form,select,input,iframe,textarea,button[type=submit]')).toBeNull();
  expect(container.textContent).not.toContain(agent.alias);
});

it.each([
  { agent: { ...agent, alias: 'other-sample' }, areas },
  { agent: { ...agent, displayName: 'Sample Birch' }, areas },
  { agent, areas: [north, { ...south, name: 'Revised area' }] },
  { agent, areas: [south, north] },
])('clears a previous selection when the public projection changes %#', next => {
  const { rerender } = render(<ColoradoReview agent={agent} areas={areas} />);
  choose(north.name);
  expect(screen.getByText('Selected agent')).toBeTruthy();
  rerender(<ColoradoReview {...next} />);
  expect(screen.queryByText('Selected agent')).toBeNull();
  rerender(<ColoradoReview agent={agent} areas={areas} />);
  expect(screen.queryByText('Selected agent')).toBeNull();
});

it.each([
  { areas: [] }, { areas: [north, { ...south, state: 'WY' }] },
  { areas: [north, { ...south, key: 'north' }] }, { areas: [north, { ...south, name: 'NORTH HILLS' }] },
])('holds absent, ambiguous or wrong-state coverage without a fallback %#', next => {
  const { rerender } = render(<ColoradoReview agent={agent} areas={areas} />);
  choose(north.name);
  rerender(<ColoradoReview agent={agent} {...next} />);
  expect(screen.queryByText('Selected agent')).toBeNull();
  expect(screen.queryByRole('button')).toBeNull();
  expect(screen.getByRole('status').textContent).toMatch(/unavailable/);
});

const photo = { alias: agent.alias, path: '/directory/approved-portrait.webp', verified: true } as const;

it('shows only the approved website photo and keeps verification and submission pending', () => {
  const { container, rerender } = render(<ColoradoReview agent={agent} areas={areas} temporaryPortrait={photo} />);
  const image = screen.getByRole('img', { name: agent.displayName });
  expect(image.getAttribute('src')).toBe(photo.path);
  expect(image.hasAttribute('srcset')).toBe(false);
  choose(north.name);
  expect(screen.getByText('Website photo · HubSpot verification pending')).toBeTruthy();
  expect(screen.getByText('Submission unavailable')).toBeTruthy();
  expect(container.querySelector('form,a,button[type=submit]')).toBeNull();
  rerender(<ColoradoReview agent={agent} areas={areas} />);
  expect(screen.queryByRole('img')).toBeNull();
  expect(screen.queryByText('Selected agent')).toBeNull();
  expect(screen.getByText('Photo verification pending')).toBeTruthy();
});

it.each([
  { alias: 'other-sample' }, { alias: agent.alias.toUpperCase() }, { verified: false },
  { verified: undefined }, { path: photo.path + '?extra' }, { path: '/' + photo.path },
  { path: photo.path.toUpperCase() }, { reference: 'unbound' },
])('omits mismatched or invalid portrait evidence %#', change => {
  const invalid = Object.assign({}, photo, change);
  render(<ColoradoReview agent={agent} areas={areas} temporaryPortrait={invalid} />);
  expect(screen.queryByRole('img')).toBeNull();
  expect(screen.getByText('Photo verification pending')).toBeTruthy();
  choose(south.name);
  expect(screen.getByText('Submission unavailable')).toBeTruthy();
});

it('does not invoke an approval getter', () => {
  let reads = 0;
  const unstable = Object.defineProperty({ ...photo }, 'verified', { get() { reads++; return true; } });
  render(<ColoradoReview agent={agent} areas={areas} temporaryPortrait={unstable} />);
  expect(screen.queryByRole('img')).toBeNull();
  expect(reads).toBe(0);
});
