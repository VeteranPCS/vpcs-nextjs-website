import 'server-only';
import { types } from 'node:util';
import { buildDirectorySnapshot, type HubSpotReader } from './buildDirectorySnapshot';
import type { DirectoryApproval } from './directoryIngest';
import type { SelectionResolver } from './resolveSelection';

/** Build once per version. The caller supplies no inventory at selection time. */
export async function buildDirectorySelection(approval: DirectoryApproval, read: HubSpotReader) {
  // Pin one plain plan before the first await. The existing builder pins the portrait bytes.
  const { portraits, ...input } = approval;
  const plan = structuredClone(input);
  const snapshot = await buildDirectorySnapshot({ ...plan, portraits }, read);
  const { environment, portalId, targetVersion } = plan.target;
  const contacts = new Map(plan.inventory.agents.map(row => [row.alias, row.contact]));
  const areas = new Map(plan.coverageInventory.areas
    .filter(row => row.kind === 'service')
    .map(row => [row.state + ':' + row.name, row.id]));

  // Bind the actual displayed link. Confirmation rechecks version, exact selection,
  // published card, portrait ownership and the eligible Contact–Area assignment.
  function resolverForCard(href: string) {
    const resolve: SelectionResolver = (selection, currentVersion) => {
      if (!selection || typeof selection !== 'object' || types.isProxy(selection)
        || ![null, Object.prototype].includes(Object.getPrototypeOf(selection))) {
        throw new Error('Invalid Agent selection');
      }
      const { alias, state, area } = snapshot.confirmAgentCard(href, selection, currentVersion);
      const contact = contacts.get(alias);
      const areaId = areas.get(state + ':' + area);
      if (!contact || !areaId) throw new Error('Unavailable Agent binding');

      // Private service coverage only. Never use this as the transaction location.
      return Object.freeze(Object.defineProperty({ contact, areaId }, 'toJSON', {
        value() { throw new Error('Private Agent binding'); },
      }));
    };

    // Identical card and record keys may exist in a different portal.
    const matchesTarget = (env: string, account: string, version: string) =>
      env === environment && account === portalId && version === targetVersion;
    return Object.defineProperty(resolve, 'matchesTarget', { value: matchesTarget }) as
      SelectionResolver & { readonly matchesTarget: typeof matchesTarget };
  }

  return Object.freeze({ snapshot, resolverForCard });
}
