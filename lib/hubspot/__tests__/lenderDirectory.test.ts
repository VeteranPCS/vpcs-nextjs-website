import { describe, expect, it } from 'vitest';
import { buildLenderDirectory, type LenderEvidence, type LenderInventory } from '../lenderDirectory';

const version = 'sample-v1';
const digest = '86be52bdb7547413cafb3ed175a806a798c65de98b40849e0b974c47d187de65';
const bytes = () => Buffer.from('UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==', 'base64');

function lender(alias = 'aspen', score: number | null = 8, position: number | null = null) {
  const profile = {
    alias, displayName: 'Sample ' + alias, firstName: 'Sample', brokerage: 'Sample Brokerage',
    bio: 'Sample bio', militaryStatus: 'Veteran', militaryService: 'Army',
    individualNmls: '0007', companyNmls: '0008',
  };
  const portrait = { reference: 'file-' + alias, url: '/images/lenders/' + alias + '.webp', sha256: digest };
  const approved: LenderInventory['lenders'][number] = {
    contact: 'contact-' + alias, canonicalKey: 'key-' + alias, role: 'lender', profile, portrait,
    allowSharedPortrait: true,
    jurisdictions: [
      { state: 'CO', sources: ['licensed'], highestScore: score, previousPosition: position },
      { state: 'DC', sources: ['licensed', 'other'], highestScore: 2, previousPosition: null },
      { state: 'WY', sources: ['other'], highestScore: null, previousPosition: null },
    ],
  };
  const observed: LenderEvidence['lenders'][number] = {
    contact: 'contact-' + alias, canonicalKey: 'key-' + alias, role: 'lender',
    profile: { ...profile }, active: true, eligible: true, administrative: false, verified: true,
    portrait: { ...portrait, owner: 'contact-' + alias, role: 'lender', verified: true },
    licensed: 'CO, dc, CO', other: 'DC; WY',
    scores: [
      { state: 'DC', score: 2, verified: true },
      ...(score === null ? [] : [score - 1, score, score - 2].map(value =>
        ({ state: 'CO', score: value, verified: true }))),
    ],
  };
  return { approved, observed };
}

function fixture(...entries: ReturnType<typeof lender>[]) {
  const inventory: LenderInventory = { targetVersion: version, lenders: entries.map(e => e.approved) };
  const evidence: LenderEvidence = { targetVersion: version, lenders: entries.map(e => e.observed).reverse() };
  const portraits = new Map(entries.map(e => [e.approved.portrait.reference, bytes()]));
  const build = () => buildLenderDirectory(version, evidence, inventory, portraits);
  return { build, evidence, inventory, portraits };
}

describe('buildLenderDirectory', () => {
  it('unions explicit licenses including DC without Areas and emits only approved public fields', async () => {
    const entry = lender();
    Object.assign(entry.observed.profile, { privateNote: 'staff only' });
    const { byState, staffFlags } = await fixture(entry).build();
    const display = { ...entry.approved.profile, imageUrl: '/images/lenders/aspen.webp' };
    expect(byState).toEqual({ CO: [display], DC: [display], WY: [display] });
    expect(staffFlags).toEqual([{ state: 'WY', alias: 'aspen', reason: 'missing-score' }]);
  });

  it('uses either field alone and preserves a missing company NMLS', async () => {
    const entry = lender();
    entry.approved.profile.companyNmls = entry.observed.profile.companyNmls = null;
    entry.observed.licensed = '';
    entry.observed.other = 'DC';
    entry.observed.scores = [{ state: 'DC', score: 2, verified: true }];
    entry.approved.jurisdictions = [{ state: 'DC', sources: ['other'], highestScore: 2, previousPosition: null }];
    expect((await fixture(entry).build()).byState.DC).toMatchObject([{ companyNmls: null }]);
    entry.observed.licensed = 'DC';
    entry.observed.other = '';
    entry.approved.jurisdictions = [{ state: 'DC', sources: ['licensed'], highestScore: 2, previousPosition: null }];
    expect(Object.keys((await fixture(entry).build()).byState)).toEqual(['DC']);
  });

  it('ranks per state, retains prior placement before new ties and flags missing after negative scores', async () => {
    const { byState, staffFlags } = await fixture(
      lender('new'), lender('missing', null, 0), lender('later', 8, 2), lender('zero', 0),
      lender('early', 8, 1), lender('negative', -1), lender('highest', 9),
    ).build();
    expect(byState.CO?.map(row => row.alias)).toEqual([
      'highest', 'early', 'later', 'new', 'zero', 'negative', 'missing',
    ]);
    expect(byState.DC?.map(row => row.alias)).toEqual([
      'new', 'missing', 'later', 'zero', 'early', 'negative', 'highest',
    ]);
    expect(staffFlags.filter(flag => flag.state === 'CO')).toEqual([
      { state: 'CO', alias: 'missing', reason: 'missing-score' },
    ]);
  });

  it.each([
    { active: false }, { verified: false }, { administrative: true }, { eligible: false },
    { role: 'agent' }, { contact: 'unknown' }, { canonicalKey: 'wrong' }, { licensed: 'CO' },
    { other: 'DC;WY;TX' }, { other: 'DC' }, { licensed: 'CO, DC, XX' }, { licensed: 'COLORADO, DC' },
    { licensed: '', other: '' }, { other: undefined }, { scores: [] },
    { scores: [{ state: 'CO', score: 8, verified: false }] },
    { scores: [{ state: 'TX', score: 9, verified: true }] },
    { scores: [{ state: 'CO', score: NaN, verified: true }] },
  ])('rejects the entire batch for invalid observation %j', async change => {
    const entry = lender();
    Object.assign(entry.observed, change);
    await expect(fixture(lender('birch'), entry).build()).rejects.toThrow();
  });

  it('rejects missing, extra, empty and stale inventories', async () => {
    await expect(fixture().build()).rejects.toThrow();
    const { build, evidence } = fixture(lender());
    evidence.targetVersion = 'old';
    await expect(build()).rejects.toThrow(/version/);
    evidence.targetVersion = version;
    evidence.lenders = [];
    await expect(build()).rejects.toThrow(/inventory/);
    evidence.lenders = [lender().observed, lender('other').observed];
    await expect(build()).rejects.toThrow(/inventory/);
  });

  it('rejects score and NMLS drift, conflicting placements and duplicate identities', async () => {
    const entry = lender();
    entry.observed.profile.individualNmls = '0009';
    await expect(fixture(entry).build()).rejects.toThrow(/profile/);
    entry.observed.profile.individualNmls = '0007';
    entry.observed.scores = [...entry.observed.scores, { state: 'CO', score: 11, verified: true }];
    await expect(fixture(entry).build()).rejects.toThrow(/score/);
    await expect(fixture(lender('one', 1, 1), lender('two', 2, 1)).build()).rejects.toThrow(/placement/);
    await expect(fixture(lender(), lender()).build()).rejects.toThrow(/inventory/);
  });

  it.each([
    { role: 'agent' }, { owner: 'other' }, { verified: false }, { url: '/images/agents/aspen.webp' },
    { url: '/images/lenders/KEY-Birch.webp' }, { url: '/images/lenders/BIRCH.webp' },
    { url: '/images/lenders/aspen.png' },
  ])('rejects wrong portrait evidence %j', async change => {
    const entry = lender();
    if (typeof change.url === 'string') entry.approved.portrait.url = change.url;
    Object.assign(entry.observed.portrait, change);
    await expect(fixture(entry, lender('birch')).build()).rejects.toThrow();
  });

  it('publishes an exact 128-character intake alias and rejects a longer one', async () => {
    const entry = lender();
    const limit = 'a'.repeat(128);
    entry.observed.profile.alias = entry.approved.profile.alias = limit;
    const { byState } = await fixture(entry).build();
    expect(byState.CO?.[0]?.alias).toBe(limit);
    entry.observed.profile.alias = entry.approved.profile.alias = limit + 'b';
    await expect(fixture(entry).build()).rejects.toThrow(/public identity/);
  });

  it('rejects public aliases matching another approved private reference', async () => {
    await expect(fixture(lender('file-birch'), lender('birch')).build()).rejects.toThrow(/profile/);
  });

  it.each(['CO', 'DC'])('rejects sparse approved source membership for %s', async state => {
    const entry = lender();
    const sources: ('licensed' | 'other')[] = state === 'CO' ? Array(1) : ['licensed', 'other'];
    if (state === 'DC') delete sources[1];
    entry.approved.jurisdictions = entry.approved.jurisdictions.map(row =>
      row.state === state ? { ...row, sources } : row);
    await expect(fixture(entry).build()).rejects.toThrow(/provenance/);
  });

  it.each([
    ['bio', 'See (Contact-BIRCH) for details.'],
    ['brokerage', 'Sample / key-aspen'],
    ['displayName', 'Sample [file-birch]'],
    ['alias', 'sample-key-birch-public'],
  ] as const)('rejects embedded inventory keys in approved %s', async (field, value) => {
    const entry = lender();
    entry.observed.profile[field] = entry.approved.profile[field] = value;
    await expect(fixture(entry, lender('birch')).build()).rejects.toThrow(/profile/);
  });

  it('rejects a private reference embedded in a public portrait stem', async () => {
    const entry = lender();
    entry.observed.portrait.url = entry.approved.portrait.url = '/images/lenders/sample_FILE-birch_2.webp';
    await expect(fixture(entry, lender('birch')).build()).rejects.toThrow(/portrait/);
  });

  it('allows short key fragments inside unrelated words and public numbers', async () => {
    const { approved, observed } = lender();
    approved.contact = observed.contact = observed.portrait.owner = 'a';
    approved.canonicalKey = observed.canonicalKey = '07';
    approved.profile.bio = observed.profile.bio = 'Sample housing guidance for 107 families.';
    const result = await fixture({ approved, observed }).build();
    expect(result.byState.CO).toHaveLength(1);
  });

  it('requires approved sharing, complete media and matching bytes', async () => {
    const entry = lender();
    entry.approved.allowSharedPortrait = false;
    await expect(fixture(entry, lender('birch')).build()).rejects.toThrow(/shared/);
    const { build, portraits } = fixture(entry);
    portraits.clear();
    await expect(build()).rejects.toThrow(/inventory/);
    portraits.set('file-aspen', Buffer.from('changed'));
    await expect(build()).rejects.toThrow(/digest/);
  });
});
