import { afterEach, expect, it, vi } from 'vitest';
import { referralStates } from '@/lib/analytics/referral-scope';
import { getBuyerStateGuides } from '../buyer-guides';
import { getAllBlogs } from '../mdx';
import { buyerMarketEnabled, buyerStates } from '../market-release';
import markets from '../referral-markets.json';
import { resolveBlogSubjectState } from '../state';

vi.mock('server-only', () => ({}));
afterEach(() => vi.unstubAllEnvs());

it('maps every reviewed referral to its published article, controls and directory entries', async () => {
  const states = Object.keys(markets);
  vi.stubEnv('NEXT_PUBLIC_BUYER_MARKETS', states.join(','));
  const posts = new Map((await getAllBlogs()).map(post => [post.slug, post]));
  const directories = new Map(states.map(state => [state, getBuyerStateGuides(state).map(post => post.slug)]));
  const reviewed = Object.values(markets).flat();
  expect(new Set(reviewed).size).toBe(60);
  expect(reviewed).toHaveLength(60);
  expect(buyerMarketEnabled('national')).toBe(false);
  let count = 0;
  for (const [subject, slugs] of Object.entries(markets)) {
    for (const slug of slugs) {
      const post = posts.get(slug)!;
      expect(resolveBlogSubjectState(post)?.stateSlug, slug).toBe(subject);
      const choices = referralStates(slug);
      expect(choices).toEqual(buyerStates(slug, subject));
      expect(choices[0]).toBe(subject);
      for (const [directory, entries] of directories) {
        const hits = entries.filter(s => s === slug).length;
        expect(hits, slug + ' in ' + directory).toBe(Number(choices.includes(directory)));
        count += hits;
      }
    }
  }
  expect(count).toBe(63);
});

it.each(['', 'georgia', 'alabama', 'florida', 'national'])('keeps unapproved routes dark with "%s"', list => {
  vi.stubEnv('NEXT_PUBLIC_BUYER_MARKETS', list);
  for (const slug of markets.georgia.filter(s => s.includes('fort-benning'))) {
    expect(referralStates(slug)).toEqual([]);
  }
  expect(referralStates('pcs-to-maxwell-afb-montgomery-2026-guide')).toEqual(['alabama']);
  expect(referralStates('alabama-military-bases')).toEqual(list === 'alabama' ? ['alabama'] : []);
  expect(referralStates('offutt-afb-pcs-guide-2025')).toEqual([]);
  expect(referralStates('unknown-blog')).toEqual([]);
});

it('keeps recommendations local and supplements short lists with practical guides', async () => {
  const { relatedForReader } = await import('../related-buyers');
  vi.stubEnv('NEXT_PUBLIC_BUYER_MARKETS', Object.keys(markets).join(','));
  const all = await getAllBlogs();
  const get = (slug: string) => relatedForReader(all, all.find(post => post.slug === slug)!);
  for (const post of Object.values(markets).flat()) {
    const cards = get(post);
    expect(cards, post).toHaveLength(4);
    expect(new Set(cards.map(card => card.mainImage?.src)).size).toBe(4);
    expect(cards.every(card => card.slug !== post)).toBe(true);
    const approved = referralStates(post);
    for (const item of cards) {
      const subject = resolveBlogSubjectState(item)?.stateSlug;
      if (subject) expect(referralStates(item.slug).some(state => approved.includes(state)), item.slug).toBe(true);
    }
  }
  expect(get('what-military-bases-are-in-indiana')[0]?.slug).toBe('indiana-veteran-property-tax-exemptions-2026');
  expect(get('pcs-to-fort-benning-2026-guide').map(card => card.slug)).toEqual(expect.arrayContaining([
    'best-places-to-live-near-fort-benning', 'living-near-fort-benning-local-guide',
    'what-military-bases-are-in-georgia', 'alabama-military-bases',
  ]));
  vi.stubEnv('NEXT_PUBLIC_BUYER_MARKETS', 'alabama');
  expect(get('alabama-military-bases').some(card => card.slug.includes('fort-benning'))).toBe(false);
});
