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
