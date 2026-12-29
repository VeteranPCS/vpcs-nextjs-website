// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { VerifiedAreaDirectory, type VerifiedAreaDirectoryProps } from '../VerifiedAreaDirectory';

afterEach(cleanup);

function group(key: string, name: string, aliases: string[]) {
  const area = { key, name, state: 'CO' };
  return { area, matching: null, cards: aliases.map(alias => ({
    choice: { alias, displayName: 'Sample ' + alias, area: { ...area } },
    imageUrl: '/images/agents/' + alias + '.webp',
    href: '/contact-agent?form=agent&agent=' + alias + '&state=colorado&area=' + key,
  })) };
}

function fixture() {
  const north = group('north-hills', 'North Hills', ['pine', 'birch']);
  const south = group('south', 'South', ['birch']);
  const staff = { ...group('west', 'West', []), matching: 'request-human-match' as const };
  const publicData = { state: 'CO', agentCount: 2, areas: [north, south, staff] };
  const renderIntake = vi.fn(() => <input aria-label="Review" />);
  const props = { publicData, contextKey: 'preview-one', requestKey: 'request-one', renderIntake } satisfies VerifiedAreaDirectoryProps;
  return { props, north, south, renderIntake };
}

function select(value: string) {
  fireEvent.change(screen.getByRole('combobox', { name: 'Service area' }), { target: { value } });
}

function choose() {
  fireEvent.click(screen.getByRole('button', { name: 'Sample birch' }));
}

it('renders local ranked portraits after Area choice and hands off only the deliberately selected card', () => {
  const { props, renderIntake } = fixture();
  const { container } = render(<VerifiedAreaDirectory {...props} />);
  expect(screen.queryByRole('img')).toBeNull();
  expect(screen.queryByRole('button')).toBeNull();
  select('north-hills');
  expect(screen.getAllByRole('img').map(image => image.getAttribute('src'))).toEqual([
    '/images/agents/pine.webp', '/images/agents/birch.webp',
  ]);
  expect(screen.getAllByRole('button', { pressed: false }).map(button => button.textContent))
    .toEqual(['Sample pine', 'Sample birch']);
  expect(renderIntake).not.toHaveBeenCalled();
  choose();
  expect(renderIntake).toHaveBeenLastCalledWith({
    display: { requestKey: 'request-one', contextKey: 'preview-one', alias: 'birch',
      displayName: 'Sample birch', state: 'CO', areaKey: 'north-hills', areaName: 'North Hills' },
    href: '/contact-agent?form=agent&agent=birch&state=colorado&area=north-hills',
  });
  expect(container.querySelector('a,form')).toBeNull();
  select('south');
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(screen.getByRole('button', { pressed: false })).toBeTruthy();
  choose();
  expect(renderIntake).toHaveBeenLastCalledWith(expect.objectContaining({
    href: '/contact-agent?form=agent&agent=birch&state=colorado&area=south',
  }));
  select('west');
  expect(screen.getByRole('status').textContent).toMatch(/Staff matching/);
  expect(screen.queryByRole('button')).toBeNull();
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(screen.queryByRole('img')).toBeNull();
  select('north-hills');
  expect(screen.queryByRole('textbox')).toBeNull();
});

it.each(['context', 'request', 'photo', 'removal'])('clears review before a %s change', change => {
  const { props, north, renderIntake } = fixture();
  const { rerender } = render(<VerifiedAreaDirectory {...props} />);
  select('north-hills');
  choose();
  expect(screen.getByRole('textbox')).toBeTruthy();
  renderIntake.mockClear();
  if (change === 'context') props.contextKey = 'preview-two';
  if (change === 'request') props.requestKey = 'request-two';
  if (change === 'photo') north.cards[0]!.imageUrl = '/images/agents/pine-new.jpg';
  if (change === 'removal') north.cards.pop();
  rerender(<VerifiedAreaDirectory {...props} />);
  expect(screen.queryByRole('textbox')).toBeNull();
  expect((screen.getByRole('combobox') as HTMLSelectElement).value).toBe('');
  expect(renderIntake).not.toHaveBeenCalled();
});

it.each([
  { imageUrl: 'https://invalid.example/photo' }, { imageUrl: '/images/agents/photo.png?token=example' },
  { imageUrl: '/images/agents/../photo.jpg' }, { href: '/contact-agent?id=example' },
  { href: '/contact-agent?form=agent&agent=pine&state=colorado&area=south' }, { reference: 'private' },
])('fails closed before displaying a malformed card %#', patch => {
  const { props, north, renderIntake } = fixture();
  Object.assign(north.cards[0]!, patch);
  render(<VerifiedAreaDirectory {...props} />);
  expect(screen.getByRole('status').textContent).toMatch(/could not verify/);
  expect(screen.queryByRole('img')).toBeNull();
  expect(renderIntake).not.toHaveBeenCalled();
});

it('unmounts a stale choice on inconsistent Area evidence', () => {
  const { props, north } = fixture();
  const { rerender } = render(<VerifiedAreaDirectory {...props} />);
  select('north-hills');
  choose();
  north.cards[1]!.choice.area.state = 'WY';
  rerender(<VerifiedAreaDirectory {...props} />);
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(screen.queryByRole('button')).toBeNull();
  expect(screen.getByRole('status').textContent).toMatch(/could not verify/);
});
