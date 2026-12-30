import 'server-only';
import { types } from 'node:util';
import { buildLenderDirectory, type LenderEvidence, type LenderInventory } from './lenderDirectory';

export type LenderSelection = { alias: string; state: string };
/** Private server-side lookup result. Never expose the Contact key to the browser. */
export type LenderBinding = { contact: string; state: string };
export type LenderSelectionResolver = (selection: LenderSelection, currentVersion: string) => LenderBinding;

// structuredClone invokes getters. Check descriptors first, including nested
// profiles and array entries, so validation never observes executable fields.
function assertPlainData(value: unknown, seen = new WeakSet<object>()): void {
  if (value === null || typeof value !== 'object' || seen.has(value)) return;
  if (types.isProxy(value)) throw new Error('Invalid lender snapshot');
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== null && prototype !== (Array.isArray(value) ? Array.prototype : Object.prototype)) {
    throw new Error('Invalid lender snapshot');
  }
  seen.add(value);
  for (const key of Reflect.ownKeys(value)) {
    const field = Object.getOwnPropertyDescriptor(value, key);
    if (!field || !Object.prototype.hasOwnProperty.call(field, 'value')) {
      throw new Error('Invalid lender snapshot');
    }
    assertPlainData(field.value, seen);
  }
}

function readSelection(selection: LenderSelection): LenderSelection {
  if (!selection || typeof selection !== 'object' || types.isProxy(selection)) throw new Error('Invalid lender selection');
  const prototype = Object.getPrototypeOf(selection);
  if ((prototype !== Object.prototype && prototype !== null) || Reflect.ownKeys(selection).length !== 2) {
    throw new Error('Invalid lender selection');
  }
  function field(key: keyof LenderSelection): string {
    const descriptor = Object.getOwnPropertyDescriptor(selection, key);
    if (!descriptor?.enumerable || !Object.prototype.hasOwnProperty.call(descriptor, 'value')
      || typeof descriptor.value !== 'string') throw new Error('Invalid lender selection');
    return descriptor.value;
  }
  return { alias: field('alias'), state: field('state') };
}

/** Build once per approved snapshot. Only exact state listings are selectable. */
export async function createLenderSelectionResolver(
  targetVersion: string,
  evidence: LenderEvidence,
  inventory: LenderInventory,
  portraits: ReadonlyMap<string, Buffer>,
): Promise<LenderSelectionResolver> {
  const source = { evidence, inventory };
  assertPlainData(source);
  const snapshot = structuredClone(source);
  const { byState } = await buildLenderDirectory(targetVersion, snapshot.evidence, snapshot.inventory, portraits);
  const contacts = new Map(snapshot.inventory.lenders.map(row => [row.profile.alias, row.contact]));

  return (selection, currentVersion) => {
    if (currentVersion !== targetVersion) throw new Error('Stale lender selection');
    const { alias, state } = readSelection(selection);
    const contact = contacts.get(alias);
    if (!contact || byState[state]?.filter(row => row.alias === alias).length !== 1) {
      throw new Error('Unavailable lender selection');
    }
    return { contact, state };
  };
}
