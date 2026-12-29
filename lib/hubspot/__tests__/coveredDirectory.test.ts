import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  buildCoveredDirectory, buildDirectoryWithMatching, type CoveredDirectoryInput, type MatchingAreaEvidence,
} from '../coveredDirectory';
import { createSelectionResolver } from '../resolveSelection';
import type { CoverageInventory } from '../coverage';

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
  assignment('three', 'a', 'area-south', 8), assignment('four', 'b', 'area-south', 8),
];

function fixture(rows: CoverageInventory['assignments'] = assignments) {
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
        { state: 'CO', area: 'South', score: 8, previousPosition: null, tieOrder: first ? 3 : 4 },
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
      targetVersion, assignments: rows,
      areas: [
        { id: 'area-north', name: 'North', state: 'CO', kind: 'service' },
        { id: 'area-south', name: 'South', state: 'CO', kind: 'service' },
      ],
    },
    evidence: {
      targetVersion,
      assignments: rows.map(row => ({ ...row, current: true })).reverse(),
      edges: rows.flatMap(({ id, contact, areaId }) => [
        { from: contact, to: id, label: 'agent-to-assignment', current: true },
        { from: id, to: contact, label: 'assignment-to-agent', current: true },
        { from: areaId, to: id, label: 'area-to-assignment', current: true },
        { from: id, to: areaId, label: 'assignment-to-area', current: true },
      ] as const),
    },
  } satisfies CoveredDirectoryInput;
}

describe('buildCoveredDirectory', () => {
  it('binds by contact and emits only public fields in score and approved tie order', async () => {
    const aspen = { alias: 'aspen', displayName: 'Sample Aspen', imageUrl: '/images/agents/aspen.png' };
    const birch = { alias: 'birch', displayName: 'Sample Birch', imageUrl: '/images/agents/birch.webp' };
    expect(await buildCoveredDirectory(fixture())).toEqual({
      CO: { North: [birch, aspen], South: [aspen, birch] },
    });
  });

  it.each(['area-south', 'four'])('rejects a service label exposing another inventory key %s', async name => {
    const input = fixture();
    for (const area of input.coverageInventory.areas) if (area.name === 'North') area.name = name;
    for (const agent of input.inventory.agents) {
      for (const row of agent.coverage) if (row.area === 'North') row.area = name;
    }
    await expect(buildCoveredDirectory(input)).rejects.toThrow(/private/);
  });

  it.each(['displayName', 'alias', 'portrait'])('checks %s against coverage keys from other rows', async field => {
    const input = fixture();
    for (const agent of [...input.roster.agents, ...input.inventory.agents]) {
      if (agent.contact !== 'a') continue;
      if (field === 'displayName') agent.displayName = 'four';
      if (field === 'alias') agent.alias = 'aspen-area-south';
      if (field === 'portrait') agent.portrait.url = '/images/agents/aspen_FOUR.png';
    }
    await expect(buildCoveredDirectory(input)).rejects.toThrow(/private/);
  });

  it('rejects internally consistent swaps, missing service and extra contacts', async () => {
    const swapped = assignments.map(row => ({ ...row, contact: row.contact === 'a' ? 'b' : 'a' }));
    for (const rows of [swapped, assignments.slice(1), [...assignments, assignment('five', 'c', 'area-north', 5)]]) {
      await expect(buildCoveredDirectory(fixture(rows))).rejects.toThrow();
    }
  });

  it('rejects extra service for an approved contact despite reciprocal evidence', async () => {
    const input = fixture([...assignments, assignment('five', 'a', 'area-west', 7)]);
    input.coverageInventory.areas.push({ id: 'area-west', name: 'West', state: 'CO', kind: 'service' });
    await expect(buildCoveredDirectory(input)).rejects.toThrow(/service assignment/);
  });

  it('rejects caller-supplied coverage even when it belongs to a valid agent', async () => {
    const input = fixture();
    for (const agent of input.roster.agents) {
      if (agent.contact === 'b') Object.assign(agent, {
        coverage: [
          { kind: 'service', state: 'CO', area: 'North', score: 7 },
          { kind: 'service', state: 'CO', area: 'South', score: 8 },
        ],
      });
    }
    await expect(buildCoveredDirectory(input)).rejects.toThrow(/caller-supplied/);
  });

  it('rejects stale, one-sided and mismatched evidence before projection', async () => {
    const stale = fixture();
    stale.coverageInventory.targetVersion = stale.evidence.targetVersion = 'previous';
    await expect(buildCoveredDirectory(stale)).rejects.toThrow(/target/);
    const unverified = fixture();
    const observations = unverified.evidence.assignments.map(row => ({ ...row, current: row.id !== 'two' }));
    await expect(buildCoveredDirectory({
      ...unverified, evidence: { ...unverified.evidence, assignments: observations },
    })).rejects.toThrow(/stale/);
    const partial = fixture();
    partial.evidence.edges.pop();
    await expect(buildCoveredDirectory(partial)).rejects.toThrow(/association/);
    const changed = fixture();
    for (const row of changed.evidence.assignments) row.score++;
    await expect(buildCoveredDirectory(changed)).rejects.toThrow(/assignment/);
  });

  it('rejects an ineligible agent or substituted portrait bytes', async () => {
    const input = fixture();
    const agents = input.roster.agents.map(agent => ({ ...agent, eligible: agent.contact !== 'a' }));
    await expect(buildCoveredDirectory({ ...input, roster: { targetVersion, agents } })).rejects.toThrow(/eligibility/);
    input.portraits.set('photo-b', png);
    await expect(buildCoveredDirectory(input)).rejects.toThrow(/digest/);
  });
});

function matchingFixture() {
  const input: CoveredDirectoryInput = fixture();
  input.coverageInventory.areas = [
    ...input.coverageInventory.areas,
    { id: 'east-co', state: 'CO', name: 'East', kind: 'administrative' },
    { id: 'east-wy', state: 'WY', name: 'East', kind: 'administrative' },
    { id: 'internal', state: 'CO', name: 'Routing', kind: 'administrative' },
  ];
  const decision: MatchingAreaEvidence['areas'][number] = {
    id: 'east-co', state: 'CO', name: 'East', kind: 'administrative',
    purpose: 'human-matching', published: true, current: true, verified: true,
  };
  const publication: MatchingAreaEvidence = {
    targetVersion,
    areas: [
      { ...decision, id: 'east-wy', state: 'WY' },
      { ...decision, id: 'internal', name: 'Routing', purpose: 'internal', published: false },
      decision,
    ],
  };
  return { input, decision, publication };
}

describe('buildDirectoryWithMatching', () => {
  it.each(['internal', 'four', 'East (AREA-NORTH)', 'photo-b', 'key-a', 'b'])(
    'rejects a matching-only label disclosing %s', async name => {
      const { input, decision, publication } = matchingFixture();
      decision.name = name;
      for (const area of input.coverageInventory.areas) if (area.id === decision.id) area.name = name;
      await expect(buildDirectoryWithMatching(input, publication)).rejects.toThrow(/private/);
    },
  );

  it('keeps public human matching separate from service, ranking and personal selection', async () => {
    const { input, publication } = matchingFixture();
    const { directory, matchingAreas } = await buildDirectoryWithMatching(input, publication);
    expect(directory).toEqual(await buildCoveredDirectory(fixture()));
    expect(matchingAreas).toStrictEqual([
      { state: 'CO', area: 'East', action: 'request-human-match' },
      { state: 'WY', area: 'East', action: 'request-human-match' },
    ]);
    const resolve = await createSelectionResolver(input);
    for (const { state, area } of matchingAreas) {
      expect(() => resolve({ state, area, alias: 'aspen' }, targetVersion)).toThrow(/Unavailable/);
    }
    expect(resolve({ state: 'CO', area: 'North', alias: 'aspen' }, targetVersion))
      .toEqual({ contact: 'a', areaId: 'area-north' });
  });

  const alongside = {
    id: 'area-north', state: 'CO', name: 'North', kind: 'service', purpose: 'human-matching',
    published: true, current: true, verified: true,
  } as const;

  it('adds only a matching choice to proven service without changing selection or ranking', async () => {
    const { input, publication } = matchingFixture();
    const selection = { state: 'CO', area: 'North', alias: 'aspen' };
    const before = await buildDirectoryWithMatching(input, publication);
    const original = (await createSelectionResolver(input))(selection, targetVersion);
    expect(original).toEqual({ contact: 'a', areaId: 'area-north' });
    expect(before.matchingAreas.some(row => row.area === 'North')).toBe(false);

    const after = await buildDirectoryWithMatching(input, {
      targetVersion, areas: [...publication.areas, alongside],
    });
    expect(after.directory).toStrictEqual(before.directory);
    expect(after.matchingAreas).toStrictEqual([
      { state: 'CO', area: 'East', action: 'request-human-match' },
      { state: 'CO', area: 'North', action: 'request-human-match' },
      { state: 'WY', area: 'East', action: 'request-human-match' },
    ]);
    const resolve = await createSelectionResolver(input);
    expect(resolve(selection, targetVersion)).toStrictEqual(original);
  });

  it('keeps a separately approved alias with the same spelling selectable', async () => {
    const input = fixture();
    const alias = 'request-human-match';
    for (const agent of [...input.inventory.agents, ...input.roster.agents]) {
      if (agent.contact === 'a') agent.alias = alias;
    }
    const { directory, matchingAreas } = await buildDirectoryWithMatching(input, { targetVersion, areas: [alongside] });
    expect(directory.CO?.North?.map(agent => agent.alias)).toEqual(['birch', alias]);
    const resolve = await createSelectionResolver(input);
    expect(matchingAreas).toStrictEqual([{ state: 'CO', area: 'North', action: 'request-human-match' }]);
    for (const match of matchingAreas) {
      // @ts-expect-error A matching action is deliberately invalid as an Agent selection.
      expect(() => resolve(match, targetVersion)).toThrow(/Invalid agent selection/);
    }
    expect(resolve({ state: 'CO', area: 'North', alias }, targetVersion)).toEqual({ contact: 'a', areaId: 'area-north' });
  });

  it('rejects a changing internal publication flag without invoking it', async () => {
    const { input, publication } = matchingFixture();
    let reads = 0;
    Object.defineProperty(publication.areas[1], 'published', { get: () => ++reads >= 3 });
    await expect(buildDirectoryWithMatching(input, publication)).rejects.toThrow(/matching area/);
    expect(reads).toBe(0);
  });

  it('rejects publication container and array accessors before reading them', async () => {
    const { input, publication } = matchingFixture();
    let reads = 0;
    const areas = publication.areas;
    for (const [object, key] of [[areas, '0'], [publication, 'areas']] as const) {
      Object.defineProperty(object, key, { get: () => ++reads });
      await expect(buildDirectoryWithMatching(input, publication)).rejects.toThrow(/matching area/);
      expect(reads).toBe(0);
    }
  });

  it.each([
    { kind: 'administrative' }, { state: 'WY' }, { id: 'area-south' }, { name: 'South' },
    { verified: false }, { current: false }, { published: false }, { purpose: 'internal' },
  ])('rejects invalid service opt-in %j', async change => {
    const { input, publication } = matchingFixture();
    const decision = Object.assign({ ...alongside }, change);
    await expect(buildDirectoryWithMatching(input, {
      targetVersion, areas: [...publication.areas, decision],
    })).rejects.toThrow(/matching area/);
  });

  it('requires one decision per opted-in service Area and an actual verified listing', async () => {
    const input: CoveredDirectoryInput = fixture();
    await expect(buildDirectoryWithMatching(input, { targetVersion, areas: [alongside, alongside] }))
      .rejects.toThrow(/matching area/);
    input.coverageInventory.areas = [...input.coverageInventory.areas,
      { id: 'area-unused', state: 'CO', name: 'Unused', kind: 'service' }];
    await expect(buildDirectoryWithMatching(input, {
      targetVersion, areas: [{ ...alongside, id: 'area-unused', name: 'Unused' }],
    })).rejects.toThrow(/matching area/);
    input.roster.agents = [];
    await expect(buildDirectoryWithMatching(input, { targetVersion, areas: [alongside] }))
      .rejects.toThrow(/roster/);
  });

  it('never infers matching from an unused service Area or a withdrawn publication', async () => {
    const { input, decision, publication } = matchingFixture();
    input.coverageInventory.areas = [...input.coverageInventory.areas,
      { id: 'area-unused', state: 'CO', name: 'Unused', kind: 'service' }];
    decision.published = false;
    expect((await buildDirectoryWithMatching(input, publication)).matchingAreas)
      .toEqual([{ state: 'WY', area: 'East', action: 'request-human-match' }]);
  });

  it.each([
    { current: false }, { verified: false }, { state: 'WY' }, { name: 'South' },
    { purpose: 'internal' }, { purpose: undefined }, { published: undefined }, { kind: 'service' },
    { id: 'area-north', name: 'North' },
  ])('rejects unproven or conflicting decisions %j', async change => {
    const { input, decision, publication } = matchingFixture();
    Object.assign(decision, change);
    await expect(buildDirectoryWithMatching(input, publication)).rejects.toThrow(/matching area/);
  });

  it('rejects stale, missing and duplicate decisions', async () => {
    const { input, decision, publication } = matchingFixture();
    for (const bad of [
      { ...publication, targetVersion: 'old' },
      { ...publication, areas: publication.areas.slice(1) },
      { ...publication, areas: [...publication.areas, decision] },
    ]) await expect(buildDirectoryWithMatching(input, bad)).rejects.toThrow(/matching area/);
  });

  it('rejects a service and matching identity in the same state', async () => {
    const { input, publication } = matchingFixture();
    input.coverageInventory.areas = [...input.coverageInventory.areas,
      { id: 'conflict', state: 'CO', name: 'EAST', kind: 'service' }];
    await expect(buildDirectoryWithMatching(input, publication)).rejects.toThrow(/ambiguous area/);
  });

  it('cannot substitute matching for missing service evidence or an empty roster', async () => {
    const { input, publication } = matchingFixture();
    const missing = { ...input.evidence, edges: input.evidence.edges.slice(1) };
    await expect(buildDirectoryWithMatching({ ...input, evidence: missing }, publication))
      .rejects.toThrow(/association/);
    input.roster.agents = [];
    await expect(buildDirectoryWithMatching(input, publication)).rejects.toThrow(/roster/);
  });
});
