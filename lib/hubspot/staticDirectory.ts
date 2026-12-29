import { buildAgentDirectory, type AgentDirectoryInput, type AgentInventory } from './directory';
import { inspectPortrait } from './portrait';

export type AgentDisplay = {
  alias: string;
  displayName: string;
  imageUrl: string;
};

// State code -> exact area name -> ranked public entries.
export type StaticDirectory = Record<string, Record<string, AgentDisplay[]>>;

/** Offline only. Callers supply a current attested inventory and preapproved portrait buffers. */
export async function buildStaticDirectory(
  targetVersion: string,
  input: AgentDirectoryInput,
  inventory: AgentInventory,
  portraits: ReadonlyMap<string, Buffer>,
): Promise<StaticDirectory> {
  if (inventory.targetVersion !== targetVersion) throw new Error('Unexpected directory target');
  const entries = buildAgentDirectory(input, inventory);
  if (portraits.size !== inventory.agents.length) throw new Error('Portrait inventory mismatch');

  // Pin the approved bindings before awaiting any decode. Inspect one image at a time.
  const checks = inventory.agents.map(({ portrait: { reference, sha256, url } }) => {
    const bytes = portraits.get(reference);
    if (!bytes) throw new Error('Missing directory portrait');
    return { bytes, sha256, url };
  });
  for (const { bytes, sha256, url } of checks) {
    const { format, suggestedExtension } = await inspectPortrait(bytes, sha256);
    if (!url.endsWith(suggestedExtension) && !(format === 'jpeg' && url.endsWith('.jpeg'))) {
      throw new Error('Portrait extension requires review');
    }
  }

  const directory: StaticDirectory = Object.create(null);
  for (const { state, area, alias, displayName, imageUrl } of entries) {
    const areas = directory[state] ??= Object.create(null);
    (areas[area] ??= []).push({ alias, displayName, imageUrl });
  }
  return directory;
}
