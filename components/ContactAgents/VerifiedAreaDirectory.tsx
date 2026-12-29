'use client';

import Image from 'next/image';
import { useState, type ComponentProps } from 'react';
import { STATE_ABBR_TO_SLUG } from '@/lib/states';
import { AreaCardChooser } from './AreaCardChooser';
import type { AreaChoice, PublicAgentChoice } from './AreaIntroduction';

type Chooser = ComponentProps<typeof AreaCardChooser>;
type Group = Readonly<{
  area: AreaChoice;
  cards: readonly Readonly<{ choice: PublicAgentChoice; imageUrl: string; href: string }>[];
  matching: 'request-human-match' | null;
}>;

export type VerifiedAreaDirectoryProps = Pick<Chooser, 'contextKey' | 'requestKey' | 'renderIntake'> & {
  publicData: Readonly<{ state: string; agentCount: number; areas: readonly Group[] }>;
};

function exact(row: unknown, keys: string[]) {
  return !!row && typeof row === 'object' && !Array.isArray(row) && Reflect.ownKeys(row).length === keys.length &&
    keys.every(key => {
      const field = Object.getOwnPropertyDescriptor(row, key);
      return field?.enumerable && 'value' in field;
    });
}

function label(text: string) {
  return typeof text === 'string' && text.trim() === text && /[\p{L}\p{N}]/u.test(text) &&
    !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u.test(text);
}

// Accept only the public projection. Validate the entire group before rendering any portrait.
function project(data: VerifiedAreaDirectoryProps['publicData']) {
  if (!exact(data, ['state', 'agentCount', 'areas']) || !Array.isArray(data.areas) || !data.areas.length ||
      typeof data.state !== 'string' || !Object.hasOwn(STATE_ABBR_TO_SLUG, data.state)) return;
  const state = data.state;
  const keys = new Set<string>();
  const profiles = new Map<string, string>();
  const images = new Map<string, string>();
  const groups = [];
  for (const group of data.areas) {
    if (!exact(group, ['area', 'cards', 'matching']) || !Array.isArray(group.cards) ||
        !exact(group.area, ['key', 'name', 'state'])) return;
    const { area, matching } = group;
    if (matching !== null && matching !== 'request-human-match') return;
    if (!group.cards.length && !matching) return;
    if (area.state !== state || !label(area.name) || typeof area.key !== 'string' || keys.has(area.key) ||
        !/^[a-z0-9-]{1,128}$/.test(area.key) ||
        area.key !== area.name.toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')) return;
    keys.add(area.key);
    const names = new Set<string>();
    const cards = [];
    for (const card of group.cards) {
      if (!exact(card, ['choice', 'imageUrl', 'href']) || !exact(card.choice, ['alias', 'displayName', 'area'])) return;
      const { alias, displayName, area: listed } = card.choice;
      const { imageUrl, href } = card;
      if (!exact(listed, ['key', 'name', 'state']) || listed.key !== area.key ||
          listed.name !== area.name || listed.state !== state || !label(displayName) ||
          typeof alias !== 'string' || alias.length > 128 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(alias) ||
          typeof imageUrl !== 'string' || !/^\/images\/agents\/[A-Za-z0-9_-]+\.(?:jpe?g|png|webp)$/.test(imageUrl)) return;
      const query = new URLSearchParams({ form: 'agent', agent: alias, state: STATE_ABBR_TO_SLUG[state]!, area: area.key });
      if (href !== '/contact-agent?' + query) return;
      const name = displayName.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
      const identity = JSON.stringify([displayName, imageUrl]);
      const path = imageUrl.toLowerCase();
      if (names.has(name) || (profiles.has(alias) && profiles.get(alias) !== identity) ||
          (images.has(path) && images.get(path) !== alias)) return;
      names.add(name);
      profiles.set(alias, identity);
      images.set(path, alias);
      cards.push({ alias, displayName, imageUrl, href, state, area: area.name });
    }
    groups.push({ area: { key: area.key, name: area.name, state }, cards, matching });
  }
  return profiles.size === data.agentCount ? groups : undefined;
}

export function VerifiedAreaDirectory({ publicData, ...props }: VerifiedAreaDirectoryProps) {
  const groups = project(publicData);
  const { requestKey, contextKey, renderIntake } = props;
  if (!groups || typeof renderIntake !== 'function' || ![requestKey, contextKey].every(key =>
    typeof key === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(key))) {
    return <p role="status">We could not verify these agent choices.</p>;
  }
  // Reset before rendering a replacement snapshot, including portrait-only changes.
  return <AreaPicker key={JSON.stringify([requestKey, contextKey, groups])} groups={groups}
    requestKey={requestKey} contextKey={contextKey} renderIntake={renderIntake} />;
}

function AreaPicker({ groups, ...chooser }: Omit<VerifiedAreaDirectoryProps, 'publicData'> & {
  groups: NonNullable<ReturnType<typeof project>>;
}) {
  const [key, setKey] = useState('');
  const current = groups.find(group => group.area.key === key);
  return (
    <section className="space-y-5" aria-label="Agent directory">
      <label className="block font-semibold text-primary">
        Service area
        <select className="mt-2 block w-full rounded-lg border p-3" value={key}
          onChange={event => setKey(event.currentTarget.value)}>
          <option value="">Choose a service area</option>
          {groups.map(({ area }) => <option key={area.key} value={area.key}>{area.name}, {area.state}</option>)}
        </select>
      </label>
      {current && current.cards.length > 0 && (
        <div key={key} className="space-y-4">
          <ul className="grid gap-3 sm:grid-cols-2" aria-label="Agent portraits">
            {current.cards.map(card => (
              <li key={card.alias} className="flex items-center gap-3">
                <Image unoptimized src={card.imageUrl} width={72} height={72} alt={card.displayName}
                  className="size-18 rounded-full object-cover" />
                <span className="min-w-0 break-words">{card.displayName}</span>
              </li>
            ))}
          </ul>
          <AreaCardChooser {...chooser} area={current.area} cards={current.cards} />
        </div>
      )}
      {current?.matching && <p role="status">Staff matching is available in this area.</p>}
    </section>
  );
}
