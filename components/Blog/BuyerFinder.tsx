'use client';

import { useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { getBuyerDestinations } from '@/lib/blog/buyer-guides';
import styles from './BuyerFinder.module.css';

type Destinations = ReturnType<typeof getBuyerDestinations>;
const subscribeToNothing = () => () => {};
const clientReady = () => true;
const serverReady = () => false;

function normalize(text: string) {
  return text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ').trim()
    .replace(/\bft\b/g, 'fort')
    .replace(/\bair force base\b/g, 'afb')
    .replace(/\bspace force base\b/g, 'sfb')
    .replace(/\bnaval air station\b/g, 'nas')
    .replace(/\bmarine corps air station\b/g, 'mcas')
    .replace(/\bmarine corps base\b/g, 'mcb');
}

// Only the type of filter leaves the component. Search text stays on the device.
function reportFilter(control: HTMLElement, filter: 'state' | 'branch' | 'search') {
  control.dispatchEvent(new CustomEvent('vpcs:finder-filter', { bubbles: true, detail: { filter } }));
}

export default function BuyerFinder({ destinations }: { destinations: Destinations }) {
  // Keep the server-rendered lists fully functional while the filter handlers
  // load. Otherwise a fast search can be lost when React hydrates the field.
  const ready = useSyncExternalStore(subscribeToNothing, clientReady, serverReady);
  const { states, installations } = destinations;
  const [query, setQuery] = useState('');
  const [state, setState] = useState('');
  const [branch, setBranch] = useState('');
  const search = useRef<HTMLInputElement>(null);
  const edited = useRef(false);
  const bySlug = useMemo(() => new Map(states.map(row => [row.slug, row])), [states]);
  const branches = useMemo(() => Array.from(new Set(installations.flatMap(row => row.branches))).sort(), [installations]);
  const index = useMemo(() => installations.map(row => ({
    row,
    text: normalize([row.name, ...row.aliases, row.city, ...row.states.map(s => bySlug.get(s)?.name)].join(' ')),
  })), [installations, bySlug]);
  const term = normalize(query);
  const active = Boolean(query.trim() || state || branch);
  const matches = index.filter(({ row, text }) =>
    (!state || row.states.includes(state)) && (!branch || row.branches.includes(branch)) &&
    (!query.trim() || (term && term.split(' ').every(part => text.includes(part)))),
  );
  const selected = bySlug.get(state);
  const stateLinks = selected ? [selected] : states.filter(s => !term || normalize(s.name).includes(term));
  const showStates = !branch && stateLinks.length > 0;
  const commitSearch = (field: HTMLInputElement) => {
    if (edited.current && field.value.trim()) reportFilter(field, 'search');
    edited.current = false;
  };
  function reset() {
    setState('');
    setQuery('');
    setBranch('');
    search.current?.focus();
  }

  const rows = (
    <ul className={styles.list}>
      {matches.map(({ row }) => (
        <li key={row.id}>
          <a href={row.href} data-buyer-link="installation" data-installation-id={row.id}
            data-journey-position="installation_finder">
            <span className={styles.name}>{row.name}</span>
            <span className={styles.detail}>
              {row.city} · {row.states.map(s => bySlug.get(s)?.code).join(' / ')} · {row.branches.join(' / ')}
            </span>
          </a>
        </li>
      ))}
    </ul>
  );
  const links = (
    <ul className={styles.states}>
      {(active && showStates ? stateLinks : states).map(s => (
        <li key={s.slug}>
          <a data-buyer-link="state" data-installation-id={s.slug} data-journey-position="installation_finder"
            href={s.href}>{s.name} base guide</a>
        </li>
      ))}
    </ul>
  );

  return (
    <section id="installation-finder" data-buyer-finder="true" className={styles.finder}
      aria-labelledby="installation-finder-title">
      <h2 id="installation-finder-title" className="font-lora text-primary">Find your duty station</h2>
      <p>Search our PCS guides by base, former name or nearby city. You can also browse all 50 states.</p>
      <div role="search" aria-label="Installation guides" className={styles.controls}>
        <label>
          Installation or city
          <input disabled={!ready} ref={search} type="search" value={query} placeholder="Fort Moore or Columbus"
            autoComplete="off" maxLength={100} className="ph-no-capture ph-mask"
            onChange={event => { edited.current = true; setQuery(event.target.value); }}
            onBlur={event => commitSearch(event.currentTarget)}
            onKeyDown={event => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) commitSearch(event.currentTarget);
            }} />
        </label>
        <label>
          State
          <select disabled={!ready} value={state} onChange={event => {
            setState(event.target.value);
            reportFilter(event.currentTarget, 'state');
          }}>
            <option value="">All states</option>
            {states.map(s => <option key={s.slug} value={s.slug}>{s.name}</option>)}
          </select>
        </label>
        <label>
          Branch
          <select disabled={!ready} value={branch} onChange={event => {
            setBranch(event.target.value);
            reportFilter(event.currentTarget, 'branch');
          }}>
            <option value="">All branches</option>
            {branches.map(b => <option key={b}>{b}</option>)}
          </select>
        </label>
      </div>

      {active ? (
        <>
          <div className={styles.status}>
            <span role="status">{matches.length} {matches.length === 1 ? 'installation' : 'installations'} found</span>
            <button type="button" onClick={reset}>Clear filters</button>
          </div>
          {matches.length > 0 ? rows : <p>Try a nearby city or use a state guide to check other locations.</p>}
          {showStates && stateLinks.length <= 3 ? links :
            <details><summary>Browse state guides</summary>{links}</details>}
        </>
      ) : (
        <>
          <details><summary>Browse {installations.length} installations</summary>{rows}</details>
          <details><summary>Browse all {states.length} states</summary>{links}</details>
        </>
      )}
    </section>
  );
}
