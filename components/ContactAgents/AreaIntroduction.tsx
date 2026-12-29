'use client';

import { useId, useState, type ReactNode } from 'react';
import { US_STATE_CODES, US_STATES } from '@/constants/usStates';

export type AreaChoice = Readonly<{ key: string; name: string; state: string }>;

type Props = {
  agentKey: string;
  choices: readonly AreaChoice[];
  initialAreaKey?: string;
  // Supply a stable public alias and rotate it for each new request or consumer.
  matching?: { contextKey: string; verifiedState?: string; render: (state: string) => ReactNode };
  children?: ReactNode;
  className?: string;
  renderIntake: (area: AreaChoice) => ReactNode;
};

function validAlias(key: unknown): key is string {
  return typeof key === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(key);
}

function validLabel(name: unknown): name is string {
  return typeof name === 'string' && /[\p{L}\p{N}]/u.test(name) &&
    !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u.test(name);
}

function labelKey(name: string) {
  return name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}

function validChoices(choices: readonly AreaChoice[]) {
  if (!Array.isArray(choices) || choices.length === 0) return false;
  const keys = new Set<string>();
  const labels = new Set<string>();
  // Array.every skips holes that a later find would visit.
  for (const choice of choices) {
    if (!choice || typeof choice !== 'object' || Array.isArray(choice)) return false;
    const { key, name, state } = choice;
    if (!validAlias(key) || keys.has(key) || !validLabel(name) || !US_STATE_CODES.includes(state)) return false;
    const label = `${labelKey(name)}, ${state}`;
    if (labels.has(label)) return false;
    keys.add(key);
    labels.add(label);
  }
  return true;
}

type MatchingOnlyProps = {
  matchingOnly: {
    verified: true;
    availability: 'administrative-only';
    area: AreaChoice;
    contextKey: string;
    revision: string;
  };
  matching: NonNullable<Props['matching']> & { verifiedState: string; areaKey: string; revision: string };
  className?: string;
};

function onlyFields(value: unknown, keys: string[]) {
  return !!value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype &&
    Reflect.ownKeys(value).every(key => {
      const field = Object.getOwnPropertyDescriptor(value, key);
      return typeof key === 'string' && keys.includes(key) && field?.enumerable && 'value' in field;
    });
}

// The caller supplies current public context separately from the verified availability.
// Only the destination state reaches the matching renderer. Neither input grants assignment.
export function AreaIntroduction(props: Props | MatchingOnlyProps) {
  if (!('matchingOnly' in props)) return <AgentIntroduction {...props} />;
  const { matchingOnly: listing, matching, className } = props;
  // React may attach a non-enumerable warning getter for a list key.
  if (Object.keys(props).some(key => !['matchingOnly', 'matching', 'className'].includes(key)) ||
      !onlyFields(listing, ['verified', 'availability', 'area', 'contextKey', 'revision']) ||
      !onlyFields(matching, ['contextKey', 'areaKey', 'revision', 'verifiedState', 'render']) ||
      listing.verified !== true || listing.availability !== 'administrative-only' ||
      !onlyFields(listing.area, ['key', 'name', 'state']) || !validChoices([listing.area]) ||
      !validAlias(listing.contextKey) || listing.contextKey !== matching.contextKey ||
      !validAlias(listing.revision) || listing.revision !== matching.revision ||
      listing.area.key !== matching.areaKey || listing.area.state !== matching.verifiedState ||
      typeof matching.render !== 'function') {
    return <p role="status">We could not verify this area for matching.</p>;
  }
  const { key, name, state } = listing.area;
  const scope = JSON.stringify([listing.contextKey, listing.revision, key, name, state]);
  return <MatchingOnly key={scope} name={name} matching={matching} className={className} />;
}

function MatchingOnly({ name, matching, className }: Pick<MatchingOnlyProps, 'matching' | 'className'> & { name: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={className}>
      <p className="font-semibold">{name}, {matching.verifiedState}</p>
      {open ? <ManualMatch {...matching} /> : <p>Ask our team to help you find an agent.</p>}
      <button type="button" className="mt-4 font-semibold text-primary underline" onClick={() => setOpen(!open)}>
        {open ? 'Cancel matching' : 'Request a match'}
      </button>
    </div>
  );
}

// Public choices only supply display context. A server must recheck coverage
// and bind the selection to the individual request before any assignment.
function AgentIntroduction({ agentKey, choices, initialAreaKey, renderIntake, matching, children, className }: Props) {
  const selectId = useId();
  const aliasesValid = validAlias(agentKey) && (initialAreaKey === undefined || validAlias(initialAreaKey));
  const valid = aliasesValid && validChoices(choices);
  const empty = aliasesValid && Array.isArray(choices) && choices.length === 0;
  const identity = (area: AreaChoice) => JSON.stringify([agentKey, area.key, area.name, area.state]);
  const selectionFor = (key?: string) => {
    const choice = valid && choices.find(item => item.key === key);
    return choice ? identity(choice) : null;
  };
  const [selected, setSelected] = useState(() => selectionFor(initialAreaKey));
  const area = valid && selected !== null ? choices.find(item => identity(item) === selected) : undefined;

  // Only a verified list or an explicitly empty one can start matching.
  // Compare public primitives, never caller objects or callback identities.
  const scope = matching && validAlias(matching.contextKey) && (valid || empty)
    ? JSON.stringify([
        matching.contextKey, agentKey, initialAreaKey,
        empty ? 'empty' : Array.from(choices, identity).sort(),
        typeof matching.verifiedState === 'string' ? matching.verifiedState : null,
      ])
    : undefined;
  const [manualScope, setManualScope] = useState<string>();
  if (manualScope && manualScope !== scope) setManualScope(undefined);
  if (selected !== null && !area) setSelected(null);

  if (matching && manualScope && manualScope === scope) {
    return (
      <div className={className}>
        <ManualMatch {...matching} />
        <button type="button" className="mt-4 font-semibold text-primary underline"
          onClick={() => setManualScope(undefined)}>
          {valid ? 'Back to agent selection' : 'Cancel matching'}
        </button>
      </div>
    );
  }

  const alternative = scope && (
    <button type="button" className="mt-4 font-semibold text-primary underline"
      onClick={() => { setSelected(null); setManualScope(scope); }}>
      {valid ? 'Request a match instead' : 'Request a match'}
    </button>
  );
  if (!valid) {
    if (!matching) return <p role="status">We could not verify these service areas. Please request a match instead.</p>;
    if (!scope) return <p role="status">We could not verify this listing for matching.</p>;
    return (
      <div className={className}>
        <p role="status">No verified agent is available for these service areas.</p>
        {alternative}
      </div>
    );
  }

  return (
    <>
      {children}
      <div className={className}>
        <label htmlFor={selectId} className="block text-sm font-semibold">Where do you need an agent?</label>
        <select id={selectId} value={area?.key ?? ''} required
          onChange={event => setSelected(selectionFor(event.target.value))}
          className="mt-2 w-full rounded-lg border border-slate-400 bg-white px-3 py-3 text-base focus-visible:outline-primary">
          <option value="">Choose a service area</option>
          {choices.map(item => <option key={item.key} value={item.key}>{item.name}, {item.state}</option>)}
        </select>
        {alternative}
        {area && <div key={selected}>{renderIntake(area)}</div>}
      </div>
    </>
  );
}

function ManualMatch({ verifiedState, render }: NonNullable<Props['matching']>) {
  const id = useId();
  const [choice, setChoice] = useState('');
  const fixed = verifiedState !== undefined && US_STATE_CODES.includes(verifiedState);
  const state = fixed ? verifiedState : choice;
  return (
    <>
      <h2 className="font-semibold text-primary">Request an agent match</h2>
      {fixed ? <p className="mt-2">Destination state: {state}</p> : (
        <>
          <label htmlFor={id} className="mt-4 block text-sm font-semibold">Destination state</label>
          <select id={id} value={choice} required onChange={event => setChoice(event.target.value)}
            className="mt-2 w-full rounded-lg border border-slate-400 bg-white px-3 py-3 text-base focus-visible:outline-primary">
            <option value="">Choose a state or territory</option>
            {US_STATES.map(item => <option key={item.code} value={item.code}>{item.name}</option>)}
          </select>
        </>
      )}
      {US_STATE_CODES.includes(state) && <div key={state}>{render(state)}</div>}
    </>
  );
}

export type PublicAgentChoice = Readonly<{ alias: string; displayName: string; area: AreaChoice }>;

type AreaAgentProps = {
  contextKey: string;
  area: AreaChoice;
  choices: readonly PublicAgentChoice[];
  renderIntake: (choice: PublicAgentChoice) => ReactNode;
};

// The caller supplies a current public projection and rotates contextKey for a new request.
export function AreaAgentChooser({ contextKey, area, choices, renderIntake }: AreaAgentProps) {
  const unavailable = <p role="status">We could not verify these agent choices.</p>;
  const areaFields = ['key', 'name', 'state'];
  if (!validAlias(contextKey) || !onlyFields(area, areaFields) || !validChoices([area]) ||
      !Array.isArray(choices) || !choices.length || typeof renderIntake !== 'function') return unavailable;

  const aliases = new Set<string>();
  const labels = new Set<string>();
  const options: PublicAgentChoice[] = [];
  for (const choice of choices) {
    if (!onlyFields(choice, ['alias', 'displayName', 'area']) || !onlyFields(choice.area, areaFields)) return unavailable;
    const { alias, displayName, area: listed } = choice;
    if (!validAlias(alias) || aliases.has(alias.toLowerCase()) || !validLabel(displayName) ||
        labels.has(labelKey(displayName)) || listed.key !== area.key || listed.name !== area.name ||
        listed.state !== area.state) return unavailable;
    aliases.add(alias.toLowerCase());
    labels.add(labelKey(displayName));
    options.push({ alias, displayName, area: { key: area.key, name: area.name, state: area.state } });
  }
  const scope = JSON.stringify([contextKey, options]);
  return <AgentButtons key={scope} area={area} choices={options} renderIntake={renderIntake} />;
}

function AgentButtons({ area, choices, renderIntake }: Omit<AreaAgentProps, 'contextKey'>) {
  const [alias, setAlias] = useState<string | null>(null);
  const selected = choices.find(choice => choice.alias === alias);
  return (
    <>
      <fieldset>
        <legend className="text-xl font-bold text-primary">Choose an agent in {area.name}, {area.state}</legend>
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          {choices.map(choice => (
            <button key={choice.alias} type="button" aria-pressed={alias === choice.alias}
              onClick={() => setAlias(choice.alias)}
              className="rounded-lg border border-primary p-3 font-semibold text-primary focus-visible:outline-offset-4 aria-pressed:bg-primary aria-pressed:text-white">
              {choice.displayName}
            </button>
          ))}
        </div>
      </fieldset>
      {selected && <div key={selected.alias}>{renderIntake(selected)}</div>}
    </>
  );
}
