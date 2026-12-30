import { describe, expect, it, vi } from 'vitest';
import type { LenderEvidence, LenderInventory } from '../lenderDirectory';
import { createLenderSelectionResolver } from '../lenderSelection';

vi.mock('server-only', () => ({}));

const version = 'sample-current';
const selection = { alias: 'aspen', state: 'CO' };

function fixture() {
  const portraits = new Map<string, Buffer>();
  const approved: LenderInventory['lenders'][number][] = [];
  const observed: LenderEvidence['lenders'][number][] = [];
  for (const alias of ['aspen', 'birch']) {
    const contact = 'contact-' + alias;
    const canonicalKey = 'key-' + alias;
    const profile = {
      alias, displayName: 'Sample ' + alias, firstName: 'Sample', brokerage: 'Sample Brokerage',
      bio: '', militaryService: '', militaryStatus: '', individualNmls: '0007', companyNmls: null,
    };
    const portrait = {
      reference: 'file-' + alias, url: '/images/lenders/' + alias + '.webp',
      sha256: '86be52bdb7547413cafb3ed175a806a798c65de98b40849e0b974c47d187de65',
    };
    portraits.set(portrait.reference, Buffer.from('UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==', 'base64'));
    const aspen = alias === 'aspen';
    const jurisdictions: LenderInventory['lenders'][number]['jurisdictions'] = [
      { state: 'CO', sources: ['licensed'], highestScore: aspen ? null : 9, previousPosition: null },
      { state: 'DC', sources: ['other'], highestScore: null, previousPosition: null },
    ];
    approved.push({
      contact, canonicalKey, role: 'lender', profile, portrait, allowSharedPortrait: true,
      jurisdictions: aspen ? jurisdictions : jurisdictions.slice(0, 1),
    });
    observed.unshift({
      contact, canonicalKey, role: 'lender', profile: { ...profile },
      active: true, eligible: true, verified: true, administrative: false,
      portrait: { ...portrait, owner: contact, role: 'lender', verified: true },
      licensed: 'CO', other: aspen ? 'DC' : '',
      scores: aspen ? [] : [{ state: 'CO', score: 9, verified: true }],
    });
  }
  const evidence: LenderEvidence = { targetVersion: version, lenders: observed };
  const inventory: LenderInventory = { targetVersion: version, lenders: approved };
  const build = () => createLenderSelectionResolver(version, evidence, inventory, portraits);
  return { build, approved, observed, evidence, inventory, portraits };
}

describe('createLenderSelectionResolver', () => {
  it('selects by alias within a licensed state independently of scores or Areas', async () => {
    const resolve = await fixture().build();
    expect(resolve(selection, version)).toStrictEqual({ contact: 'contact-aspen', state: 'CO' });
    expect(resolve({ alias: 'birch', state: 'CO' }, version)).toEqual({ contact: 'contact-birch', state: 'CO' });
    expect(resolve({ alias: 'aspen', state: 'DC' }, version)).toEqual({ contact: 'contact-aspen', state: 'DC' });
    expect(() => resolve({ alias: 'birch', state: 'DC' }, version)).toThrow(/Unavailable/);
  });

  it('rejects stale, unknown, inexact and caller-controlled bindings', async () => {
    const resolve = await fixture().build();
    expect(() => resolve(selection, 'old')).toThrow(/Stale/);
    for (const change of [
      { alias: 'unknown' }, { alias: 'Aspen' }, { alias: 'contact-aspen' }, { alias: 'key-aspen' },
      { state: 'co' }, { state: ' CO' }, { state: 'ZZ' }, { state: 'Colorado' }, { state: 'WY' },
      { area: 'North' }, { contact: 'contact-birch' }, { role: 'agent' }, { targetVersion: version },
    ]) expect(() => resolve({ ...selection, ...change }, version)).toThrow();
  });

  it('requires two own data fields without evaluating accessors', async () => {
    const resolve = await fixture().build();
    let reads = 0;
    for (const value of [
      Object.assign(Object.create({ alias: 'aspen' }), { state: 'CO', contact: 'other' }),
      Object.defineProperty({ ...selection }, 'contact', { value: 'other' }),
      { ...selection, [Symbol('extra')]: true },
      { get alias() { reads++; return 'aspen'; }, state: 'CO' },
    ]) expect(() => resolve(value, version)).toThrow(/Invalid/);
    expect(reads).toBe(0);
  });

  it.each([
    { role: 'agent' }, { administrative: true }, { eligible: false }, { active: false },
    { verified: false }, { licensed: '' },
  ])('refuses an untrusted roster %j', async change => {
    const { build, observed } = fixture();
    for (const row of observed) if (row.profile.alias === 'aspen') Object.assign(row, change);
    await expect(build()).rejects.toThrow();
  });

  it('rejects ambiguous, absent and stale snapshots', async () => {
    const duplicate = fixture();
    for (const row of [...duplicate.approved, ...duplicate.observed]) row.profile.alias = 'aspen';
    await expect(duplicate.build()).rejects.toThrow(/duplicate alias/);
    const absent = fixture();
    absent.observed.pop();
    await expect(absent.build()).rejects.toThrow(/inventory/);
    const stale = fixture();
    stale.evidence.targetVersion = stale.inventory.targetVersion = 'old';
    await expect(stale.build()).rejects.toThrow(/version/);
  });

  it('withholds resolution for missing, substituted or unverified portraits', async () => {
    const missing = fixture();
    missing.portraits.delete('file-aspen');
    await expect(missing.build()).rejects.toThrow(/inventory/);
    const changed = fixture();
    changed.portraits.set('file-aspen', Buffer.from('changed'));
    await expect(changed.build()).rejects.toThrow(/digest/);
    const unverified = fixture();
    for (const row of unverified.observed) row.portrait.verified = false;
    await expect(unverified.build()).rejects.toThrow(/portrait binding/);
  });

  it('rejects a changing approved Contact before it can bind a different lender', async () => {
    const { build, approved } = fixture();
    let reads = 0;
    const aspen = approved.find(row => row.profile.alias === 'aspen');
    if (!aspen) throw new Error('Missing fixture');
    Object.defineProperty(aspen, 'contact', {
      get: () => ++reads === 1 ? 'contact-birch' : 'contact-aspen',
    });
    await expect(build().then(resolve => resolve(selection, version))).rejects.toThrow(/snapshot/);
    expect(reads).toBe(0);
  });

  it('rejects nested accessors in both evidence and inventory without reading them', async () => {
    for (const source of ['approved', 'observed'] as const) {
      const input = fixture();
      const getter = vi.fn(() => 'aspen');
      const row = input[source].find(item => item.profile.alias === 'aspen');
      if (!row) throw new Error('Missing fixture');
      Object.defineProperty(row.profile, 'alias', { get: getter });
      await expect(input.build()).rejects.toThrow(/snapshot/);
      expect(getter).not.toHaveBeenCalled();
    }
  });

  it('pins the validated snapshot and returns detached private results', async () => {
    const { build, approved } = fixture();
    const pending = build();
    for (const row of approved) row.contact = 'changed';
    const resolve = await pending;
    resolve(selection, version).contact = 'changed';
    expect(resolve(selection, version)).toEqual({ contact: 'contact-aspen', state: 'CO' });
  });
});
