import { describe, expect, it, vi } from 'vitest';
import { ingestDirectory, type DirectoryApproval, type DirectoryReader } from '../directoryIngest';

vi.mock('server-only', () => ({}));

const targetVersion = 'sample-v1';
const target = { environment: 'dev-test', portalId: 'test-portal', targetVersion } as const;
const associations = {
  'agent-to-assignment': { typeId: 1, category: 'USER_DEFINED', label: 'serves' },
  'assignment-to-agent': { typeId: 2, category: 'USER_DEFINED', label: 'assigned' },
  'assignment-to-area': { typeId: 3, category: 'USER_DEFINED', label: 'covers' },
  'area-to-assignment': { typeId: 4, category: 'USER_DEFINED', label: 'coverage' },
};
const contact = '101';
const portrait = { reference: 'file-1', url: '/images/agents/aspen.webp',
  sha256: '86be52bdb7547413cafb3ed175a806a798c65de98b40849e0b974c47d187de65' };
const profile = {
  alias: 'aspen', displayName: 'Sample Aspen', imageUrl: portrait.url, firstName: 'Sample',
  brokerage: null, militaryStatus: '', militaryService: '', bio: 'Public text',
};

function approval(): DirectoryApproval {
  return {
    target, associations,
    fields: {
      contacts: { active: 'live', eligible: 'listed', agent: 'is_agent', administrative: 'staff',
        canonicalKey: 'key', alias: 'slug', displayName: 'name', reference: 'photo', firstName: 'first',
        brokerage: 'company', militaryStatus: 'status', militaryService: 'service', bio: 'about' },
      areas: { active: 'live', name: 'title', state: 'region', kind: 'type' },
      assignments: { active: 'live', eligible: 'listed', role: 'role', score: 'points', state: 'region' },
    },
    publication: { targetVersion, areas: [] },
    profiles: { targetVersion, profiles: [profile], privateKeys: ['private-note'] },
    portraits: new Map([['file-1', Buffer.from('UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==', 'base64')]]),
    inventory: { targetVersion, agents: [{
      contact, canonicalKey: 'key-1', alias: 'aspen', displayName: 'Sample Aspen', portrait,
      coverage: [
        { state: 'CO', area: 'North Hills', score: 7, previousPosition: null, tieOrder: 1 },
        { state: 'CO', area: 'South', score: 8, previousPosition: null, tieOrder: 2 },
      ],
    }] },
    coverageInventory: { targetVersion, areas: [
      { id: '201', state: 'CO', name: 'North Hills', kind: 'service' },
      { id: '202', state: 'CO', name: 'South', kind: 'service' },
    ], assignments: [
      { id: '301', areaId: '201', contact, state: 'CO', score: 7, role: 'agent', status: 'active', eligible: true },
      { id: '302', areaId: '202', contact, state: 'CO', score: 8, role: 'agent', status: 'active', eligible: true },
    ] },
  };
}

function fixture() {
  const records = {
    contacts: [{ id: '101', archived: false, properties: {
      live: 'true', listed: 'true', is_agent: 'true', staff: 'false', key: 'key-1', slug: 'aspen',
      name: 'Sample Aspen', photo: 'file-1', first: 'Sample', company: null, status: '', service: '',
      about: 'Public text', internal: 'omit',
    } }],
    areas: ['North Hills', 'South'].map((title, i) => ({
      id: String(201 + i), archived: false, properties: { title, region: 'CO', live: 'true', type: 'service' },
    })),
    assignments: ['7', '8'].map((points, i) => ({
      id: String(301 + i), archived: false,
      properties: { points, region: 'CO', live: 'true', listed: 'true', role: 'agent' },
    })),
  };
  const edges: Record<string, number[]> = {
    '101:agent-to-assignment': [301, 302],
    '301:assignment-to-agent': [101], '302:assignment-to-agent': [101],
    '301:assignment-to-area': [201], '302:assignment-to-area': [202],
    '201:area-to-assignment': [301], '202:area-to-assignment': [302],
  };
  const read: DirectoryReader = async request => {
    const rows = request.kind === 'associations'
      ? edges[request.from + ':' + request.direction]!.map(toObjectId => ({
        toObjectId, associationTypes: [associations[request.direction]],
      })) : records[request.kind];
    const offset = request.after ? 1 : 0;
    return { source: request, verified: true, current: true, completePage: true, results: rows.slice(offset, offset + 1),
      paging: rows.length > offset + 1 ? { next: { after: 'next' } } : undefined };
  };
  return { records, edges, read };
}

describe('ingestDirectory', () => {
  it('reads both object and association pages and exposes only approved multi-Area display data', async () => {
    const { read } = fixture();
    const reader = vi.fn(read);
    const card = { alias: 'aspen', displayName: 'Sample Aspen', imageUrl: portrait.url };
    expect(await ingestDirectory(approval(), reader)).toEqual({
      directory: { CO: { 'North Hills': [card], South: [card] } }, matchingAreas: [], profiles: [profile],
    });
    expect(reader.mock.calls.filter(([request]) => request.after).map(([request]) => request.kind))
      .toEqual(['areas', 'assignments', 'associations']);
  });

  it.each(['7.0000000000000001', '6.9999999999999999', '0007.00000000000000001'])(
    'rejects a distinct decimal %s even when it rounds to the approved score', async points => {
      const { read, records } = fixture();
      records.assignments[0]!.properties.points = points;
      expect(Number(points)).toBe(7);
      await expect(ingestDirectory(approval(), read)).rejects.toThrow();
    },
  );

  it.each([
    [7, '007.000'], [-7.25, '-007.2500'], [0, '-000.000'], [1e-7, '0.0000001000'],
    [1e21, '1000000000000000000000.0'],
  ] as const)('accepts approved %s formatted as %s', async (score, points) => {
    const { read, records } = fixture();
    const approved = approval();
    approved.coverageInventory.assignments[0]!.score = score;
    approved.inventory.agents[0]!.coverage[0]!.score = score;
    records.assignments[0]!.properties.points = points;
    await expect(ingestDirectory(approved, read)).resolves.toHaveProperty('directory.CO.North Hills');
  });

  it('keeps the previous candidate when a Contact is missing or a later page fails', async () => {
    const { read, records } = fixture();
    const previous = await ingestDirectory(approval(), read);
    let published = previous;
    const replace = async (reader: DirectoryReader) => { published = await ingestDirectory(approval(), reader); };
    await expect(replace(async request => {
      if (request.after) throw new Error('Offline failure');
      return read(request);
    })).rejects.toThrow();
    records.contacts.pop();
    await expect(replace(read)).rejects.toThrow();
    expect(published).toBe(previous);
  });

  it.each(['portalId', 'targetVersion', 'environment', 'after'] as const)('rejects mixed page %s', async key => {
    await expect(ingestDirectory(approval(), async request => {
      const page = await fixture().read(request);
      if (request.after) Object.assign(page.source, { [key]: 'other' });
      return page;
    })).rejects.toThrow();
  });

  it.each(['verified', 'current', 'completePage'] as const)('requires %s on every page', async key => {
    const { read } = fixture();
    await expect(ingestDirectory(approval(), async request => {
      const page = await read(request);
      if (request.after) page[key] = false;
      return page;
    })).rejects.toThrow();
  });

  it.each(['staff', 'is_agent', 'live', 'listed', 'key', 'slug', 'photo', 'about'])('rejects changed %s', async key => {
    const { read, records } = fixture();
    Object.assign(records.contacts[0]!.properties, { [key]: key === 'staff' ? 'true' : 'false' });
    await expect(ingestDirectory(approval(), read)).rejects.toThrow();
  });

  it('rejects mismatched geography, score, direction, duplicate records and bad pagination', async () => {
    for (const change of [
      ({ records }: ReturnType<typeof fixture>) => { records.areas[0]!.properties.region = 'WY'; },
      ({ records }: ReturnType<typeof fixture>) => { records.areas[0]!.properties.title = '201'; },
      ({ records }: ReturnType<typeof fixture>) => { records.assignments[1]!.properties.points = '9'; },
      ({ records }: ReturnType<typeof fixture>) => { records.assignments[1]!.id = '301'; },
      ({ edges }: ReturnType<typeof fixture>) => { edges['201:area-to-assignment'] = []; },
      ({ edges }: ReturnType<typeof fixture>) => { edges['302:assignment-to-area'] = [201]; },
    ]) {
      const input = fixture();
      change(input);
      await expect(ingestDirectory(approval(), input.read)).rejects.toThrow();
    }
    for (const mode of ['type', 'cursor', 'truncated']) {
      const { read } = fixture();
      await expect(ingestDirectory(approval(), async request => {
        const page = structuredClone(await read(request));
        if (mode === 'type') for (const row of page.results) {
          if ('associationTypes' in row) row.associationTypes[0]!.typeId = 99;
        }
        if (mode === 'cursor' && request.after) page.paging = { next: { after: 'next' } };
        if (mode === 'truncated') delete page.paging;
        return page;
      })).rejects.toThrow();
    }
  });
});
