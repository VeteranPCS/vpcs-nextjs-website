import 'server-only';
import { isDeepStrictEqual } from 'node:util';
import { buildDirectorySelection } from './buildDirectorySelection';
import type { HubSpotReader } from './buildDirectorySnapshot';
import type { DirectoryApproval } from './directoryIngest';
import { verifyPortraitTransfers, type PortraitManifest, type PortraitTransfer } from './portraitTransfer';

// Retained independently of the file observations and scoped to one approved portal.
export type DirectoryMediaPin = {
  target: DirectoryApproval['target'];
  profile: string;
  manifestSha256: string;
};

export type DirectoryMediaEvidence = {
  manifestJson: string;
  sources: ReadonlyMap<string, Buffer>;
  transfers: readonly (PortraitTransfer & {
    target: PortraitTransfer['target'] & { provider: 'hubspot'; directory: DirectoryApproval['target'] };
  })[];
};

// Buffer views can alias a read. Distinct pooled allocations can also share a backing store.
function overlaps(bytes: Buffer, other: Buffer | undefined) {
  return Buffer.isBuffer(bytes) && Buffer.isBuffer(other) && bytes.buffer === other.buffer
    && bytes.byteOffset < other.byteOffset + other.byteLength
    && other.byteOffset < bytes.byteOffset + bytes.byteLength;
}

/** Join approved original files and independent HubSpot file reads before resolving any card. */
export async function buildVerifiedDirectory(
  approval: Omit<DirectoryApproval, 'portraits'>,
  read: HubSpotReader,
  pin: DirectoryMediaPin,
  evidence: DirectoryMediaEvidence,
) {
  if ('portraits' in approval) throw new Error('Unexpected portrait override');
  const plan = structuredClone(approval);
  const { target, profile, manifestSha256 } = structuredClone(pin);
  if (target.environment !== 'dev-test' || !isDeepStrictEqual(target, plan.target)) {
    throw new Error('Unbound portrait target');
  }

  const { manifestJson, sources, transfers } = evidence;
  let manifest: PortraitManifest;
  try {
    manifest = JSON.parse(manifestJson);
  } catch {
    throw new Error('Invalid portrait manifest');
  }
  const approved = manifest.profiles.find(row => row.profile === profile);
  if (!approved || approved.targetVersion !== target.targetVersion) throw new Error('Unbound portrait profile');

  const observed = transfers.map(({ target: file, ...row }) => {
    const { provider, directory, reference, verified, bytes } = file;
    if (provider !== 'hubspot' || !isDeepStrictEqual(directory, target)
      || overlaps(bytes, sources.get(row.sourceReference)) || overlaps(bytes, row.transferred)) {
      throw new Error('Independent HubSpot portrait read required');
    }
    return { ...row, target: { reference, verified, bytes } };
  });
  const portraits = verifyPortraitTransfers(approved, sources, observed, manifestJson, manifestSha256);

  // The verifier permits partial batches. A directory must account for the entire approved profile.
  const pending = new Map(approved.agents.map(row => [row.contact, row]));
  for (const agent of plan.inventory.agents) {
    const original = pending.get(agent.contact);
    if (!original || original.canonicalKey !== agent.canonicalKey
      || original.portrait.reference !== agent.portrait.reference
      || original.portrait.sha256 !== agent.portrait.sha256
      || original.allowSharedPortrait !== agent.allowSharedPortrait) {
      throw new Error('Unbound directory portrait');
    }
    pending.delete(agent.contact);
  }
  if (pending.size) throw new Error('Incomplete directory portrait inventory');
  plan.profiles.privateKeys = [...plan.profiles.privateKeys, target.portalId,
    ...approved.agents.map(row => row.sourceReference)];
  return buildDirectorySelection({ ...plan, portraits }, read);
}
