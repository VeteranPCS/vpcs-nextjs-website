import { types } from 'node:util';
import { buildCoveredDirectory, type CoveredDirectoryInput } from './coveredDirectory';
import type { AgentDirectoryEntry } from './directory';

export type AgentSelection = Pick<AgentDirectoryEntry, 'alias' | 'state' | 'area'>;

/** Private intake result. Never serialize this binding into a public response. */
export type AgentBinding = { contact: string; areaId: string };

export type SelectionResolver = (selection: AgentSelection, targetVersion: string) => AgentBinding;

// Inspect descriptors before cloning: structuredClone itself would invoke getters.
// Portrait buffers stay on the existing digest and decode path.
function snapshotIdentity(input: CoveredDirectoryInput) {
  const seen = new WeakSet<object>();
  function checkData(value: unknown): void {
    if (value === null || typeof value !== 'object' || seen.has(value)) return;
    if (types.isProxy(value)) throw new Error('Invalid agent snapshot');
    const prototype = Object.getPrototypeOf(value);
    const array = Array.isArray(value);
    if (prototype !== null && prototype !== (array ? Array.prototype : Object.prototype)) {
      throw new Error('Invalid agent snapshot');
    }
    seen.add(value);
    for (const key of Reflect.ownKeys(value)) {
      if (array && key === 'length') continue;
      const field = Object.getOwnPropertyDescriptor(value, key);
      if (typeof key !== 'string' || !field?.enumerable || !Object.prototype.hasOwnProperty.call(field, 'value')) {
        throw new Error('Invalid agent snapshot');
      }
      if (value !== input || key !== 'portraits') checkData(field.value);
    }
  }
  checkData(input);
  const { portraits, ...identity } = input;
  return { ...structuredClone(identity), portraits };
}

function readSelection(selection: AgentSelection): AgentSelection {
  if (!selection || typeof selection !== 'object' || types.isProxy(selection)) throw new Error('Invalid agent selection');
  const prototype = Object.getPrototypeOf(selection);
  if ((prototype !== Object.prototype && prototype !== null) || Reflect.ownKeys(selection).length !== 3) {
    throw new Error('Invalid agent selection');
  }

  function field(key: keyof AgentSelection): string {
    const descriptor = Object.getOwnPropertyDescriptor(selection, key);
    if (!descriptor?.enumerable || !Object.prototype.hasOwnProperty.call(descriptor, 'value')
      || typeof descriptor.value !== 'string') throw new Error('Invalid agent selection');
    return descriptor.value;
  }
  return { alias: field('alias'), state: field('state'), area: field('area') };
}

/** Build once per trusted snapshot. Only projected listings can resolve. */
export async function createSelectionResolver(input: CoveredDirectoryInput): Promise<SelectionResolver> {
  const snapshot = snapshotIdentity(input);
  const directory = await buildCoveredDirectory(snapshot);
  const { targetVersion, inventory, coverageInventory } = snapshot;
  const contacts = new Map(inventory.agents.map(agent => [agent.alias, agent.contact]));
  const areas = new Map(coverageInventory.areas
    .filter(area => area.kind === 'service')
    .map(area => [area.state + ':' + area.name, area.id]));

  return (selection, version) => {
    if (version !== targetVersion) throw new Error('Stale agent selection');
    const { alias, state, area } = readSelection(selection);

    const contact = contacts.get(alias);
    const areaId = areas.get(state + ':' + area);
    const matches = directory[state]?.[area]?.filter(entry => entry.alias === alias);
    if (!contact || !areaId || matches?.length !== 1) throw new Error('Unavailable agent selection');
    return { contact, areaId };
  };
}
