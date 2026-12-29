import { exposesKey } from './exposesKey';
import { US_STATE_CODES } from '@/constants/usStates';
import { inspectPortrait } from './portrait';

type Profile = {
  alias: string;
  displayName: string;
  firstName: string;
  brokerage: string;
  bio: string;
  militaryStatus: string;
  militaryService: string;
  individualNmls: string;
  companyNmls: string | null;
};

type Lender = {
  contact: string;
  canonicalKey: string;
  role: 'lender';
  profile: Profile;
  portrait: { reference: string; sha256: string; url: string };
};

type Source = 'licensed' | 'other';

// Independent, complete servicing roster. Inventory order breaks ties among new listings.
export type LenderInventory = {
  targetVersion: string;
  lenders: readonly (Lender & {
    allowSharedPortrait?: boolean;
    jurisdictions: readonly {
      state: string;
      sources: readonly Source[];
      highestScore: number | null;
      previousPosition: number | null;
    }[];
  })[];
};

export type LenderEvidence = {
  targetVersion: string;
  lenders: readonly (Lender & {
    active: boolean;
    eligible: boolean;
    verified: boolean;
    administrative: boolean;
    licensed: string;
    other: string;
    scores: readonly { state: string; score: number; verified: boolean }[];
    portrait: Lender['portrait'] & { owner: string; role: 'lender'; verified: boolean };
  })[];
};

export type LenderDirectory = {
  byState: Record<string, (Profile & { imageUrl: string })[]>;
  staffFlags: { state: string; alias: string; reason: 'missing-score' }[];
};

function check(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new Error(`Invalid lender directory: ${reason}`);
}

function text(value: string) {
  return typeof value === 'string' && value.length > 0 && value.trim() === value;
}

function licenses(row: LenderEvidence['lenders'][number]) {
  const states = new Map<string, Set<Source>>();
  for (const field of ['licensed', 'other'] as const) {
    const raw = row[field];
    check(typeof raw === 'string', 'missing license field');
    if (!raw.trim()) continue;
    for (const token of raw.split(field === 'licensed' ? ',' : ';')) {
      const code = token.trim().toUpperCase();
      check(/^[a-zA-Z]{2}$/.test(token.trim()) && US_STATE_CODES.includes(code), 'unknown jurisdiction');
      const sources = states.get(code) ?? new Set<Source>();
      states.set(code, sources.add(field));
    }
  }
  return states;
}

function publicProfile(expected: Profile, observed: Profile, privateKeys: Set<string>): Profile {
  const { alias, displayName, firstName, brokerage, bio, militaryStatus, militaryService,
    individualNmls, companyNmls } = expected;
  const profile = { alias, displayName, firstName, brokerage, bio, militaryStatus, militaryService,
    individualNmls, companyNmls };
  for (const key of Object.keys(profile) as (keyof Profile)[]) {
    const value = profile[key];
    check(value === observed[key] && ((key === 'companyNmls' && value === null)
      || (typeof value === 'string' && !exposesKey(value, privateKeys))), 'profile');
  }
  check(text(displayName) && text(firstName) && alias.length <= 128 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(alias)
    && /^\d+$/.test(individualNmls) && (companyNmls === null || /^\d+$/.test(companyNmls)), 'public identity');
  return profile;
}

/** Offline projection. Only byState is public. No Area or billing address grants a license. */
export async function buildLenderDirectory(
  targetVersion: string,
  evidence: LenderEvidence,
  inventory: LenderInventory,
  portraits: ReadonlyMap<string, Buffer>,
): Promise<LenderDirectory> {
  check(text(targetVersion) && evidence.targetVersion === targetVersion
    && inventory.targetVersion === targetVersion, 'version');
  const pending = new Map(evidence.lenders.map(row => [row.contact, row]));
  check(pending.size > 0 && pending.size === evidence.lenders.length
    && pending.size === inventory.lenders.length && portraits.size === pending.size, 'inventory');
  const privateKeys = new Set(inventory.lenders.flatMap(row =>
    [row.contact, row.canonicalKey, row.portrait.reference].map(key => key.toLowerCase())));
  const keys = new Set<string>();
  const aliases = new Set<string>();
  const references = new Set<string>();
  const paths = new Set<string>();
  const sharing = new Map<string, boolean>();
  const positions = new Set<string>();
  const checks: { bytes: Buffer; sha256: string; url: string }[] = [];
  const rows: { state: string; score: number | null; position: number | null;
    display: Profile & { imageUrl: string } }[] = [];

  for (const approved of inventory.lenders) {
    const { contact, canonicalKey, portrait } = approved;
    const row = pending.get(contact);
    check(row && text(contact) && text(canonicalKey) && !keys.has(canonicalKey)
      && row.canonicalKey === canonicalKey && row.role === 'lender' && approved.role === 'lender'
      && row.active === true && row.eligible === true && row.verified === true
      && row.administrative === false, 'identity or eligibility');
    pending.delete(contact);
    keys.add(canonicalKey);
    const profile = publicProfile(approved.profile, row.profile, privateKeys);
    check(!aliases.has(profile.alias), 'duplicate alias');
    aliases.add(profile.alias);

    const { reference, sha256, url } = portrait;
    const bytes = portraits.get(reference);
    const stem = /^\/images\/lenders\/([A-Za-z0-9_-]+)\.(?:jpe?g|png|webp)$/.exec(url)?.[1];
    check(bytes && text(reference) && !references.has(reference) && text(url) && stem
      && !exposesKey(stem, privateKeys) && !paths.has(url.toLowerCase())
      && row.portrait?.owner === contact && row.portrait.role === 'lender' && row.portrait.verified === true
      && row.portrait.reference === reference && row.portrait.sha256 === sha256 && row.portrait.url === url,
      'portrait binding');
    const allowed = approved.allowSharedPortrait === true;
    check(!sharing.has(sha256) || (allowed && sharing.get(sha256)), 'shared portrait');
    sharing.set(sha256, allowed);
    references.add(reference);
    paths.add(url.toLowerCase());
    checks.push({ bytes, sha256, url });

    const states = licenses(row);
    check(states.size > 0 && states.size === approved.jurisdictions.length, 'license inventory');
    const scores = new Map<string, number>();
    for (const { state, verified, score } of row.scores) {
      check(states.has(state) && verified === true && Number.isFinite(score), 'score evidence');
      scores.set(state, Math.max(scores.get(state) ?? -Infinity, score));
    }
    for (const { state, sources, highestScore, previousPosition } of approved.jurisdictions) {
      const actual = states.get(state);
      check(actual && Array.isArray(sources) && actual.size === sources.length, 'license provenance');
      for (let index = 0; index < sources.length; index++) {
        const field = Object.getOwnPropertyDescriptor(sources, index);
        check(field && actual.delete(field.value), 'license provenance');
      }
      states.delete(state);
      const score = scores.get(state) ?? null;
      check(score === highestScore, 'score drift');
      if (previousPosition !== null) {
        const slot = state + ':' + previousPosition;
        check(Number.isSafeInteger(previousPosition) && previousPosition >= 0 && !positions.has(slot), 'placement');
        positions.add(slot);
      }
      rows.push({ state, score, position: previousPosition, display: { ...profile, imageUrl: url } });
    }
  }

  for (const { bytes, sha256, url } of checks) {
    const image = await inspectPortrait(bytes, sha256);
    check(url.endsWith(image.suggestedExtension) || (image.format === 'jpeg' && url.endsWith('.jpeg')), 'format');
  }

  rows.sort((a, b) => {
    if (a.score !== b.score) return (b.score ?? -Infinity) - (a.score ?? -Infinity);
    if (a.position === b.position) return 0;
    return (a.position ?? Infinity) - (b.position ?? Infinity);
  });
  const byState: LenderDirectory['byState'] = Object.create(null);
  const staffFlags: LenderDirectory['staffFlags'] = [];
  for (const { state, score, display } of rows) {
    (byState[state] ??= []).push(display);
    if (score === null) staffFlags.push({ state, alias: display.alias, reason: 'missing-score' });
  }
  return { byState, staffFlags };
}
