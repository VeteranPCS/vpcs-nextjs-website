import { createHash } from 'node:crypto';
import type { AgentInventory } from './directory';

type Agent = AgentInventory['agents'][number];

export type PortraitApproval = {
  profile: string;
  targetVersion: string;
  agents: readonly (Pick<Agent, 'contact' | 'canonicalKey' | 'allowSharedPortrait'> & {
    sourceReference: string;
    portrait: Pick<Agent['portrait'], 'reference' | 'sha256'>;
  })[];
};

export type PortraitTransfer = {
  profile: string;
  targetVersion: string;
  contact: string;
  canonicalKey: string;
  role: 'agent' | 'author' | 'lender';
  sourceReference: string;
  transferred: Buffer;
  target: { reference: string; verified: boolean; bytes: Buffer };
};

function text(value: string) {
  return typeof value === 'string' && value.length > 0 && value.trim() === value;
}

export type PortraitManifest = {
  readonly complete: true;
  readonly profiles: readonly PortraitApproval[];
};

// The caller independently attests completeness and pins the exact JSON digest for
// the intended version. Neither the batch nor its observations can supply that trust.
function checkManifest(batch: PortraitApproval, json: string, approvedSha256: string) {
  if (typeof json !== 'string' || createHash('sha256').update(json).digest('hex') !== approvedSha256) {
    throw new Error('Missing or changed portrait manifest');
  }
  const manifest: PortraitManifest = JSON.parse(json);
  if (manifest?.complete !== true || !Array.isArray(manifest.profiles)) {
    throw new Error('Incomplete portrait manifest');
  }

  const profiles = new Set<string>();
  const sharing = new Map<string, boolean>();
  const sources = new Map<string, string>();
  const eligible = new Map<string, PortraitApproval['agents'][number]>();
  for (const { profile, targetVersion, agents } of manifest.profiles) {
    if (!text(profile) || profiles.has(profile) || targetVersion !== batch.targetVersion
      || !Array.isArray(agents) || !agents.length) throw new Error('Invalid portrait manifest version or profile');
    profiles.add(profile);
    const contacts = new Set<string>();
    const keys = new Set<string>();
    const references = new Set<string>();
    for (const agent of agents) {
      const { contact, canonicalKey, sourceReference, portrait: { reference, sha256 } } = agent;
      if (!text(contact) || contacts.has(contact) || !text(canonicalKey) || keys.has(canonicalKey)
        || !text(reference) || references.has(reference) || !text(sourceReference)
        || !text(sha256) || !/^[a-f0-9]{64}$/.test(sha256)
        || (sources.has(sourceReference) && sources.get(sourceReference) !== sha256)) {
        throw new Error('Invalid portrait manifest binding');
      }
      contacts.add(contact);
      keys.add(canonicalKey);
      references.add(reference);
      sources.set(sourceReference, sha256);
      const allowed = agent.allowSharedPortrait === true;
      if (sharing.has(sha256) && !(sharing.get(sha256) && allowed)) {
        throw new Error('Unapproved shared portrait');
      }
      sharing.set(sha256, allowed);
      if (profile === batch.profile) eligible.set(contact, agent);
    }
  }
  return eligible;
}

/** Compare a batch only after checking every eligible profile in the pinned manifest. */
export function verifyPortraitTransfers(
  approved: PortraitApproval,
  sources: ReadonlyMap<string, Buffer>,
  transfers: readonly PortraitTransfer[],
  completeManifestJson: string,
  approvedManifestSha256: string,
): ReadonlyMap<string, Buffer> {
  const pending = new Map(transfers.map(row => [row.contact, row]));
  if (!text(approved.profile) || !text(approved.targetVersion) || !pending.size
    || pending.size !== transfers.length || pending.size !== approved.agents.length) {
    throw new Error('Invalid portrait transfer inventory');
  }

  const eligible = checkManifest(approved, completeManifestJson, approvedManifestSha256);
  const usedSources = new Set<string>();
  const result = new Map<string, Buffer>();
  for (const agent of approved.agents) {
    const { contact, canonicalKey, sourceReference, portrait: { reference, sha256 } } = agent;
    const row = pending.get(contact);
    const expected = eligible.get(contact);
    if (!row || !expected || expected.canonicalKey !== canonicalKey
      || expected.sourceReference !== sourceReference || expected.portrait.reference !== reference
      || expected.portrait.sha256 !== sha256 || expected.allowSharedPortrait !== agent.allowSharedPortrait
      || row.canonicalKey !== canonicalKey || row.role !== 'agent'
      || row.profile !== approved.profile || row.targetVersion !== approved.targetVersion
      || row.sourceReference !== sourceReference
      || row.target?.verified !== true || row.target.reference !== reference) {
      throw new Error('Portrait transfer binding mismatch');
    }
    pending.delete(contact);
    usedSources.add(sourceReference);

    const source = sources.get(sourceReference);
    if (!Buffer.isBuffer(source) || !source.length || !Buffer.isBuffer(row.transferred)
      || !Buffer.isBuffer(row.target.bytes)) throw new Error('Missing portrait bytes');
    const snapshot = Buffer.from(row.target.bytes);
    if (createHash('sha256').update(source).digest('hex') !== sha256
      || !source.equals(row.transferred) || !source.equals(snapshot)) {
      throw new Error('Portrait transfer byte mismatch');
    }

    result.set(reference, snapshot);
  }
  if (usedSources.size !== sources.size) throw new Error('Unexpected portrait source');
  return result;
}
