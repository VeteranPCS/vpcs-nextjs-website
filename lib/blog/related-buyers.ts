import markets from './referral-markets.json';
import { buyerStates } from './market-release';
import { pickRelated, rankRelatedBlogs } from './related';
import type { BlogPost } from './types';

const subjects = new Map(Object.entries(markets).flatMap(([state, slugs]) =>
  slugs.map(slug => [slug, state] as const)));

const practicalGuides = [
  'house-hunting-leave-pcs-guide',
  'compare-va-loan-estimates',
  'the-ultimate-pcs-checklist-and-timeline-for-active-duty-military-personnel',
];

// Preserve the existing ranking within each market. A short list of local
// guides should lead to practical next steps instead of unrelated bases.
export function relatedForReader(all: BlogPost[], current: BlogPost) {
  const ranked = rankRelatedBlogs(all, current);
  const states = buyerStates(current.slug, subjects.get(current.slug) ?? null);
  if (!subjects.has(current.slug) || !states.length) {
    return pickRelated(ranked, { limit: 4, crossComponentMin: 1 });
  }
  const local = ranked.filter(({ blog }) => {
    const subject = subjects.get(blog.slug);
    return subject && buyerStates(blog.slug, subject).some(state => states.includes(state));
  }).map(row => row.blog);
  // On the three shared guides keep both sides of Fort Benning together.
  const paired = states.length > 1 ? [
    ...local.filter(blog => buyerStates(blog.slug, null).length > 1).map(blog => blog.slug),
    'what-military-bases-are-in-georgia', 'alabama-military-bases',
  ] : [];
  const live = new Map(all.filter(post => post.slug !== current.slug && Date.parse(post.publishedAt) <= Date.now())
    .map(post => [post.slug, post]));
  const picks: BlogPost[] = [];
  const artwork = new Set<string>();
  for (const slug of [...paired, ...local.map(blog => blog.slug), ...practicalGuides]) {
    const post = live.get(slug);
    // Both Georgia branch guides use crops of the same oak canopy.
    const photo = /^(air-force|army)-bases-in-georgia$/.test(slug) ? 'georgia-oaks' : post?.mainImage?.src;
    if (!post || !photo || artwork.has(photo)) continue;
    artwork.add(photo);
    picks.push(post);
    if (picks.length === 4) break;
  }
  return picks;
}
