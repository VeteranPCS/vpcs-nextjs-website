import { describe, it, expect, afterEach, vi } from 'vitest';
import {buyerMarketEnabled,buyerStates,relatedBorderGuides} from '../market-release';

afterEach(()=>vi.unstubAllEnvs());
describe('buyer release boundaries',()=>{
  it('never activates a state or the finder by default',()=>{
    vi.stubEnv('NEXT_PUBLIC_BUYER_MARKETS',undefined);
    expect(buyerMarketEnabled('national')).toBe(false);
    expect(buyerStates('alabama-military-bases','alabama')).toEqual([]);
  });
  it('requires both states, even when the article defaults to a single state',()=>{
    const slug='best-places-to-live-near-fort-benning';
    vi.stubEnv('NEXT_PUBLIC_BUYER_MARKETS','georgia, national');
    expect(buyerStates(slug,'georgia')).toEqual([]);
    expect(relatedBorderGuides('georgia')).not.toContain(slug);
    expect(buyerMarketEnabled('national')).toBe(true);
    vi.stubEnv('NEXT_PUBLIC_BUYER_MARKETS','alabama, georgia');
    expect(buyerStates(slug,'georgia')).toEqual(['georgia','alabama']);
    expect(relatedBorderGuides('alabama')).toContain(slug);
    expect(buyerStates('alabama-military-bases','alabama')).toEqual(['alabama']);
    expect(buyerStates('national-resource',null)).toEqual([]);
    expect(buyerMarketEnabled('national')).toBe(false);
  });
});
