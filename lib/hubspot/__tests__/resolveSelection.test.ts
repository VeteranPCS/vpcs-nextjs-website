import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { CoveredDirectoryInput } from '../coveredDirectory';
import { createSelectionResolver } from '../resolveSelection';

const targetVersion = 'sample-current';
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);
const webp = Buffer.from('UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==', 'base64');

function assignment(id: string, contact: string, areaId: string, score: number) {
  return { id, contact, areaId, score, state: 'CO', role: 'agent', status: 'active', eligible: true } as const;
}
const assignments = [
  assignment('one', 'a', 'area-north', 7), assignment('two', 'b', 'area-north', 9),
  assignment('three', 'a', 'area-south', 8), { ...assignment('four', 'b', 'area-west', 8), state: 'WY' as const },
];

function fixture(): CoveredDirectoryInput {
  const portraits = new Map([['photo-a', png], ['photo-b', webp]]);
  const agents = ['a', 'b'].map(contact => {
    const first = contact === 'a';
    return {
      contact, canonicalKey: 'key-' + contact, alias: first ? 'aspen' : 'birch',
      displayName: first ? 'Sample Aspen' : 'Sample Birch',
      portrait: {
        reference: 'photo-' + contact,
        sha256: createHash('sha256').update(first ? png : webp).digest('hex'),
        url: first ? '/images/agents/aspen.png' : '/images/agents/birch.webp',
      },
      coverage: [
        { state: 'CO', area: 'North', score: first ? 7 : 9, previousPosition: null, tieOrder: first ? 1 : 2 },
        { state: first ? 'CO' : 'WY', area: first ? 'South' : 'North', score: 8, previousPosition: null, tieOrder: first ? 3 : 4 },
      ],
    };
  });
  return {
    targetVersion, portraits,
    inventory: { targetVersion, agents },
    roster: {
      targetVersion,
      agents: agents.map(({ contact, alias, canonicalKey, displayName, portrait }) => ({
        contact, alias, canonicalKey, displayName, eligible: true, allowedRoles: ['agent'] as const,
        status: 'active' as const,
        portrait: { ...portrait, role: 'agent' as const, owner: contact, verified: true },
      })).reverse(),
    },
    coverageInventory: {
      targetVersion, assignments,
      areas: [
        { id: 'area-north', name: 'North', state: 'CO', kind: 'service' },
        { id: 'area-west', name: 'North', state: 'WY', kind: 'service' },
        { id: 'admin', name: 'Routing', state: 'CO', kind: 'administrative' },
        { id: 'area-south', name: 'South', state: 'CO', kind: 'service' },
      ],
    },
    evidence: {
      targetVersion,
      assignments: assignments.map(row => ({ ...row, current: true })).reverse(),
      edges: assignments.flatMap(({ id, contact, areaId }) => [
        { from: contact, to: id, label: 'agent-to-assignment', current: true },
        { from: id, to: contact, label: 'assignment-to-agent', current: true },
        { from: areaId, to: id, label: 'area-to-assignment', current: true },
        { from: id, to: areaId, label: 'assignment-to-area', current: true },
      ] as const),
    },
  };
}

const selection = { alias: 'aspen', state: 'CO', area: 'North' };

describe('createSelectionResolver', () => {
  it('binds the exact selected agent, including lower-ranked and multi-area listings', async () => {
    const resolve = await createSelectionResolver(fixture());
    expect(resolve(selection, targetVersion)).toStrictEqual({ contact: 'a', areaId: 'area-north' });
    expect(resolve({ ...selection, area: 'South' }, targetVersion)).toEqual({ contact: 'a', areaId: 'area-south' });
    expect(resolve({ ...selection, alias: 'birch' }, targetVersion)).toEqual({ contact: 'b', areaId: 'area-north' });
    expect(resolve({ ...selection, alias: 'birch', state: 'WY' }, targetVersion))
      .toEqual({ contact: 'b', areaId: 'area-west' });
  });

  it('rejects stale, hidden, inexact and caller-supplied private selections', async () => {
    const resolve = await createSelectionResolver(fixture());
    expect(() => resolve(selection, 'previous')).toThrow(/Stale/);
    for (const change of [
      { alias: 'unknown' }, { alias: 'key-a' }, { alias: 'Aspen' }, { state: 'co' },
      { area: 'north' }, { area: 'North ' }, { area: 'Routing' }, { state: 'WY' },
      { alias: 'birch', area: 'South' }, { contact: 'b' }, { areaId: 'area-west' },
    ]) {
      expect(() => resolve({ ...selection, ...change }, targetVersion)).toThrow();
    }
  });

  it('requires exactly three own fields and rejects inherited or hidden extras', async () => {
    const resolve = await createSelectionResolver(fixture());
    const inheritedAlias = Object.assign(Object.create({ alias: 'aspen' }), {
      state: 'CO', area: 'North', contact: 'b',
    });
    for (const candidate of [
      inheritedAlias,
      Object.assign(Object.create({ contact: 'b' }), selection),
      Object.defineProperty({ ...selection }, 'contact', { value: 'b' }),
      { ...selection, [Symbol('contact')]: 'b' },
    ]) {
      expect(() => resolve(candidate, targetVersion)).toThrow(/Invalid agent selection/);
    }
    expect(resolve(Object.assign(Object.create(null), selection), targetVersion))
      .toEqual({ contact: 'a', areaId: 'area-north' });
  });

  it('rejects accessors without invoking their getters', async () => {
    const resolve = await createSelectionResolver(fixture());
    let reads = 0;
    for (const key of ['alias', 'state', 'area'] as const) {
      const candidate = Object.defineProperty({ ...selection }, key, {
        get() {
          reads++;
          return selection[key];
        },
      });
      expect(() => resolve(candidate, targetVersion)).toThrow(/Invalid agent selection/);
    }
    expect(reads).toBe(0);
  });

  it('rejects duplicate aliases and ambiguous area identities', async () => {
    const input = fixture();
    input.inventory.agents = input.inventory.agents.map(agent => ({ ...agent, alias: 'aspen' }));
    input.roster.agents = input.roster.agents.map(agent => ({ ...agent, alias: 'aspen' }));
    await expect(createSelectionResolver(input)).rejects.toThrow(/alias/);
    const duplicate = fixture();
    duplicate.coverageInventory.areas = [...duplicate.coverageInventory.areas,
      { id: 'another', state: 'CO', name: 'North', kind: 'service' }];
    await expect(createSelectionResolver(duplicate)).rejects.toThrow(/ambiguous area/);
  });

  it('withholds the resolver when eligibility, current evidence or media fails', async () => {
    const hidden = fixture();
    hidden.roster.agents = hidden.roster.agents.map(agent => ({ ...agent, eligible: false }));
    await expect(createSelectionResolver(hidden)).rejects.toThrow(/eligibility/);
    const stale = fixture();
    stale.evidence.targetVersion = 'old';
    await expect(createSelectionResolver(stale)).rejects.toThrow(/version/);
    const missing = fixture();
    missing.portraits = new Map();
    await expect(createSelectionResolver(missing)).rejects.toThrow(/inventory/);
  });

  it.each(['contact', 'area', 'both'])('rejects changing %s before any getter runs', async mode => {
    const input = fixture();
    const agent = input.inventory.agents.find(row => row.alias === 'aspen');
    const area = input.coverageInventory.areas.find(row => row.id === 'area-north');
    if (!agent || !area) throw new Error('Missing fixture');
    let contacts = 0;
    let areas = 0;
    if (mode !== 'area') Object.defineProperty(agent, 'contact', {
      get: () => ++contacts === 1 ? 'b' : 'a',
    });
    if (mode !== 'contact') Object.defineProperty(area, 'id', {
      get: () => ++areas === 1 ? 'area-west' : 'area-north',
    });
    Object.freeze(agent);
    Object.freeze(area);
    await expect(createSelectionResolver(input).then(resolve => resolve(selection, targetVersion)))
      .rejects.toThrow(/snapshot/);
    expect([contacts, areas]).toEqual([0, 0]);
  });

  it('rejects root accessors and nested proxies without invoking them', async () => {
    let reads = 0;
    const input = fixture();
    const inventory = input.inventory;
    Object.defineProperty(input, 'inventory', { get() { reads++; return inventory; } });
    await expect(createSelectionResolver(input)).rejects.toThrow(/snapshot/);
    const nested = fixture();
    nested.evidence = new Proxy(nested.evidence, {
      get(target, key) { reads++; return Reflect.get(target, key); },
    });
    await expect(createSelectionResolver(nested)).rejects.toThrow(/snapshot/);
    expect(reads).toBe(0);
  });

  it('keeps validated bindings independent of later source and result mutations', async () => {
    const input = fixture();
    const pending = createSelectionResolver(input);
    for (const agent of input.inventory.agents) agent.contact = 'changed';
    for (const area of input.coverageInventory.areas) area.id = 'changed';
    input.roster.agents = [];
    input.evidence.edges = [];
    input.targetVersion = 'changed';
    const resolve = await pending;
    expect(resolve({ ...selection, area: 'South' }, targetVersion)).toEqual({ contact: 'a', areaId: 'area-south' });
    resolve(selection, targetVersion).contact = 'changed';
    expect(resolve(selection, targetVersion)).toEqual({ contact: 'a', areaId: 'area-north' });
  });
});
