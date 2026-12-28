import fs from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { load } from 'cheerio';
import matter from 'gray-matter';
import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import InstallationMap from '@/components/Blog/mdx/InstallationMap';
import { articleIdentity } from '../article-identity';
import { installationMap, MAP_EDITION } from '../installation-map';
import { buildBlogPageMarkdown } from '../pageMarkdown';
import { publicationDates } from '../publication';
import type { BlogFrontmatter } from '../types';

vi.mock('server-only', () => ({}));

function post(slug: string) {
  const filepath = join(process.cwd(), 'content/blog', slug + '.mdx');
  const { data, content } = matter(fs.readFileSync(filepath));
  return { ...data as BlogFrontmatter, content, filepath };
}

describe('installation maps', () => {
  it.each(['indiana', 'georgia', 'california'])('renders the same places and resources in HTML and Markdown for %s', state => {
    const { locations } = installationMap(state);
    const source = post('what-military-bases-are-in-' + state);
    const $ = load(renderToStaticMarkup(<InstallationMap state={state}/>));
    const md = buildBlogPageMarkdown({ ...source, content: `<InstallationMap state="${state}" />` },
      { baseUrl: 'https://www.veteranpcs.com' });
    expect(new Set(locations.map(location => location.id)).size).toBe(locations.length);
    expect($('[data-map-surface]:not([data-map-owner])')).toHaveLength(2);
    expect($('[data-map-surface="map"]').first().attr('data-dataset-version')).toBe(MAP_EDITION);
    for (const location of locations) {
      const { city, geoid, guide, point, id, name, source: reference } = location;
      expect(point?.locality.startsWith(city), geoid).toBe(true);
      expect(point?.x).toBeGreaterThan(0);
      expect(point?.y).toBeLessThan(320);
      expect(location.label.every(v => v > 20 && v < 300)).toBe(true);
      expect($(`a[href="#installations-${state}-${id}"]`)).toHaveLength(1);
      expect($(`#installations-${state}-${id}`).text()).toContain(name);
      expect($(`#installations-${state}-${id}`).text()).toContain(city);
      expect(md).toContain(city);
      expect(md).toContain(`[${name}](${reference})`);
      expect(reference).toMatch(/^https:\/\/[^/]+\.(mil|gov)\//);
      if (guide) {
        expect(post(guide).slug).toBe(guide);
        expect(md).toContain(`https://www.veteranpcs.com/blog/${guide}`);
      }
    }
    expect(md).toContain('U.S. Census Bureau');
    expect(md).not.toContain('<InstallationMap');
  });

  it('rejects a state lacking reviewed sources', () => {
    expect(() => installationMap('unknown')).toThrow('No reviewed installation map');
  });

  it('retains the publication instant if a draft edit predates release', () => {
    const dates = publicationDates({ publishedAt: '2026-12-19T02:00:00-08:00', updatedAt: '2026-12-19' });
    expect(dates).toEqual({ publishedAt: '2026-12-19T10:00:00.000Z', updatedAt: '2026-12-19T10:00:00.000Z' });
    expect(publicationDates({ publishedAt: dates.publishedAt, updatedAt: '2026-12-22' }).updatedAt)
      .toBe('2026-12-22T00:00:00.000Z');
  });

  it('keeps legacy IDs while separating article, deployment and content version', () => {
    const georgia = post('what-military-bases-are-in-georgia');
    const identity = articleIdentity(georgia);
    expect(identity.articleId).toBe(georgia.sanityId);
    expect(identity.contentRevision).toMatch(/^[a-f0-9]{40}$/);
    expect(identity.contentRevision).not.toBe(articleIdentity(post('what-military-bases-are-in-indiana')).contentRevision);
    expect(articleIdentity({ ...georgia, sanityId: undefined }).articleId).toBe('blog:' + georgia.slug);
  });
});

it.each([
  'what-military-bases-are-in-georgia', 'what-military-bases-are-in-california', 'what-military-bases-are-in-indiana',
  'army-bases-in-georgia', 'pcs-to-fort-stewart-hunter-aaf-2026-guide',
  'pcs-to-fort-leavenworth-complete-guide-for-military-families', 'military-pcs-weight-allowance-2026',
  'best-places-to-live-near-fort-benning',
])('checks pilot hero file, alt text, true image format and dimensions for %s', async slug => {
  const { mainImage } = post(slug);
  expect(mainImage.alt.trim()).toBeTruthy();
  expect(mainImage.src).toMatch(/^\/images\/blog\//);
  const image = await sharp(join(process.cwd(), 'public', mainImage.src)).metadata();
  const extension = mainImage.src.split('.').pop()?.toLowerCase();
  expect(image.format).toBe(extension === 'jpg' ? 'jpeg' : extension);
  expect(image.width).toBeGreaterThanOrEqual(620);
  expect(image.height).toBeGreaterThanOrEqual(600);
});
