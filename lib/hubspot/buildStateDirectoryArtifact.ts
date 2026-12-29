import 'server-only';
import { isDeepStrictEqual, types } from 'node:util';
import { areaSlugFromName } from '@/lib/stateAgents';
import { buildVerifiedDirectory, type DirectoryMediaPin } from './buildVerifiedDirectory';
import { exposesKey } from './exposesKey';
import type { PortraitManifest } from './portraitTransfer';

type Build = Parameters<typeof buildVerifiedDirectory>;
export type StatePublication = {
  state: string;
  pin: DirectoryMediaPin;
  portraits: readonly {
    alias: string; contact: string; reference: string; sha256: string; url: string; publish: true;
  }[];
};

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('Invalid state publication');
}

// Only explicit data properties can grant permission. Snapshot before awaiting any reads.
function checkPlain(value: unknown) {
  if (!value || typeof value !== 'object') return;
  check(!types.isProxy(value) && [Object.prototype, Array.prototype, null].includes(Object.getPrototypeOf(value)));
  for (const field of Object.values(Object.getOwnPropertyDescriptors(value))) {
    check('value' in field);
    checkPlain(field.value);
  }
}

/** Pass only publicData to rendering. File access and confirmation stay server-side. */
export async function buildStateDirectoryArtifact(build: Build, publication: StatePublication) {
  checkPlain(publication);
  const { state, pin, portraits } = structuredClone(publication);
  const [approval, read, mediaPin, evidence] = build;
  const plan = structuredClone(approval);
  const media = structuredClone(mediaPin);
  check(isDeepStrictEqual(pin, media) && typeof state === 'string' && /^[A-Z]{2}$/.test(state));
  const manifestJson = evidence.manifestJson;
  const { snapshot, resolverForCard } = await buildVerifiedDirectory(plan, read, media, {
    manifestJson, sources: evidence.sources, transfers: evidence.transfers,
  });
  const list = snapshot.stateLists[state];
  check(list && Array.isArray(portraits) && portraits.length === list.agentCount);
  const allowed = new Map<string, string>();
  const agents = new Map(plan.inventory.agents.map(agent => [agent.alias, agent]));
  for (const grant of portraits) {
    const agent = agents.get(grant?.alias);
    check(agent && grant.publish === true && grant.contact === agent.contact
      && grant.reference === agent.portrait.reference && grant.sha256 === agent.portrait.sha256
      && grant.url === agent.portrait.url && !allowed.has(grant.alias));
    allowed.set(grant.alias, grant.url);
  }

  const manifest: PortraitManifest = JSON.parse(manifestJson);
  const keys = new Set([
    ...plan.profiles.privateKeys, pin.target.portalId, pin.target.targetVersion, pin.profile, pin.manifestSha256,
    ...manifest.profiles.flatMap(row => row.agents.flatMap(agent => [
      agent.contact, agent.canonicalKey, agent.sourceReference, agent.portrait.reference, agent.portrait.sha256,
    ])),
    ...plan.coverageInventory.areas.map(row => row.id), ...plan.coverageInventory.assignments.map(row => row.id),
  ].map(key => key.toLowerCase()));
  const names = new Set(Object.keys(snapshot.agents.directory[state] ?? {}));
  for (const row of snapshot.agents.matchingAreas) if (row.state === state) names.add(row.area);
  const links = new Set<string>();
  const paths = new Set<string>();
  const areas = [...names].sort().map(name => {
    const key = areaSlugFromName(name);
    const area = Object.freeze({ key, name, state });
    const { agents: ranked, matching } = snapshot.cardsForArea(state, key);
    check([key, name, state].every(text => !exposesKey(text, keys)));
    const cards = ranked.map(({ alias, displayName, imageUrl, href }) => {
      check(allowed.get(alias) === imageUrl && !links.has(href)
        && [alias, displayName, imageUrl, href].every(text => !exposesKey(text, keys)));
      paths.add(imageUrl);
      links.add(href);
      const choice = Object.freeze({ alias, displayName, area });
      return Object.freeze({ choice, imageUrl, href });
    });
    return Object.freeze({ area, cards: Object.freeze(cards), matching: matching?.action ?? null });
  });
  check(paths.size === list.agentCount);
  const publicData = Object.freeze({ state, agentCount: list.agentCount, areas: Object.freeze(areas) });
  return Object.freeze({
    publicData,
    readAsset(path: string) {
      check(paths.has(path));
      return snapshot.readPortrait(path).bytes;
    },
    resolverForCard(href: string) {
      check(links.has(href));
      return resolverForCard(href);
    },
  });
}
