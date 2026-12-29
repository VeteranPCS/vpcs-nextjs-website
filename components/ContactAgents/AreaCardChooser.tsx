'use client';

import type { ReactNode } from 'react';
import { stateSlugFromAbbr } from '@/lib/states';
import { AreaAgentChooser, type AreaChoice, type PublicAgentChoice } from './AreaIntroduction';

type AreaCard = Readonly<{
  alias: string;
  displayName: string;
  state: string;
  area: string;
  imageUrl: string;
  href: string;
}>;

type Props = {
  area: AreaChoice;
  contextKey: string;
  requestKey: string;
  cards: readonly AreaCard[];
  renderIntake: (choice: {
    display: {
      requestKey: string;
      contextKey: string;
      alias: string;
      displayName: string;
      state: string;
      areaKey: string;
      areaName: string;
    };
    href: string;
  }) => ReactNode;
};

const fields = ['alias', 'displayName', 'state', 'area', 'imageUrl', 'href'];

function publicCard(card: AreaCard) {
  return !!card && typeof card === 'object' && Reflect.ownKeys(card).length === fields.length &&
    fields.every(key => {
      const field = Object.getOwnPropertyDescriptor(card, key);
      return field?.enumerable && typeof field.value === 'string' && field.value.trim() !== '';
    });
}

/** Preserve the ranked snapshot's public link for independent server confirmation. */
export function AreaCardChooser({ area, contextKey, requestKey, cards, renderIntake }: Props) {
  const unavailable = <p role="status">We could not verify these agent choices.</p>;
  if (!Array.isArray(cards) || typeof requestKey !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(requestKey) ||
      typeof area?.state !== 'string' || typeof area.name !== 'string' || typeof renderIntake !== 'function') return unavailable;

  const state = stateSlugFromAbbr(area.state);
  // lib/stateAgents is server-only. Match areaSlugFromName here, independently of the public Area key.
  const slug = area.name.toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  if (!state || !slug) return unavailable;

  const choices: PublicAgentChoice[] = [];
  const links = new Map<string, string>();
  for (const card of cards) {
    if (!publicCard(card) || card.area !== area.name || card.state !== area.state) return unavailable;
    const { alias, displayName, href } = card;
    const query = new URLSearchParams({ form: 'agent', agent: alias, state, area: slug });
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(alias) || href !== '/contact-agent?' + query) return unavailable;
    choices.push({ alias, displayName, area });
    links.set(alias, href);
  }

  // The chooser rejects ambiguous aliases and labels, and resets on context, options or agent changes.
  return (
    <AreaAgentChooser key={requestKey} contextKey={contextKey} area={area} choices={choices}
      renderIntake={({ alias, displayName, area: selected }) => {
        const href = links.get(alias);
        if (!href) return unavailable;
        return renderIntake({
          display: { requestKey, contextKey, alias, displayName, state: selected.state,
            areaKey: selected.key, areaName: selected.name },
          href,
        });
      }} />
  );
}
