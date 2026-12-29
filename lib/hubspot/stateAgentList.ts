import { US_STATES } from '@/constants/usStates';
import { absoluteUrl, SITE_URL } from '@/lib/siteUrl';
import { buildAgentItemList } from '@/lib/structured-data';
import type { buildDirectoryWithMatching } from './coveredDirectory';
import { projectAgentProfiles, type AgentProfileEvidence } from './agentProfile';
import type { AgentDisplay } from './staticDirectory';

type Snapshot = Awaited<ReturnType<typeof buildDirectoryWithMatching>>;

/** Only approved public snapshots. An absent state needs explicit matching evidence to count as zero. */
export function buildStateAgentList(snapshot: Snapshot, state: string, evidence?: AgentProfileEvidence) {
  const { directory, matchingAreas } = snapshot;
  const profiles = evidence === undefined ? undefined : projectAgentProfiles(snapshot, evidence);
  const slug = US_STATES.find(row => row.code === state)?.slug;
  if (!slug) throw new Error('Invalid state code');
  const areas = directory[state];
  if (!areas && !matchingAreas.some(row => row.state === state && row.action === 'request-human-match')) {
    throw new Error('Missing state coverage');
  }

  const people = new Map<string, AgentDisplay>();
  for (const entries of Object.values(areas ?? {})) {
    if (!entries.length) throw new Error('Empty service Area');
    for (const { alias, displayName, imageUrl } of entries) {
      const prior = people.get(alias);
      if (prior && (prior.displayName !== displayName || prior.imageUrl !== imageUrl)) {
        throw new Error('Conflicting Agent alias');
      }
      people.set(alias, { alias, displayName, imageUrl });
    }
  }
  if (areas && !people.size) throw new Error('Empty service state');

  // Reuse the list envelope only. The legacy Person helper requires a Salesforce ID.
  const itemList = {
    ...buildAgentItemList(slug, []),
    '@id': absoluteUrl('/' + slug + '#agents'),
    numberOfItems: people.size,
    itemListElement: [...people.keys()].sort().map((alias, index) => {
      const { displayName, imageUrl } = people.get(alias)!;
      const profile = profiles?.get(alias);
      return {
        '@type': 'ListItem' as const,
        position: index + 1,
        item: {
          '@type': 'Person' as const,
          '@id': absoluteUrl('/' + slug + '#agent-' + alias),
          name: displayName,
          jobTitle: 'Real Estate Agent',
          image: absoluteUrl(imageUrl),
          ...(profile?.brokerage && { worksFor: { '@type': 'Organization' as const, name: profile.brokerage } }),
          ...(profile?.bio != null && { description: profile.bio }),
          memberOf: { '@type': 'Organization' as const, name: 'VeteranPCS', url: SITE_URL },
        },
      };
    }),
  };
  return { ...(profiles && { profileScope: 'full' as const }), agentCount: people.size, itemList };
}
