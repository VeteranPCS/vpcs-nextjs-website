// @vitest-environment jsdom
import { beginBuyerVisit, clearBuyerVisit } from '../visitor';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import VaLoanCalculatorPage from '@/app/(site)/va-loan-calculator/page';
import MovingBonus from '@/components/PcsResources/MovingBonusCalculator/MovingBonusCalculator';
import BAHCalculator from '@/components/BAHCalculator';
import { committedView } from '../measurement';

const sdk = vi.hoisted(() => ({ capture: vi.fn(), has_opted_out_capturing: vi.fn(() => false) }));
vi.mock('posthog-js', () => ({ default: sdk }));
vi.mock('react-chartjs-2', () => ({ Line: () => null, Doughnut: () => null }));
const legacy = vi.hoisted(() => vi.fn(() => { throw Error('blocked legacy tag'); }));
vi.mock('@next/third-parties/google', () => ({ sendGTMEvent: legacy }));
const layer: { event: string }[] = [];
beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_VPCS_ANALYTICS_ENABLED', '1');
  vi.stubEnv('NEXT_PUBLIC_BUYER_MEASUREMENT_ENABLED', '1');
  vi.stubEnv('NEXT_PUBLIC_BUYER_IDENTITY_ROLLOUT', 'sitewide');
  vi.stubEnv('NEXT_PUBLIC_POSTHOG_ENABLE_LOCAL_CAPTURE', '1');
  vi.stubEnv('NEXT_PUBLIC_BUYER_MARKETS', 'all');
  vi.stubGlobal('dataLayer', layer);
  window.vpcsAnalyticsConsent = 'granted';
  beginBuyerVisit();
  layer.length = 0;
  sdk.capture.mockReset();
  sdk.has_opted_out_capturing.mockReturnValue(false);
  legacy.mockClear();
});
afterEach(() => {
  cleanup();
  clearBuyerVisit();
  delete window.vpcsAnalyticsConsent;
  history.replaceState(null, '', '/');
  committedView();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
describe('buyer calculators', () => {
  it('counts one adjusted estimate per activation, excluding defaults, invalid results and raw values', () => {
    vi.useFakeTimers();
    history.replaceState(null, '', '/va-loan-calculator');
    render(<VaLoanCalculatorPage />);
    const input = screen.getByLabelText('Home Value:');
    const adjust = (value: string) => {
      fireEvent.change(input, { target: { value } });
      act(() => vi.advanceTimersByTime(700));
    };
    act(() => vi.advanceTimersByTime(700));
    adjust('0');
    expect(layer).toHaveLength(0);
    adjust('375000');
    adjust('411990');
    expect(layer.map(e => e.event)).toEqual(['vpcs_va_loan_calculated']);
    expect(sdk.capture).toHaveBeenCalledOnce();
    expect(JSON.stringify([layer, sdk.capture.mock.calls])).not.toMatch(/375000|411990/);
  });
  it.each(['resources', 'how-it-works'] as const)('covers the %s bonus actions with no values', surface => {
    vi.useFakeTimers();
    history.replaceState(null, '', surface === 'resources' ? '/pcs-resources' : '/how-it-works');
    render(<MovingBonus surface={surface} />);
    const price = screen.getByRole('slider');
    fireEvent.change(price, {target:{value:'376000'}});
    act(() => vi.advanceTimersByTime(800));
    const link = screen.getByRole('link',{name:'Find an Agent'});
    link.addEventListener('click', e => e.preventDefault());
    fireEvent.click(link);
    expect(layer.map(e=>e.event)).toEqual(['vpcs_moving_bonus_calculated', 'vpcs_calculator_cta_clicked']);
    expect(JSON.stringify([layer,sdk.capture.mock.calls])).not.toMatch(/376000|bonus_amount|home_value|charity_amount/);
    window.vpcsAnalyticsConsent='denied';
    fireEvent.change(price, {target:{value:'460000'}});
    act(() => vi.advanceTimersByTime(800));
    fireEvent.click(link);
    expect(layer).toHaveLength(2);
    expect(sdk.capture).toHaveBeenCalledTimes(2);
  });
  it.each(['allowed', 'denied', 'unavailable', 'withdrawn'])('keeps a valid BAH estimate with permission %s and a blocked tag', async status => {
    if (status === 'denied') sdk.has_opted_out_capturing.mockReturnValue(true);
    if (status === 'unavailable') sdk.has_opted_out_capturing.mockImplementation(() => { throw Error('SDK blocked'); });
    history.replaceState(null, '', '/bah-calculator');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ success: true,
      data: { year: '2026', zipCode: '12345', rank: 'E05', mha: 'EXAMPLE', withDependents: 2901,
        withoutDependents: 2618, isValid: true } }) }));
    render(<BAHCalculator />);
    fireEvent.change(screen.getByLabelText('Pay Grade'), { target: { value: '5' } });
    fireEvent.change(screen.getByLabelText('Duty Station ZIP Code'), { target: { value: '12345' } });
    fireEvent.click(screen.getByRole('button', { name: 'Calculate My BAH' }));
    if (status === 'withdrawn') window.vpcsAnalyticsConsent = 'denied';
    expect((await screen.findByTestId('bah-monthly')).textContent).toBe('$2,618');
    const allowed = status === 'allowed' || status === 'unavailable';
    expect(legacy.mock.calls).toEqual(allowed ? [[{ event: 'bah_calculator_use' }]] : []);
    expect(layer.map(e => e.event)).toEqual(allowed ? ['vpcs_bah_calculator_used'] : []);
    expect(JSON.stringify(layer)).not.toMatch(/EXAMPLE|123|zip|E-5|2618/);
  });
});
