import { describe, expect, it } from 'vitest';
import { normalizeAgentCoverage, type CoverageEvidence, type CoverageInventory } from '../coverage';
import { buildAgentDirectory } from '../directory';

const targetVersion = 'sample-v1';
const north = { id: 'north', state: 'CO', name: 'North', kind: 'service' } as const;
const first = {
  status: 'active', eligible: true,
  id: 'one', contact: 'contact-a', areaId: 'north', role: 'agent', state: 'CO', score: 8,
} as const;
const inventory: CoverageInventory = { targetVersion, areas: [north], assignments: [first] };

function links(id: string, contact: string, area: string): CoverageEvidence['edges'] {
  return [
    { label: 'agent-to-assignment', from: contact, to: id, current: true },
    { label: 'assignment-to-agent', from: id, to: contact, current: true },
    { label: 'assignment-to-area', from: id, to: area, current: true },
    { label: 'area-to-assignment', from: area, to: id, current: true },
  ];
}

const edges = links('one', 'contact-a', 'north');
const observed = {
  id: 'one', contact: 'contact-a', areaId: 'north', state: 'CO', score: 8,
  status: 'active', eligible: true, current: true, role: 'agent',
} as const;
const evidence = { targetVersion, edges, assignments: [observed] };

describe('normalizeAgentCoverage', () => {
  it('allows many assignments per endpoint and distinguishes same-name areas by state', () => {
    const result = normalizeAgentCoverage({
      targetVersion,
      assignments: [
        { ...observed, id: 'three', contact: 'contact-b', score: 7 },
        observed, { ...observed, id: 'two', areaId: 'west', state: 'WY' },
      ],
      edges: [...links('two', 'contact-a', 'west'), ...links('three', 'contact-b', 'north'), ...edges],
    }, {
      targetVersion,
      areas: [north, { ...north, id: 'west', state: 'WY' }],
      assignments: [
        first, { ...first, id: 'two', areaId: 'west', state: 'WY' },
        { ...first, id: 'three', contact: 'contact-b', score: 7 },
      ],
    });
    const service = { kind: 'service', state: 'CO', area: 'North', score: 8 };
    expect(result.get('contact-a')).toEqual([service, { ...service, state: 'WY' }]);
    expect(result.get('contact-b')).toEqual([{ ...service, score: 7 }]);
  });

  it('requires every current direction with the intended endpoints and labels', () => {
    for (const edge of edges) {
      const rest = edges.filter(other => other !== edge);
      for (const invalid of [
        rest, [...edges, edge], [...rest, { ...edge, current: false }],
        [...rest, { ...edge, to: 'other' }], [...edges, { ...edge, from: 'other' }],
        [...rest, { ...edge, from: edge.to, to: edge.from }],
      ]) {
        expect(() => normalizeAgentCoverage({ ...evidence, edges: invalid }, inventory)).toThrow();
      }
    }
    const mislabeled = edges.map(edge => ({ ...edge, label: 'assignment-to-area' as const }));
    expect(() => normalizeAgentCoverage({ ...evidence, edges: mislabeled }, inventory)).toThrow();
    expect(() => normalizeAgentCoverage({ ...evidence, targetVersion: 'old' }, inventory)).toThrow();
  });

  it('rejects coordinated reassignment, even with matching reverse links', () => {
    for (const changed of [links('one', 'contact-b', 'north'), links('one', 'contact-a', 'south')]) {
      expect(() => normalizeAgentCoverage({ ...evidence, edges: changed }, inventory)).toThrow();
    }
  });

  it('never turns administrative, lender or ambiguous evidence into agent service', () => {
    const invalid: CoverageInventory[] = [
      { ...inventory, areas: [{ ...north, kind: 'administrative' }] },
      { ...inventory, areas: [north, { ...north, id: 'other', name: 'NORTH' }] },
      { ...inventory, areas: [] },
      { ...inventory, assignments: [{ ...first, role: 'lender' }] },
      { ...inventory, assignments: [{ ...first, state: 'WY' }] },
      { ...inventory, assignments: [{ ...first, score: NaN }] },
      { ...inventory, assignments: [first, first] },
    ];
    for (const candidate of invalid) {
      expect(() => normalizeAgentCoverage(evidence, candidate)).toThrow(/Invalid agent coverage/);
    }
    expect(() => normalizeAgentCoverage({ ...evidence, edges: [] },
      { ...inventory, assignments: [] })).toThrow();
  });

  it('collapses equal repeats only after checking every relation and rejects score conflicts', () => {
    const repeat = { ...first, id: 'repeat' };
    const second = { ...observed, id: 'repeat' };
    const both = {
      targetVersion, edges: [...edges, ...links('repeat', 'contact-a', 'north')],
      assignments: [observed, second],
    };
    const expected = { ...inventory, assignments: [first, repeat] };
    expect(normalizeAgentCoverage(both, expected).get('contact-a')).toHaveLength(1);
    expect(() => normalizeAgentCoverage(evidence, expected)).toThrow();
    expect(() => normalizeAgentCoverage({ ...both, assignments: [observed] }, expected)).toThrow();
    expect(() => normalizeAgentCoverage({
      ...both, assignments: [observed, { ...second, eligible: false }],
    }, expected)).toThrow();
    expect(() => normalizeAgentCoverage({ ...both, assignments: [observed, { ...second, score: 9 }] }, {
      ...inventory, assignments: [first, { ...repeat, score: 9 }],
    })).toThrow(/conflicting scores/);
  });

  it('requires exactly one current observation per approved assignment despite complete edges', () => {
    const extra = { ...observed, id: 'extra' };
    for (const assignments of [[], [observed, observed], [observed, extra], [extra],
      [observed, { ...observed, score: 99 }]]) {
      expect(() => normalizeAgentCoverage({ ...evidence, assignments }, inventory)).toThrow();
    }
  });

  it.each([
    { current: false }, { status: 'inactive' }, { eligible: false }, { role: 'lender' },
    { contact: 'contact-b' }, { areaId: 'west' }, { state: 'WY' }, { score: 7 },
    { score: undefined }, { score: '8' }, { active: false }, { rank: 99 },
  ])('rejects drift or conflicting runtime attributes %j', change => {
    const candidate = { ...evidence, assignments: [{ ...observed, ...change }] };
    expect(() => normalizeAgentCoverage(candidate as CoverageEvidence, inventory)).toThrow();
  });

  it('rejects matching inactive evidence and unexpected conflicting association fields', () => {
    const inactive = { ...observed, status: 'inactive' as const };
    expect(() => normalizeAgentCoverage({ ...evidence, assignments: [inactive] }, {
      ...inventory, assignments: [{ ...first, status: 'inactive' }],
    })).toThrow();
    const conflicting = edges.map(edge => ({ ...edge, current: true, active: false }));
    expect(() => normalizeAgentCoverage({ ...evidence, edges: conflicting }, inventory)).toThrow();
  });

  it('feeds the projection without exposing keys or scores', () => {
    const coverage = normalizeAgentCoverage(evidence, inventory).get('contact-a');
    if (!coverage) throw new Error('Missing fixture coverage');
    const portrait = { reference: 'photo', sha256: 'a'.repeat(64), url: '/images/agents/sample.png' };
    const identity = {
      contact: 'contact-a', canonicalKey: 'private-key', alias: 'sample', displayName: 'Sample Agent',
    };
    const entries = buildAgentDirectory({
      targetVersion,
      agents: [{
        ...identity, status: 'active', eligible: true, allowedRoles: ['agent'], coverage,
        portrait: { ...portrait, owner: 'contact-a', verified: true, role: 'agent' },
      }],
    }, {
      targetVersion,
      agents: [{
        ...identity, portrait, coverage: [{ state: 'CO', area: 'North', score: 8, previousPosition: null, tieOrder: 0 }],
      }],
    });
    expect(entries).toStrictEqual([{
      state: 'CO', area: 'North', alias: 'sample', displayName: 'Sample Agent', imageUrl: portrait.url,
    }]);
  });
});
