import { afterEach, describe, expect, it, vi } from 'vitest';
import { BUYER_FINDER_SLUG } from '@/lib/blog/buyer-finder-path';

vi.mock('server-only', () => ({}));
// Sanity-backed state list is external; the invariants under test are the blog
// URL sets, which come from the local MDX corpus.
vi.mock('@/services/stateService', () => ({
  default: { fetchStateList: vi.fn(async () => ['alabama', 'georgia'].map(current => ({
    state_slug: { current }, _updatedAt: '2026-02-19T00:00:00.000Z',
  }))) },
}));

import sitemap from '@/app/sitemap';
import { BLOG_COMPONENTS } from '@/lib/blog/components';
import { BLOG_CATEGORY_PAGE_SIZE, getAllBlogs, pageCount } from '@/lib/blog/mdx';
import { HOW_IT_WORKS_SECTIONS, MOVE_IN_BONUS } from '@/lib/content/how-it-works';
import { SITE_URL } from '@/lib/siteUrl';

describe('sitemap blog invariants', () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); });
  const finder = '/blog/' + BUYER_FINDER_SLUG;
  const published = '2027-02-09T14:00:00.000Z';
  async function dates() {
    return new Map((await sitemap()).map(item =>
      [item.url.slice(SITE_URL.length), item.lastModified && new Date(item.lastModified).toISOString()]));
  }

  it('uses only verified, enabled HTML releases and preserves unaffected sources', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2027-03-01T00:00:00Z'));
    vi.stubEnv('NEXT_PUBLIC_BUYER_MARKETS', '');
    vi.stubEnv('VPCS_BUYER_ACTIVATIONS', JSON.stringify({
      '/alabama': published, '/georgia': published, [finder]: published,
    }));
    const before = await dates();
    vi.stubEnv('NEXT_PUBLIC_BUYER_MARKETS', 'alabama,national');
    const after = await dates();
    expect(after.size).toBe(before.size);
    expect([...after].filter(([path, date]) => before.get(path) !== date).sort())
      .toEqual([['/alabama', published], [finder, published]]);
    expect(after.get('/georgia')).toBe('2026-02-19T00:00:00.000Z');
    expect(after.get(finder + '/page.md')).toBe(before.get(finder));
    vi.stubEnv('VPCS_BUYER_ACTIVATIONS', JSON.stringify({ '/alabama': '2025-12-31T00:00:00.000Z' }));
    expect((await dates()).get('/alabama')).toBe(before.get('/alabama'));
  });

  it('omits unverified dates and rejects malformed or scheduled activations', async () => {
    vi.stubEnv('NEXT_PUBLIC_BUYER_MARKETS', 'all');
    vi.stubEnv('VPCS_BUYER_ACTIVATIONS', '');
    const result = await dates();
    for (const path of [finder, '/alabama']) {
      expect(result.has(path)).toBe(true);
      expect(result.get(path)).toBeUndefined();
    }
    for (const value of ['[]', 'null', '{"/alabama":"invalid"}', '{"/alabama":"2999-01-01T00:00:00.000Z"}']) {
      vi.stubEnv('VPCS_BUYER_ACTIVATIONS', value);
      await expect(sitemap()).rejects.toThrow();
    }
  });
  async function build() {
    const entries = await sitemap();
    return { entries, urls: new Set(entries.map((entry) => entry.url)) };
  }

  it('includes /blog', async () => {
    const { urls } = await build();
    expect(urls.has(`${SITE_URL}/blog`)).toBe(true);
  });

  it('derives /how-it-works lastModified from the how-it-works content docs', async () => {
    const { entries } = await build();
    const entry = entries.find((item) => item.url === `${SITE_URL}/how-it-works`);
    expect(entry).toBeDefined();
    // Max _updatedAt across the seven section docs + the moveInBonus doc
    // (2026-07-20 at the time of writing), not the old hardcoded static date.
    const expected = Math.max(
      ...HOW_IT_WORKS_SECTIONS.map((doc) => new Date(doc._updatedAt).getTime()),
      new Date(MOVE_IN_BONUS._updatedAt).getTime(),
    );
    expect(new Date(entry!.lastModified as string | Date).getTime()).toBe(expected);
    // Guards the regression back to the static fallback date.
    expect(expected).toBeGreaterThan(new Date('2026-06-18T00:00:00.000Z').getTime());
  });

  it('includes every post URL and its .md twin', async () => {
    const [{ urls }, blogs] = await Promise.all([build(), getAllBlogs()]);
    expect(blogs.length).toBeGreaterThan(300);
    for (const post of blogs) {
      expect(urls.has(`${SITE_URL}/blog/${post.slug}`), `missing /blog/${post.slug}`).toBe(true);
      expect(
        urls.has(`${SITE_URL}/blog/${post.slug}/page.md`),
        `missing /blog/${post.slug}/page.md`,
      ).toBe(true);
    }
  });

  it('never dates the HTML or Markdown before the public article or its last revision', async () => {
    vi.stubEnv('NEXT_PUBLIC_BUYER_MARKETS', '');
    const [actual, blogs] = await Promise.all([dates(), getAllBlogs()]);
    for (const post of blogs) {
      const date = new Date(Math.max(Date.parse(post.publishedAt), Date.parse(post.updatedAt ?? post.publishedAt)));
      const path = '/blog/' + post.slug;
      for (const suffix of ['', '/page.md']) {
        expect(actual.get(path + suffix), path + suffix).toBe(date.toISOString());
      }
    }
  });

  it('includes every category hub and its full page/N range, and nothing beyond', async () => {
    const [{ urls }, blogs] = await Promise.all([build(), getAllBlogs()]);
    for (const component of BLOG_COMPONENTS) {
      const posts = blogs.filter((post) => post.component === component.label);
      const hubUrl = `${SITE_URL}/blog/category/${component.slug}`;
      if (posts.length === 0) {
        expect(urls.has(hubUrl)).toBe(false);
        continue;
      }
      expect(urls.has(hubUrl), `missing hub ${component.slug}`).toBe(true);
      const totalPages = pageCount(posts.length, BLOG_CATEGORY_PAGE_SIZE);
      for (let page = 2; page <= totalPages; page += 1) {
        expect(urls.has(`${hubUrl}/page/${page}`), `missing ${component.slug} page ${page}`).toBe(true);
      }
      expect(urls.has(`${hubUrl}/page/1`)).toBe(false);
      expect(urls.has(`${hubUrl}/page/${totalPages + 1}`)).toBe(false);
    }
  });

  it('includes the all-posts archive /blog/page/2..N, and nothing beyond', async () => {
    const [{ urls }, blogs] = await Promise.all([build(), getAllBlogs()]);
    const totalPages = pageCount(blogs.length, BLOG_CATEGORY_PAGE_SIZE);
    expect(totalPages).toBeGreaterThanOrEqual(2);
    for (let page = 2; page <= totalPages; page += 1) {
      expect(urls.has(`${SITE_URL}/blog/page/${page}`), `missing /blog/page/${page}`).toBe(true);
    }
    // Page 1 is /blog itself and must never be listed as /blog/page/1.
    expect(urls.has(`${SITE_URL}/blog/page/1`)).toBe(false);
    expect(urls.has(`${SITE_URL}/blog/page/${totalPages + 1}`)).toBe(false);
  });
});
