import 'server-only';
import { isDeepStrictEqual, types } from 'node:util';
import { US_STATES } from '@/constants/usStates';
import type { HubSpotReader } from './buildDirectorySnapshot';
import type { DirectoryApproval } from './directoryIngest';
import { exposesKey } from './exposesKey';
import { buildLenderCardLink } from './lenderCardLink';
import { buildLenderDirectory, type LenderEvidence, type LenderInventory } from './lenderDirectory';

type Observed = LenderEvidence['lenders'][number];
const fields = ['canonicalKey', 'alias', 'displayName', 'firstName', 'brokerage', 'bio', 'militaryStatus',
  'militaryService', 'individualNmls', 'companyNmls', 'licensed', 'other', 'active', 'eligible',
  'administrative', 'lender', 'reference'] as const;
type Field = typeof fields[number];

export type LenderStateApproval = {
  target: DirectoryApproval['target'];
  inventory: LenderInventory;
  fields: Record<Field, string>;
};

export type LenderStateEvidence = {
  target: DirectoryApproval['target'];
  complete: true;
  current: true;
  lenders: readonly (Pick<Observed, 'contact' | 'portrait' | 'scores'> & { publish: true })[];
  portraits: ReadonlyMap<string, Buffer>;
};

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('Incomplete or conflicting lender state read');
}

// Reject executable fields before structuredClone can observe a changing value.
function plain(value: unknown): void {
  if (!value || typeof value !== 'object') return;
  check(!types.isProxy(value) && [Object.prototype, Array.prototype, null].includes(Object.getPrototypeOf(value)));
  for (const field of Object.values(Object.getOwnPropertyDescriptors(value))) {
    check('value' in field);
    plain(field.value);
  }
}

function currentEvidence(evidence: LenderStateEvidence) {
  check(!types.isProxy(evidence) && Object.values(Object.getOwnPropertyDescriptors(evidence)).every(field => 'value' in field));
  const { portraits, ...observations } = evidence;
  plain(observations);
  return { portraits, observations };
}

/** Reader is scoped to the complete approved lender slice, never a state-filtered subset.
 * Scores and publication-approved media come from independent, same-target observations. */
export async function loadLenderState(
  stateSlug: string, approval: LenderStateApproval, evidence: LenderStateEvidence, read: HubSpotReader,
) {
  const state = US_STATES.find(row => row.slug === stateSlug)?.code;
  plain(approval);
  const approved = structuredClone(approval);
  const { target, inventory, fields: map } = approved;
  const { portraits, observations } = currentEvidence(evidence);
  const proof = structuredClone(observations);
  const { targetVersion } = target;
  check(state && target.environment === 'dev-test' && typeof target.portalId === 'string'
    && target.portalId.trim() && target.portalId.trim() === target.portalId && inventory.targetVersion === targetVersion
    && typeof targetVersion === 'string' && targetVersion.trim() && targetVersion.trim() === targetVersion
    && isDeepStrictEqual(proof.target, target) && proof.complete === true && proof.current === true);
  const properties = fields.map(field => map[field]);
  check(properties.every(key => typeof key === 'string' && key && key.trim() === key)
    && new Set(properties).size === fields.length);
  const pending = new Map(proof.lenders.map(row => [row.contact, row]));
  check(pending.size && pending.size === proof.lenders.length && pending.size === inventory.lenders.length
    && inventory.lenders.every(row => pending.has(row.contact)));
  const images = new Map<string, Buffer>();
  for (const [key, bytes] of portraits) {
    check(Buffer.isBuffer(bytes));
    images.set(key, Buffer.from(bytes));
  }

  // Project only pinned inputs. A withdrawal observed at any boundary aborts the whole build.
  function requireCurrent() {
    plain(approval);
    const latest = currentEvidence(evidence);
    check(isDeepStrictEqual(approval, approved) && isDeepStrictEqual(latest.observations, proof)
      && isDeepStrictEqual(latest.portraits, images));
  }
  type Page = Awaited<ReturnType<HubSpotReader>>;
  const pages: { observed: Page; pinned: Page }[] = [];
  const lenders: Observed[] = [];
  const seen = new Set<string>();
  let after: string | undefined;
  for (;;) {
    const request = { ...target, kind: 'contacts' as const, properties, ...(after && { after }) };
    const response = await read(structuredClone(request));
    requireCurrent();
    plain(response);
    const page = structuredClone(response);
    pages.push({ observed: response, pinned: page });
    check(page.provider === 'hubspot' && page.verified === true && page.current === true
      && page.completePage === true && isDeepStrictEqual(page.source, request) && Array.isArray(page.results));
    for (const row of page.results) {
      check('id' in row && row.archived === false);
      const observed = pending.get(row.id);
      check(observed?.publish === true);
      pending.delete(row.id);
      const get = (key: Field) => {
        check(Object.hasOwn(row.properties, map[key]));
        const value = row.properties[map[key]];
        check(typeof value === 'string');
        return value;
      };
      check(get('lender') === 'true' && get('active') === 'true' && get('eligible') === 'true'
        && get('administrative') === 'false' && get('reference') === observed.portrait.reference);
      const companyNmls = row.properties[map.companyNmls] === null && Object.hasOwn(row.properties, map.companyNmls)
        ? null : get('companyNmls');
      lenders.push({
        contact: row.id, canonicalKey: get('canonicalKey'), role: 'lender', active: true, eligible: true,
        administrative: false, verified: true, licensed: get('licensed'), other: get('other'),
        scores: observed.scores, portrait: observed.portrait,
        profile: {
          alias: get('alias'), displayName: get('displayName'), firstName: get('firstName'),
          brokerage: get('brokerage'), bio: get('bio'), militaryStatus: get('militaryStatus'),
          militaryService: get('militaryService'), individualNmls: get('individualNmls'), companyNmls,
        },
      });
    }
    if (page.paging === undefined) break;
    const cursor = page.paging.next.after;
    check(page.results.length && pending.size && (typeof cursor === 'string' || Number.isSafeInteger(cursor)));
    after = String(cursor);
    check(after && after.trim() === after && !seen.has(after));
    seen.add(after);
  }
  check(!pending.size);
  const directory = await buildLenderDirectory(targetVersion, { targetVersion, lenders }, inventory, images);
  const privateKeys = new Set([target.portalId.toLowerCase(), targetVersion.toLowerCase()]);
  const records = (directory.byState[state] ?? []).map(profile => {
    check(Object.values(profile).every(value => value === null || !exposesKey(value, privateKeys)));
    const href = buildLenderCardLink(directory, { alias: profile.alias, state });
    return Object.freeze({ ...profile, href });
  });
  const publicData = Object.freeze({ stateCode: state, lenderCount: records.length, records: Object.freeze(records) });
  for (const { observed, pinned } of pages) {
    plain(observed);
    check(isDeepStrictEqual(observed, pinned));
  }
  requireCurrent();
  return { publicData, staffFlags: directory.staffFlags.filter(flag => flag.state === state) };
}
