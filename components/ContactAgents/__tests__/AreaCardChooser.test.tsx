// @vitest-environment jsdom
import { StrictMode, type ComponentProps } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { areaSlugFromName } from '@/lib/stateAgents';
import { AreaCardChooser } from '../AreaCardChooser';

vi.mock('server-only', () => ({}));
afterEach(cleanup);

type Props = ComponentProps<typeof AreaCardChooser>;
const area = { key: 'region-one', name: 'North Hills', state: 'CO' };
const birch = {
  alias: 'birch', displayName: 'Sample Birch', state: 'CO', area: 'North Hills',
  imageUrl: '/images/agents/birch.webp',
  href: '/contact-agent?form=agent&agent=birch&state=colorado&area=north-hills',
};
const aspen = {
  alias: 'aspen', displayName: 'Sample Aspen', state: 'CO', area: 'North Hills',
  imageUrl: '/images/agents/aspen.png',
  href: '/contact-agent?form=agent&agent=aspen&state=colorado&area=north-hills',
};

function view(renderIntake: Props['renderIntake'], changes: Partial<Props> = {}) {
  return (
    <StrictMode>
      <AreaCardChooser area={{ ...area }} contextKey="directory-v1" requestKey="request-one"
        cards={[{ ...birch }, { ...aspen }]} renderIntake={renderIntake} {...changes} />
    </StrictMode>
  );
}

const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const draft = () => screen.getByRole<HTMLInputElement>('textbox');

describe('location-first directory card handoff', () => {
  it('keeps rank and hands off only the deliberate choice with its exact link after a switch', () => {
    const handoff = vi.fn<Props['renderIntake']>(({ display }) => (
      <input aria-label="Draft" placeholder={display.displayName + ', ' + display.state} />
    ));
    const { rerender } = render(view(handoff));
    expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual(['Sample Birch', 'Sample Aspen']);
    expect(screen.getByText('Choose an agent in North Hills, CO')).toBeTruthy();
    expect(handoff).not.toHaveBeenCalled();
    click(birch.displayName);
    expect(handoff).toHaveBeenLastCalledWith({
      display: { requestKey: 'request-one', contextKey: 'directory-v1', alias: 'birch', displayName: 'Sample Birch',
        state: 'CO', areaKey: 'region-one', areaName: 'North Hills' },
      href: birch.href,
    });
    fireEvent.change(draft(), { target: { value: 'First draft' } });
    rerender(view(choice => handoff(choice)));
    expect(draft().value).toBe('First draft');
    click(aspen.displayName);
    expect(draft().value).toBe('');
    expect(draft().placeholder).toBe('Sample Aspen, CO');
    expect(handoff).toHaveBeenLastCalledWith({
      display: { requestKey: 'request-one', contextKey: 'directory-v1', alias: 'aspen', displayName: 'Sample Aspen',
        state: 'CO', areaKey: 'region-one', areaName: 'North Hills' },
      href: aspen.href,
    });
    click(birch.displayName);
    expect(draft().value).toBe('');
  });

  it.each([{ requestKey: 'request-two' }, { contextKey: 'directory-v2' }])(
    'starts unselected when the request or directory changes %#', change => {
      const handoff = vi.fn(() => <input aria-label="Draft" />);
      const { rerender } = render(view(handoff));
      click(aspen.displayName);
      fireEvent.change(draft(), { target: { value: 'First draft' } });
      handoff.mockClear();
      rerender(view(handoff, change));
      expect(screen.queryByRole('textbox')).toBeNull();
      expect(screen.getAllByRole('button', { pressed: false })).toHaveLength(2);
      expect(handoff).not.toHaveBeenCalled();
      click(aspen.displayName);
      expect(draft().value).toBe('');
      expect(handoff).toHaveBeenLastCalledWith(expect.objectContaining({ display: expect.objectContaining(change) }));
    });

  it('uses the published Area slug and state even when the public key is unrelated', () => {
    const location = { key: 'region-two', name: 'East & West, Ft. Sample', state: 'WY' };
    const href = '/contact-agent?form=agent&agent=birch&state=wyoming&area=' + areaSlugFromName(location.name);
    const handoff = vi.fn(() => null);
    render(view(handoff, { area: location, cards: [{ ...birch, area: location.name, state: location.state, href }] }));
    expect(handoff).not.toHaveBeenCalled();
    click(birch.displayName);
    expect(handoff).toHaveBeenLastCalledWith({
      display: { requestKey: 'request-one', contextKey: 'directory-v1', alias: 'birch', displayName: 'Sample Birch',
        state: 'WY', areaKey: location.key, areaName: location.name },
      href,
    });
  });

  it.each([
    { requestKey: '' }, { contextKey: '' }, { cards: [] },
    ...[
      { ...birch, displayName: aspen.displayName },
      { ...aspen, displayName: ' SAMPLE  birch ' },
      { ...aspen, state: 'WY' }, { ...aspen, area: 'South' },
      { ...aspen, href: birch.href }, { ...aspen, href: aspen.href.replace('colorado', 'wyoming') },
      { ...aspen, href: aspen.href.replace('north-hills', 'region-one') },
      { ...aspen, href: 'https://example.invalid' + aspen.href },
      { ...aspen, href: aspen.href + '&agent=birch' }, { ...aspen, contact: 'private' },
    ].map(card => ({ cards: [birch, card] })),
  ])('withdraws all choices when the projection is ambiguous or inconsistent %#', change => {
    const handoff = vi.fn(() => <input aria-label="Draft" />);
    const { rerender } = render(view(handoff));
    click(aspen.displayName);
    handoff.mockClear();
    rerender(view(handoff, change));
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
    rerender(view(handoff));
    expect(handoff).not.toHaveBeenCalled();
  });
});
