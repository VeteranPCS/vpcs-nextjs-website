// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import BuyerFinder from '@/components/Blog/BuyerFinder';
import { getBuyerDestinations, getBuyerStateGuides } from '@/lib/blog/buyer-guides';
import { buyerDestinations } from '@/lib/blog/buyer-destinations';
import { getRegistryPost, getStateGuidePosts } from '@/lib/blog/registry';

let destinations: ReturnType<typeof getBuyerDestinations>;
beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_BUYER_MARKETS','all');
  destinations = getBuyerDestinations();
});
afterEach(() => { cleanup(); vi.unstubAllEnvs(); });

describe('nationwide buyer finder', () => {
  it('retains the public state articles and gives each installation a unique, crawlable local destination', () => {
    const { states, installations } = destinations;
    expect(states).toHaveLength(50);
    expect(new Set(installations.flatMap(row => row.states)).size).toBe(50);
    expect(new Set(installations.map(row => row.id)).size).toBe(installations.length);
    const stateSet = new Set(states.map(s => s.slug));
    for (const [codes, , , , slug] of buyerDestinations) {
      expect(getRegistryPost(slug)?.url).toBe('/blog/' + slug);
      expect(codes.every(code => states.some(s => s.code === code))).toBe(true);
    }
    const el = document.createElement('div');
    el.innerHTML = renderToStaticMarkup(<BuyerFinder destinations={destinations} />);
    expect(el.querySelectorAll('[role="search"] :disabled')).toHaveLength(3);
    expect(el.querySelectorAll('a[data-buyer-link=state]')).toHaveLength(50);
    expect(el.querySelectorAll('details a[data-buyer-link=installation]')).toHaveLength(installations.length);
    for (const row of installations) {
      expect(row.states.every(s => stateSet.has(s))).toBe(true);
      expect(row.href).toMatch(/^\/blog\/[a-z0-9-]+$/);
      expect(el.querySelector('a[data-installation-id="' + row.id + '"]')?.getAttribute('href')).toBe(row.href);
    }
  });

  it('preserves all published state mappings, adds missing installation links and deduplicates guides', () => {
    for (const { slug, href } of destinations.states) {
      const guides = getBuyerStateGuides(slug);
      expect(guides[0]?.url).toBe(href);
      expect(new Set(guides.map(p => p.slug)).size).toBe(guides.length);
      for (const post of getStateGuidePosts(slug, Infinity)) {
        if (post.publishedAt && Date.parse(post.publishedAt) > Date.now()) continue;
        expect(guides).toContain(post);
      }
    }
    expect(getBuyerStateGuides('FL').some(p => p.slug.startsWith('pcsing-to-eglin'))).toBe(true);
    expect(getBuyerStateGuides('alabama').map(p => p.slug)).toContain('huntsville-redstone-bah-2026-buy-vs-rent');
    expect(destinations.installations.filter(x=>x.city==='Mobile')).toHaveLength(2);
    expect(getBuyerStateGuides('mystery')).toEqual([]);
  });

  it('keeps a shared PCS guide out of single-state indexes even through the registry', () => {
    vi.stubEnv('NEXT_PUBLIC_BUYER_MARKETS','alabama,national');
    expect(getBuyerStateGuides('alabama').some(p => p.slug.includes('fort-benning'))).toBe(false);
    expect(getBuyerDestinations().installations.some(p => p.id === 'fort-benning')).toBe(false);
    vi.stubEnv('NEXT_PUBLIC_BUYER_MARKETS','georgia');
    expect(getBuyerStateGuides('georgia').some(p => p.slug.includes('fort-benning'))).toBe(false);
  });

  it('matches former names, cross-border markets and services without disclosing raw search terms', () => {
    const { container } = render(<BuyerFinder destinations={destinations} />);
    const events: unknown[] = [];
    container.addEventListener('vpcs:finder-filter', event => events.push((event as CustomEvent).detail));
    const input = screen.getByRole('searchbox');
    expect(input.hasAttribute('disabled')).toBe(false);
    fireEvent.change(input, { target: { value: 'Ft. Moore' } });
    expect(events).toEqual([]);
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.blur(input);
    fireEvent.change(screen.getByLabelText('State'), { target: { value: 'alabama' } });
    fireEvent.change(screen.getByLabelText('Branch'), { target: { value: 'Army' } });
    expect(screen.getByRole('link', { name: /Fort Benning/ }).getAttribute('href')).toBe('/blog/pcs-to-fort-benning-2026-guide');
    expect(events).toEqual([{ filter: 'search' }, { filter: 'state' }, { filter: 'branch' }]);
    fireEvent.change(input, { target: { value: 'No such guide' } });
    expect(screen.getByRole('status').textContent).toContain('0 installations');
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(document.activeElement).toBe(input);
    fireEvent.change(input, { target: { value: 'Montgomery' } });
    expect(screen.getByRole('link', { name: /Maxwell/ })).toBeTruthy();
  });

  it.each([
    ['Fort Liberty', 'Fort Bragg'], ['Fort Cavazos', 'Fort Hood'], ['Ft. Gregg-Adams', 'Fort Lee'],
    ['Grissom', 'Grissom Air Reserve Base'], ['JBLM', 'Joint Base Lewis-McChord'],
    ['Eglin Air Force Base', 'Eglin AFB'], ['Phenix City', 'Fort Benning'],
  ])('resolves %s to %s', (query, name) => {
    render(<BuyerFinder destinations={destinations} />);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: query } });
    expect(screen.getByRole('link', { name: new RegExp(name) })).toBeTruthy();
  });
});
