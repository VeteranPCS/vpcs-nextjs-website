import { availableToBuyers, relatedBorderGuides } from './market-release';
import subjectMap from '@/content/_data/blog-subject-state-map.json';
import { US_STATES } from '@/constants/usStates';
import { normalizeStateSlug, STATE_ABBR_TO_SLUG } from '@/lib/states';
import { buyerDestinations } from './buyer-destinations';
import { installationMap } from './installation-map';
import { getRegistryPost, getStateGuidePosts, type InternalLinkRegistryPost } from './registry';

export { BUYER_FINDER_SLUG } from './buyer-finder-path';

export type BuyerInstallation = {
  id: string;
  name: string;
  states: string[];
  city: string;
  branches: string[];
  aliases: string[];
  href: string;
};

function stateGuide(slug: string) {
  if (slug === 'alabama') return 'alabama-military-bases';
  if (slug === 'tennessee') return 'tennessee-military-bases-your-complete-pcs-guide-to-the-volunteer-state';
  return 'what-military-bases-are-in-' + slug;
}

function published(post: InternalLinkRegistryPost | null): post is InternalLinkRegistryPost {
  return !!post && (!post.publishedAt || Date.parse(post.publishedAt) <= Date.now());
}

const mapAliases: Record<string, string[]> = {
  'fort-benning': ['Fort Moore', 'Phenix City'],
  'fort-gordon': ['Fort Eisenhower'],
  'presidio-monterey': ['DLI'],
  'navwepsta-crane': ['NSA Crane', 'Naval Support Activity Crane'],
  'naval-base-san-diego': ['32nd Street'],
  'camp-pendleton': ['MCB Camp Pendleton'],
};

// Resolve only public article paths. Never send full registry records, coordinates,
// professional identifiers or analytics fields to the interactive finder.
export function getBuyerDestinations() {
  const states = US_STATES.flatMap(state => {
    const guide = getRegistryPost(stateGuide(state.slug));
    return published(guide) ? [{ ...state, href: guide.url }] : [];
  });
  const installations: BuyerInstallation[] = [];
  for (const [markets, name, city, branches, slug, aliases = []] of buyerDestinations) {
    const post = getRegistryPost(slug);
    if (!published(post) || !availableToBuyers(post.slug)) continue;
    const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const states = markets.flatMap(code => STATE_ABBR_TO_SLUG[code] ?? []);
    installations.push({ id, name, city, branches, aliases, states, href: post.url });
  }
  // Share the public maps' reviewed IDs and place labels. When a dedicated
  // installation article is unavailable, link to the guide containing its map.
  for (const state of ['georgia', 'indiana', 'california']) {
    for (const { id, name, city, service, guide } of installationMap(state).locations) {
      const post = getRegistryPost(guide ?? stateGuide(state));
      if (!published(post) || !availableToBuyers(post.slug)) continue;
      const branch = service.startsWith('Air ') ? 'Air Force' : service.startsWith('Army') ? 'Army' : service;
      installations.push({
        id, name, city, branches: [branch], href: post.url, aliases: mapAliases[id] ?? [],
        states: id === 'fort-benning' ? ['georgia', 'alabama'] : [state],
      });
    }
  }
  installations.sort((a, b) => a.name.localeCompare(b.name, 'en'));
  return { states, installations };
}

// The directory keeps every registered guide, including secondary property
// markets and articles without legacy state metadata. One URL appears once.
export function getBuyerStateGuides(stateSlug: string): InternalLinkRegistryPost[] {
  const state = normalizeStateSlug(stateSlug);
  if (!state) return [];
  const local = getBuyerDestinations().installations
    .filter(row => row.states.includes(state))
    .map(row => getRegistryPost(row.href.slice('/blog/'.length)));
  const posts = [
    getRegistryPost(stateGuide(state)),
    ...local,
    ...relatedBorderGuides(state).map(slug => getRegistryPost(slug)),
    ...getStateGuidePosts(state, Infinity),
    ...Object.entries(subjectMap.posts).filter(([, market]) => market === state)
      .map(([slug]) => getRegistryPost(slug)),
  ].filter(published).filter(post => availableToBuyers(post.slug));
  return Array.from(new Map(posts.map(post => [post.slug, post])).values());
}
