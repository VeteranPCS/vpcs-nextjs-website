// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { AgentDestination } from '@/app/hubspot-intake-fixture/AgentDestination';
import { SampleIntake } from '@/app/hubspot-intake-fixture/SampleIntake';

afterEach(cleanup);
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const review = () => click('Review sample request');
const summary = () => within(screen.getByLabelText('Selected introduction'));

describe('offline introduction display', () => {
  it('renders the supplied destination independently of coverage and removes stale values', () => {
    const { rerender, container } = render(
      <AgentDestination display={{ agent: 'Casey Example', destination: 'Longmont, CO' }} />,
    );
    expect(summary().getByText('Longmont, CO')).toBeTruthy();
    rerender(<AgentDestination display={{ agent: 'Jordan Reed', destination: 'CO' }} />);
    expect(summary().getByText('Jordan Reed')).toBeTruthy();
    expect(summary().getByText('CO')).toBeTruthy();
    expect(container.textContent).not.toMatch(/Longmont|Casey/);
  });

  it('shows a selected agent with state alone before and after review and clears it on fallback', () => {
    const { container } = render(<SampleIntake />);
    expect(summary().getByText('Boulder, CO')).toBeTruthy();
    review();
    click('Show agent with state only');
    expect(summary().getByText('Jordan Reed')).toBeTruthy();
    expect(summary().getByText('CO')).toBeTruthy();
    expect(screen.queryByText(/Alex Example -/)).toBeNull();
    expect(container.textContent).not.toMatch(/Boulder|Denver|No agent selected/i);
    review();
    expect(screen.getByText('Alex Example - CO')).toBeTruthy();
    expect(screen.getByText('Requested agent · Jordan Reed')).toBeTruthy();
    expect(container.textContent).not.toMatch(/Boulder|Denver|No agent selected/i);
    expect(container.querySelector('input,textarea,form,iframe,a')).toBeNull();
    click('Show area without an agent');
    expect(screen.queryByLabelText('Selected introduction')).toBeNull();
    expect(container.textContent).not.toMatch(/Jordan Reed|Alex Example/);
    click('Request a match');
    review();
    expect(screen.getByText('Staff matching · No agent selected')).toBeTruthy();
    expect(screen.getByText('Alex Example - CO')).toBeTruthy();
    click('Show agent example');
    expect(screen.queryByLabelText('Selected introduction')).toBeNull();
    expect(screen.queryByText(/Alex Example -/)).toBeNull();
  });

  it('resets review on changes to the selected example, agent and manual matching', () => {
    render(<SampleIntake />);
    review();
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'sample-denver' } });
    expect(summary().getByText('Denver, CO')).toBeTruthy();
    expect(screen.queryByText(/Alex Example -/)).toBeNull();
    review();
    expect(screen.getByText('Alex Example - Denver, CO')).toBeTruthy();
    click('Request a match instead');
    expect(screen.queryByLabelText('Selected introduction')).toBeNull();
    review();
    expect(screen.getByText('Manual matching · No agent selected')).toBeTruthy();
    click('Start with a location');
    expect(screen.queryByLabelText('Selected introduction')).toBeNull();
    click('Casey Example');
    expect(summary().getByText('Casey Example')).toBeTruthy();
    expect(summary().getByText('Boulder, CO')).toBeTruthy();
    review();
    click('Jordan Reed');
    expect(summary().queryByText('Casey Example')).toBeNull();
    expect(summary().getByText('Jordan Reed')).toBeTruthy();
    expect(screen.queryByText(/Alex Example -/)).toBeNull();
    click('Show agent with state only');
    click('Back to agent selection');
    expect(screen.queryByLabelText('Selected introduction')).toBeNull();
    expect(screen.queryByText('Sample contact details')).toBeNull();
  });
});
