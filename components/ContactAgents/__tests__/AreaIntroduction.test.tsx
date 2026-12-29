// @vitest-environment jsdom
import React, { StrictMode } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SampleIntake } from '@/app/hubspot-intake-fixture/SampleIntake';
import { AreaAgentChooser, AreaIntroduction, type AreaChoice, type PublicAgentChoice } from '../AreaIntroduction';

afterEach(cleanup);

const first = { key: 'first', name: 'Boulder', state: 'CO' };
const second = { key: 'second', name: 'Denver', state: 'CO' };
const choices = [first, second];

function view(areas: AreaChoice[], agentKey = 'agent-a', initialAreaKey = first.key) {
  return (
    <StrictMode>
      <AreaIntroduction agentKey={agentKey} choices={areas} initialAreaKey={initialAreaKey}
        renderIntake={area => <input aria-label="Draft" placeholder={area.name} />} />
    </StrictMode>
  );
}

const draft = () => screen.getByRole<HTMLInputElement>('textbox');
const select = () => screen.getByRole<HTMLSelectElement>('combobox');
const choose = (key: string) => fireEvent.change(select(), { target: { value: key } });
const typeDraft = () => fireEvent.change(draft(), { target: { value: 'Example draft' } });

describe('area introduction', () => {
  it('prefills once and preserves a user choice and draft through benign updates', () => {
    const { rerender } = render(view(choices));
    expect(draft().placeholder).toBe('Boulder');
    choose(second.key);
    typeDraft();
    rerender(view([{ ...second }, { ...first, name: 'Another city' }]));
    expect(select().value).toBe(second.key);
    expect(draft().value).toBe('Example draft');
    choose(first.key);
    expect(draft().value).toBe('');
  });

  it.each([
    { reason: 'raw label change', next: [{ ...first, name: 'BOULDER' }] },
    { reason: 'removed', next: [second] },
    { reason: 'empty list', next: [] },
    { reason: 'ambiguous key', next: [first, { ...second, key: first.key }] },
    { reason: 'reused key with new state', next: [{ ...first, state: 'FL' }] },
    { reason: 'reused key with new name', next: [{ ...first, name: 'Other' }] },
  ])('forgets selection and draft after $reason', ({ next }) => {
    const { rerender } = render(view(choices));
    typeDraft();
    rerender(view(next));
    expect(screen.queryByRole('textbox')).toBeNull();
    rerender(view(choices));
    expect(select().value).toBe('');
    expect(screen.queryByRole('textbox')).toBeNull();
    choose(first.key);
    expect(draft().value).toBe('');
  });

  it('does not activate an initial choice that was unavailable on mount', () => {
    const { rerender } = render(view([second]));
    rerender(view(choices));
    expect(select().value).toBe('');
  });

  it('clears the user selection on an agent switch and return', () => {
    const { rerender } = render(view(choices));
    choose(second.key);
    typeDraft();
    rerender(view(choices, 'agent-b'));
    expect(screen.queryByRole('textbox')).toBeNull();
    rerender(view(choices));
    expect(select().value).toBe('');
    choose(second.key);
    expect(draft().value).toBe('');
  });

  it.each([
    [{ ...first, name: '   ' }], [{ ...first, name: '\u200b' }],
    [{ ...first, state: 'ZZ' }], [{ ...first, state: 'co' }], [{ ...first, state: 'ﬂ' }],
    [first, { ...second, name: ' bOULDer ' }], [first, { ...second, key: ' first ' }],
  ].map(areas => ({ areas })))('blocks invalid or indistinguishable choices %#', ({ areas }) => {
    render(view(areas));
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByRole('status').textContent).toContain('request a match');
  });

  it.each([
    { agentKey: null }, { agentKey: '\u200b' }, { agentKey: ' agent-a ' },
    { choices: null }, { choices: {} }, { choices: [null, second] },
    { choices: Array<AreaChoice>(2) }, { choices: [first, ...Array<AreaChoice>(1)] },
    { choices: [{ ...first, key: '\u200b' }], initialAreaKey: '\u200b' },
    { choices: [first, { ...second, key: 'second\u200d' }] },
    { choices: [first, { ...second, key: '../second' }] },
    { initialAreaKey: '\u200b' },
  ])('fails closed on malformed runtime props %#', patch => {
    const invalid = { agentKey: 'agent-a', choices, initialAreaKey: first.key, ...patch };
    const { rerender } = render(view(choices));
    typeDraft();
    rerender(view(invalid.choices as AreaChoice[], invalid.agentKey as string, invalid.initialAreaKey));
    expect(screen.getByRole('status').textContent).toContain('request a match');
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
    rerender(view(choices));
    expect(select().value).toBe('');
  });

  it('accepts the preview aliases without changing their values', () => {
    render(view([{ ...first, key: 'sample-boulder' }], 'example-agent', 'sample-boulder'));
    expect(select().value).toBe('sample-boulder');
    expect(draft().placeholder).toBe('Boulder');
  });

  it.each(['DC', 'PR'])('allows supported jurisdiction %s', state => {
    render(view([{ ...first, state }]));
    expect(select().value).toBe(first.key);
  });
});

describe('manual matching', () => {
  const match = () => fireEvent.click(screen.getByRole('button', { name: /Request a match/ }));
  const back = () => fireEvent.click(screen.getByRole('button', { name: /Back to|Cancel matching/ }));
  const assigned = vi.fn(() => <input aria-label="Assigned draft" />);
  const manual = vi.fn((state: string) => <input aria-label="Manual draft" placeholder={state} />);
  const listing = (areas: AreaChoice[], verifiedState?: string, agentKey = 'agent-a') => (
    <AreaIntroduction agentKey={agentKey} choices={areas} initialAreaKey={first.key}
      renderIntake={assigned} matching={{ contextKey: 'public-listing', verifiedState, render: manual }}>
      <p>Selected profile</p>
    </AreaIntroduction>
  );

  const consumer = (contextKey: string, areas: AreaChoice[] = [], label = 'Match') => (
    <AreaIntroduction agentKey="agent-a" choices={areas} renderIntake={assigned}
      matching={{ contextKey, verifiedState: 'CO', render: state => <input aria-label={label} placeholder={state} /> }} />
  );

  it('revokes an empty listing draft on malformed data without serializing it', () => {
    const { rerender } = render(consumer('public-a'));
    match();
    typeDraft();
    const malformed = { ...first, state: 'ZZ', toJSON() { throw new Error('Unexpected serialization'); } };
    rerender(consumer('public-a', [malformed]));
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    rerender(consumer('public-a'));
    expect(screen.queryByRole('textbox')).toBeNull();
    match();
    expect(draft().value).toBe('');
  });

  it('preserves drafts across new callbacks but revokes them for a different consumer', () => {
    const { rerender } = render(consumer('public-a'));
    match();
    typeDraft();
    rerender(consumer('public-a', [], 'Updated'));
    expect(screen.getByLabelText('Updated')).toBe(draft());
    expect(draft().value).toBe('Example draft');
    rerender(consumer('public-b', [], 'Other'));
    expect(screen.queryByRole('textbox')).toBeNull();
    match();
    expect(draft().value).toBe('');
  });

  it.each(['', ' ', '../invalid', undefined, null])('drops a revoked matching context %s', key => {
    const { rerender } = render(consumer('public-a', choices));
    match();
    typeDraft();
    rerender(consumer(key as string, choices));
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    rerender(consumer('public-a', choices));
    expect(screen.queryByRole('textbox')).toBeNull();
    match();
    expect(draft().value).toBe('');
  });

  it('offers an explicit state-only action without an eligible agent', () => {
    assigned.mockClear();
    manual.mockClear();
    render(listing([], 'PR'));
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(manual).not.toHaveBeenCalled();
    match();
    expect(manual.mock.calls).toEqual([['PR']]);
    expect(screen.queryByText('Selected profile')).toBeNull();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(assigned).not.toHaveBeenCalled();
    back();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('lets an unserved visitor choose a state without using an agent or area', () => {
    assigned.mockClear();
    render(listing([]));
    match();
    expect(select().value).toBe('');
    expect(screen.queryByRole('textbox')).toBeNull();
    choose('PR');
    expect(draft().placeholder).toBe('PR');
    expect(assigned).not.toHaveBeenCalled();
  });

  it.each([undefined, 'ZZ'])('requires a valid choice without trusted state %s', state => {
    render(listing(choices, state));
    typeDraft();
    assigned.mockClear();
    match();
    expect(select().value).toBe('');
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByText('Selected profile')).toBeNull();
    choose('DC');
    expect(draft().placeholder).toBe('DC');
    expect(draft().value).toBe('');
    typeDraft();
    choose('CO');
    expect(draft().value).toBe('');
    const invalid = new Option('Invalid', 'ZZ');
    select().add(invalid);
    choose('ZZ');
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(assigned).not.toHaveBeenCalled();
    back();
    expect(select().value).toBe('');
    choose(first.key);
    expect(draft().value).toBe('');
  });

  it.each([
    { areas: choices, state: 'DC', agent: 'agent-a' },
    { areas: choices, state: 'CO', agent: 'agent-b' },
    { areas: [], state: 'CO', agent: 'agent-a' },
  ])('revokes manual drafts after a context change %#', ({ areas, state, agent }) => {
    const { rerender } = render(listing(choices, 'CO'));
    match();
    typeDraft();
    rerender(listing([...choices].reverse(), 'CO'));
    expect(draft().value).toBe('Example draft');
    rerender(listing(areas, state, agent));
    expect(screen.queryByRole('textbox')).toBeNull();
    rerender(listing(choices, 'CO'));
    expect(select().value).toBe('');
    match();
    expect(draft().value).toBe('');
  });

  it('requires an explicit location-first choice and clears review on switch, cancellation and staff entry', () => {
    const { container } = render(<SampleIntake />);
    const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
    const enter = () => click('Start with a location');
    const review = () => click('Review sample request');
    review();
    enter();
    expect(screen.getByRole('group', { name: 'Choose an agent in Boulder, CO' })).toBeTruthy();
    expect(screen.getAllByRole('button', { pressed: false })).toHaveLength(2);
    expect(screen.queryByText('Sample contact details')).toBeNull();
    click('Casey Example');
    review();
    expect(screen.getByText('Requested agent · Casey Example')).toBeTruthy();
    expect(screen.getByText('Alex Example - Boulder, CO')).toBeTruthy();
    expect(container.querySelector('select,input,textarea,form,iframe,a')).toBeNull();
    click('Jordan Reed');
    expect(screen.queryByText(/Requested agent/)).toBeNull();
    review();
    expect(screen.getByText('Requested agent · Jordan Reed')).toBeTruthy();
    expect(screen.getByText('Alex Example - Boulder, CO')).toBeTruthy();
    click('Cancel location selection');
    expect(select().value).toBe('');
    expect(screen.queryByText('Sample contact details')).toBeNull();
    enter();
    expect(screen.getAllByRole('button', { pressed: false })).toHaveLength(2);
    click('Casey Example');
    review();
    click('Show area without an agent');
    expect(container.textContent).not.toMatch(/Jordan Reed|Casey Example|Boulder|Alex Example/);
  });

  it('reviews the fixed sample without carrying a selected profile or collecting personal details', () => {
    const { container } = render(<SampleIntake />);
    const review = () => fireEvent.click(screen.getByRole('button', { name: 'Review sample request' }));
    review();
    expect(screen.getByText('Alex Example - Boulder, CO')).toBeTruthy();
    match();
    expect(container.textContent).not.toMatch(/Jordan Reed|Boulder|Denver|Alex Example -/);
    expect(container.querySelector('input,textarea,form,iframe,a,select')).toBeNull();
    review();
    expect(screen.getByText('Alex Example - CO')).toBeTruthy();
    expect(screen.getByText('Manual matching · No agent selected')).toBeTruthy();
    back();
    expect(select().value).toBe('');
    expect(screen.queryByText('Alex Example - CO')).toBeNull();
  });
});

describe('verified matching-only Area without a card', () => {
  const areaContext = {
    verified: true, availability: 'administrative-only', area: first, contextKey: 'request-a', revision: 'v1',
  } as const;
  const manual = vi.fn((state: string) => <input aria-label="Manual draft" placeholder={state} />);
  const matching = { contextKey: 'request-a', areaKey: first.key, revision: 'v1', verifiedState: 'CO', render: manual };
  const entry = (patch: Record<string, unknown> = {}) => (
    <AreaIntroduction key="area-entry" matchingOnly={areaContext} matching={matching} {...patch} />
  );
  const start = () => fireEvent.click(screen.getByRole('button', { name: 'Request a match' }));

  it('shows the verified Area and starts only the fixed-state renderer after an explicit choice', () => {
    manual.mockClear();
    const { container } = render(entry());
    expect(screen.getByText('Boulder, CO')).toBeTruthy();
    expect(manual).not.toHaveBeenCalled();
    expect(container.querySelector('input,select,a,img,form')).toBeNull();
    start();
    expect(manual.mock.calls).toEqual([['CO']]);
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.getByText('Boulder, CO')).toBeTruthy();
    typeDraft();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel matching' }));
    start();
    expect(draft().value).toBe('');
  });

  it.each([
    { matchingOnly: null }, { matchingOnly: undefined }, { matching: null },
    ...[{ verified: false }, { availability: 'unknown' }, { area: null }, { revision: 'old' },
      { contextKey: 'other' }, { agentKey: 'admin' }, { area: { ...first, name: ' ' } },
      { area: { ...first, key: 'other' } }, { area: { ...first, state: 'AZ' } },
    ].map(patch => ({ matchingOnly: { ...areaContext, ...patch } })),
    { matching: { ...matching, verifiedState: undefined } }, { matching: { ...matching, render: null } },
    { matching: { ...matching, verifiedState: 'ZZ' }, matchingOnly: { ...areaContext, area: { ...first, state: 'ZZ' } } },
    { agentKey: 'admin' }, { choices }, { initialAreaKey: first.key }, { children: 'Profile' },
    { renderIntake: () => <p>Profile</p> },
  ])('withholds mixed, invalid or revoked context and clears drafts %#', patch => {
    const { rerender } = render(entry());
    start();
    typeDraft();
    rerender(entry(patch));
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByText('Profile')).toBeNull();
    rerender(entry());
    start();
    expect(draft().value).toBe('');
  });

  it.each([
    { area: second }, { area: { ...first, name: 'Boulder County' } },
    { area: { ...first, state: 'AZ' } }, { revision: 'v2' }, { contextKey: 'request-b' },
  ])('keeps stable callbacks independent of draft scope and resets on changed context %#', patch => {
    const { rerender } = render(entry());
    start();
    typeDraft();
    rerender(entry({ matching: { ...matching, render: () => <input aria-label="Updated" /> } }));
    expect(draft().value).toBe('Example draft');
    const next = { ...areaContext, ...patch };
    rerender(entry({ matchingOnly: next, matching: { ...matching, revision: next.revision,
      contextKey: next.contextKey, verifiedState: next.area.state, areaKey: next.area.key } }));
    expect(screen.queryByRole('textbox')).toBeNull();
    start();
    expect(draft().value).toBe('');
    expect(draft().placeholder).toBe(next.area.state);
  });
});

describe('public agent choices for one Area', () => {
  const one = { alias: 'public-one', displayName: 'Casey Example', area: first };
  const two = { alias: 'public-two', displayName: 'Casey Example Jr.', area: first };
  const clickSecond = () => fireEvent.click(screen.getByRole('button', { name: two.displayName }));

  it('passes the exact second alias and Area for overlapping names and resets on context changes', () => {
    const handoff = vi.fn((_choice: PublicAgentChoice) => <input aria-label="Draft" />);
    const chooser = (contextKey = 'start', area = first, alias = two.alias) => (
      <AreaAgentChooser contextKey={contextKey} area={area} choices={[{ ...one, area }, { ...two, area, alias }]}
        renderIntake={choice => handoff(choice)} />
    );
    const { container, rerender } = render(chooser());
    expect(handoff).not.toHaveBeenCalled();
    clickSecond();
    expect(handoff).toHaveBeenLastCalledWith(two);
    expect(container.innerHTML).not.toMatch(/public-one|public-two/);
    typeDraft();
    rerender(chooser());
    expect(draft().value).toBe('Example draft');
    fireEvent.click(screen.getByRole('button', { name: one.displayName }));
    expect(handoff).toHaveBeenLastCalledWith(one);
    expect(draft().value).toBe('');
    for (const next of [chooser('next'), chooser('next', second), chooser('next', second, 'replacement')]) {
      clickSecond();
      typeDraft();
      rerender(next);
      expect(screen.queryByRole('textbox')).toBeNull();
      expect(screen.getAllByRole('button', { pressed: false })).toHaveLength(2);
    }
    clickSecond();
    expect(handoff).toHaveBeenLastCalledWith({ ...two, area: second, alias: 'replacement' });
  });

  it.each([
    { ...two, alias: one.alias }, { ...two, alias: '' }, { ...two, displayName: ' CASEY  Example ' },
    { ...two, area: second }, { ...two, area: { ...first, state: 'CA' } },
  ])('revokes an ambiguous or conflicting projection with no automatic recovery %#', conflict => {
    const handoff = vi.fn(() => <span>Review</span>);
    const chooser = (choice: PublicAgentChoice) =>
      <AreaAgentChooser contextKey="request" area={first} choices={[one, choice]} renderIntake={handoff} />;
    const { rerender } = render(chooser(two));
    clickSecond();
    handoff.mockClear();
    rerender(chooser(conflict));
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByText('Review')).toBeNull();
    rerender(chooser(two));
    expect(handoff).not.toHaveBeenCalled();
  });
});
