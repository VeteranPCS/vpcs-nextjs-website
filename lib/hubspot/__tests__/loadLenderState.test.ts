import { expect, it, vi } from 'vitest';
import * as portrait from '../portrait';
import type { HubSpotReader } from '../buildDirectorySnapshot';
import { loadLenderState, type LenderStateApproval, type LenderStateEvidence } from '../loadLenderState';

vi.mock('server-only', () => ({}));

function fixture() {
  const target = { environment: 'dev-test', portalId: 'private-portal', targetVersion: 'private-version' } as const;
  const fields = {
    canonicalKey: 'key', alias: 'alias', displayName: 'label', firstName: 'first', brokerage: 'company',
    bio: 'about', militaryStatus: 'status', militaryService: 'service', individualNmls: 'individual',
    companyNmls: 'business', licensed: 'primary', other: 'secondary', active: 'visible',
    eligible: 'allowed', administrative: 'staff', lender: 'loan', reference: 'photo',
  };
  const aliases = ['newcomer', 'retained', 'unranked'];
  const approval: LenderStateApproval = { target, fields, inventory: { targetVersion: target.targetVersion,
    lenders: aliases.map((alias, i) => ({
      contact: 'private-contact-' + i, canonicalKey: 'private-key-' + i, role: 'lender',
      profile: { alias, displayName: 'Sample ' + alias, firstName: 'Sample', brokerage: 'Sample office',
        bio: '', militaryService: '', militaryStatus: '', individualNmls: '0007', companyNmls: null },
      allowSharedPortrait: true,
      portrait: { reference: 'private-photo-' + i, url: '/images/lenders/' + alias + '.webp',
        sha256: '86be52bdb7547413cafb3ed175a806a798c65de98b40849e0b974c47d187de65' },
      jurisdictions: [
        { state: 'CO', sources: i === 1 ? ['other'] : ['licensed'], highestScore: i === 2 ? null : 7,
          previousPosition: i === 1 ? 0 : null },
        { state: 'DC', sources: ['licensed', 'other'], highestScore: 1, previousPosition: null },
      ],
    })),
  } };
  const evidence: LenderStateEvidence = { target: { ...target }, current: true, complete: true,
    lenders: approval.inventory.lenders.map(({ contact, portrait }, i) => ({
      contact, publish: true, portrait: { ...portrait, role: 'lender', owner: contact, verified: true },
      scores: [{ state: 'DC', score: 1, verified: true },
        ...(i === 2 ? [] : [2, 7].map(score => ({ state: 'CO', score, verified: true })))],
    })),
    portraits: new Map(aliases.map((_, i) => ['private-photo-' + i,
      Buffer.from('UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==', 'base64')])),
  };
  const rows = aliases.map((alias, i) => ({
    id: 'private-contact-' + i, archived: false,
    properties: { key: 'private-key-' + i, alias, label: 'Sample ' + alias, first: 'Sample', company: 'Sample office',
      about: '', status: '', service: '', individual: '0007', business: null, visible: 'true', allowed: 'true',
      staff: 'false', loan: 'true', photo: 'private-photo-' + i, staffNote: 'private-note',
      primary: i === 1 ? 'DC' : 'DC, CO', secondary: i === 1 ? 'CO;DC' : 'DC' },
  }));
  const read = vi.fn<HubSpotReader>(async request => ({
    source: request, current: true, verified: true, completePage: true, provider: 'hubspot',
    ...(request.after ? { results: rows.slice(0, 2) } : { results: rows.slice(2), paging: { next: { after: 'next' } } }),
  }));
  const load = (state = 'colorado') => loadLenderState(state, approval, evidence, read);
  return { load, rows, approval, evidence, read };
}

it('joins both fields across pages and returns ranked local cards without an Area or private fields', async () => {
  const { load, read } = fixture();
  const { publicData, staffFlags } = await load();
  expect(read.mock.calls.map(([request]) => [request.kind, request.after])).toEqual([
    ['contacts', undefined], ['contacts', 'next'],
  ]);
  expect(publicData.lenderCount).toBe(3);
  expect(publicData.records.map(row => row.alias)).toEqual(['retained', 'newcomer', 'unranked']);
  expect(publicData.records[0]).toMatchObject({
    href: '/contact-lender?form=lender&lender=retained&state=colorado',
    individualNmls: '0007', companyNmls: null, imageUrl: '/images/lenders/retained.webp',
  });
  expect(staffFlags).toEqual([{ state: 'CO', alias: 'unranked', reason: 'missing-score' }]);
  expect(JSON.stringify(publicData)).not.toMatch(/private-|missing-score|contactId|AccountId|score|area=/);
  const dc = await load('washington-dc');
  expect(dc.publicData.records.map(row => row.alias)).toEqual(['newcomer', 'retained', 'unranked']);
  expect(dc.publicData.records[0]?.href).toBe('/contact-lender?form=lender&lender=newcomer&state=washington-dc');
  expect((await load('wyoming')).publicData.records).toHaveLength(0);
});

it.each([{ primary: 'DC' }, { secondary: 'DC;CO' }, { visible: 'false' }, { allowed: 'false' },
  { staff: 'true' }, { loan: 'false' }, { photo: 'different' }, { label: 'changed' }, { primary: undefined }])(
  'rejects incomplete or conflicting mapped fields %#', async change => {
    const f = fixture();
    Object.assign(f.rows[0]!.properties, change);
    await expect(f.load()).rejects.toThrow();
  });

it('holds missing pages, duplicate Contacts, target drift and missing portrait permission', async () => {
  const short = fixture();
  short.read.mockImplementationOnce(async source => ({ source, provider: 'hubspot', verified: true,
    current: true, completePage: true, results: short.rows.slice(0, 1) }));
  await expect(short.load()).rejects.toThrow();
  const duplicate = fixture();
  duplicate.rows[0]!.id = duplicate.rows[2]!.id;
  await expect(duplicate.load()).rejects.toThrow();
  const stale = fixture();
  stale.evidence.target.portalId = 'wrong';
  await expect(stale.load()).rejects.toThrow();
  const missing = fixture();
  Object.assign(missing.evidence.lenders[0]!, { publish: false });
  await expect(missing.load()).rejects.toThrow();
});

it('rejects executable authorization and license fields without invoking them', async () => {
  const get = vi.fn(() => 'CO');
  const f = fixture();
  Object.defineProperty(f.rows[0]!.properties, 'primary', { get });
  await expect(f.load()).rejects.toThrow();
  const g = fixture();
  Object.defineProperty(g.evidence.lenders[0], 'publish', { get });
  await expect(g.load()).rejects.toThrow();
  expect(get).not.toHaveBeenCalled();
});

it.each(['publish', 'current'])('rejects withdrawal of %s immediately after starting a read', async field => {
  const f = fixture();
  const pending = f.load();
  if (field === 'publish') Object.assign(f.evidence.lenders[2]!, { publish: false });
  else Object.assign(f.evidence, { current: false });
  await expect(pending.then(result => result.publicData.lenderCount)).rejects.toThrow(/lender state read/);
  expect(f.read).toHaveBeenCalledTimes(1);
});

it.each(['publish', 'current', 'inventory', 'field map', 'portrait', 'Contact', 'getter'])(
  'rechecks %s after the last page during portrait inspection', async change => {
    const f = fixture();
    const inspect = portrait.inspectPortrait;
    const get = vi.fn(() => true);
    const spy = vi.spyOn(portrait, 'inspectPortrait').mockImplementationOnce(async (...args) => {
      const result = await inspect(...args);
      switch (change) {
        case 'publish': Object.assign(f.evidence.lenders[0]!, { publish: false }); break;
        case 'current': Object.assign(f.evidence, { current: false }); break;
        case 'inventory': f.approval.inventory.lenders[0]!.profile.alias = 'different'; break;
        case 'field map': f.approval.fields.other = 'different'; break;
        case 'portrait': f.evidence.portraits.get('private-photo-0')!.fill(0); break;
        case 'Contact': f.rows[2]!.properties.visible = 'false'; break;
        case 'getter': Object.defineProperty(f.evidence, 'current', { get }); break;
      }
      return result;
    });
    try {
      await expect(f.load()).rejects.toThrow(/lender state read/);
      expect(spy).toHaveBeenCalled();
      expect(get).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });
