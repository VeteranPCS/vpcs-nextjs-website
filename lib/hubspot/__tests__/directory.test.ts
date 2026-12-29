import { describe, expect, it } from 'vitest';
import { buildAgentDirectory, type AgentDirectoryInput, type AgentInventory } from '../directory';

const north = { state: 'CO', area: 'North' };
const south = { state: 'CO', area: 'South' };

function fixture(alias: string, digit: string, tieOrder: number, previousPosition: number | null = null) {
  const contact = 'contact-' + alias;
  const portrait = {
    reference: 'portrait-' + alias,
    sha256: digit.repeat(64),
    url: '/images/agents/' + alias + '.webp',
  };
  const identity = { alias, contact, canonicalKey: 'key-' + alias };
  const approved = {
    ...identity,
    displayName: 'Sample ' + alias,
    portrait: { ...portrait },
    coverage: [{ ...north, score: 10, previousPosition, tieOrder }],
  };
  const agent = {
    ...identity,
    displayName: 'Sample ' + alias,
    status: 'active',
    eligible: true,
    allowedRoles: ['author', 'agent'],
    portrait: { ...portrait, owner: contact, role: 'agent', verified: true },
    coverage: [{ ...north, kind: 'service', score: 10 }],
  } satisfies AgentDirectoryInput['agents'][number];
  return { approved, agent };
}

const first = fixture('aspen', 'a', 1);
const second = fixture('birch', 'b', 2);
const third = fixture('cedar', 'c', 3);
const expected: AgentInventory = {
  targetVersion: 'sample-v1',
  agents: [first.approved, second.approved],
};
const input: AgentDirectoryInput = {
  targetVersion: 'sample-v1',
  agents: [second.agent, first.agent],
};

describe('buildAgentDirectory', () => {
  it('ranks descending, preserves inventory ties and projects only public fields', () => {
    const extra = {
      ...third.agent,
      privateNote: 'internal',
      coverage: [
        { ...north, kind: 'service', score: 12 },
        { ...south, kind: 'service', score: 5 },
        { ...north, kind: 'administrative' },
      ],
    } as const;
    const snapshot = { ...input, agents: [...input.agents, extra] };
    const before = structuredClone(snapshot);
    const inventory = {
      ...expected,
      agents: [...expected.agents, { ...third.approved, coverage: [
        { ...north, score: 12, previousPosition: null, tieOrder: 3 }, { ...south, score: 5, previousPosition: null, tieOrder: 4 },
      ] }],
    };
    const publicRow = (alias: string, area = north) => ({
      ...area, alias, displayName: 'Sample ' + alias, imageUrl: '/images/agents/' + alias + '.webp',
    });
    expect(buildAgentDirectory(snapshot, inventory)).toStrictEqual([
      publicRow('cedar'), publicRow('aspen'), publicRow('birch'), publicRow('cedar', south),
    ]);
    expect(snapshot).toEqual(before);
  });

  it('rejects mismatched versions, missing, duplicate, extra and empty rosters', () => {
    expect(() => buildAgentDirectory({ ...input, targetVersion: 'old' }, expected)).toThrow();
    for (const agents of [[first.agent], [first.agent, first.agent], [...input.agents, third.agent]]) {
      expect(() => buildAgentDirectory({ ...input, agents }, expected)).toThrow();
    }
    expect(() => buildAgentDirectory({ ...input, agents: [] }, { ...expected, agents: [] })).toThrow();
  });

  type Agent = AgentDirectoryInput['agents'][number];
  const invalid: [string, Partial<Agent>][] = [
    ['changed public name', { displayName: 'Another name' }],
    ['changed score', { coverage: [{ ...north, kind: 'service', score: 11 }] }],
    ['unknown role', { allowedRoles: ['agent', 'unknown'] as unknown as Agent['allowedRoles'] }],
    ['inactive', { status: 'inactive' }],
    ['ineligible', { eligible: false }],
    ['author only', { allowedRoles: ['author'] }],
    ['canonical mismatch', { canonicalKey: second.agent.canonicalKey }],
    ['alias mismatch', { alias: second.agent.alias }],
    ['missing portrait', { portrait: undefined }],
    ['author media', { portrait: { ...first.agent.portrait, role: 'author' } }],
    ['unverified', { portrait: { ...first.agent.portrait, verified: false } }],
    ['stale owner', { portrait: second.agent.portrait }],
    ['changed reference', { portrait: { ...first.agent.portrait, reference: 'other' } }],
    ['changed digest', { portrait: { ...first.agent.portrait, sha256: 'f'.repeat(64) } }],
    ['missing coverage', { coverage: [] }],
    ['placeholder only', { coverage: [{ ...north, kind: 'administrative' }] }],
    ['wrong state', { coverage: [{ ...north, state: 'WY', kind: 'service', score: 10 }] }],
    ['duplicate coverage', { coverage: [...first.agent.coverage, ...first.agent.coverage] }],
    ['invalid score', { coverage: [{ ...north, kind: 'service', score: NaN }] }],
  ];
  it.each(invalid)('rejects the entire slice for %s', (_, change) => {
    const agents = [second.agent, { ...first.agent, ...change }];
    expect(() => buildAgentDirectory({ ...input, agents }, expected)).toThrow(/Invalid agent directory/);
  });

  it('rejects coordinated ownership swaps even when both portraits claim their new owner', () => {
    const agents = [first, second].map(({ agent }, i) => ({
      ...agent,
      portrait: { ...(i ? first : second).agent.portrait, owner: agent.contact },
    }));
    expect(() => buildAgentDirectory({ ...input, agents }, expected)).toThrow(/portrait/);
  });

  it('publishes an exact 128-character intake alias and rejects a longer one', () => {
    const project = (alias: string) => buildAgentDirectory(
      { ...input, agents: [{ ...first.agent, alias }, second.agent] },
      { ...expected, agents: [{ ...first.approved, alias }, second.approved] },
    );
    const limit = 'a'.repeat(128);
    expect(project(limit).map(row => row.alias)).toEqual([limit, 'birch']);
    expect(() => project(limit + 'b')).toThrow(/public alias/);
  });

  it.each(['contact-birch', 'key-birch', 'portrait-birch', 'contact-aspen'])(
    'rejects an approved alias matching a private key (%s)', alias => {
      const agents = [{ ...first.agent, alias }, second.agent];
      const inventory = [{ ...first.approved, alias }, second.approved];
      expect(() => buildAgentDirectory({ ...input, agents }, { ...expected, agents: inventory }))
        .toThrow(/alias/);
    },
  );

  it.each([
    ['alias', 'sample-private123'],
    ['alias', 'sample-key-aspen-west'],
    ['filename', 'Sample_PRIVATE123'],
    ['filename', 'sample-portrait-aspen-west'],
    ['displayName', 'Sample (Contact-Birch)'],
    ['area', 'North / KEY-BIRCH'],
  ])('rejects a delimited private identifier in %s (%s)', (field, value) => {
    const row = fixture('aspen', 'a', 1);
    const other = fixture('birch', 'b', 2);
    for (const profile of [other.agent, other.approved]) profile.portrait.reference = 'Private123';
    for (const profile of [row.agent, row.approved]) {
      if (field === 'filename') profile.portrait.url = '/images/agents/' + value + '.webp';
      if (field === 'alias') profile.alias = value;
      if (field === 'displayName') profile.displayName = value;
      if (field === 'area') {
        for (const coverage of profile.coverage) coverage.area = value;
      }
    }
    expect(() => buildAgentDirectory(
      { ...input, agents: [row.agent, other.agent] },
      { ...expected, agents: [row.approved, other.approved] },
    )).toThrow(/Invalid agent directory/);
  });

  it('preserves public words containing short keys and approved tie order', () => {
    const row = fixture('aspen', 'a', 1);
    for (const profile of [row.agent, row.approved]) {
      profile.canonicalKey = 'pen';
      profile.portrait.reference = 'ort';
      profile.portrait.url = '/images/agents/Aspen_North.webp';
    }
    expect(buildAgentDirectory(
      { ...input, agents: [second.agent, row.agent] },
      { ...expected, agents: [row.approved, second.approved] },
    )).toStrictEqual([
      { ...north, alias: 'aspen', displayName: 'Sample aspen', imageUrl: '/images/agents/Aspen_North.webp' },
      { ...north, alias: 'birch', displayName: 'Sample birch', imageUrl: second.agent.portrait.url },
    ]);
  });

  it('rejects case-only portrait collisions and preserves distinct approved path spelling', () => {
    const other = fixture('birch', 'b', 2);
    const project = (url: string) => {
      other.agent.portrait.url = url;
      other.approved.portrait.url = url;
      return buildAgentDirectory(
        { ...input, agents: [first.agent, other.agent] },
        { ...expected, agents: [first.approved, other.approved] },
      );
    };
    expect(() => project('/images/agents/AsPeN.webp')).toThrow(/portrait/);
    expect(project('/images/agents/Birch.webp').map(row => row.imageUrl))
      .toEqual(['/images/agents/aspen.webp', '/images/agents/Birch.webp']);
  });

  it('requires explicit sharing approval from every owner of a repeated digest', () => {
    const sha256 = first.agent.portrait.sha256;
    const other = { ...second.agent, portrait: { ...second.agent.portrait, sha256 } };
    const snapshot = { ...input, agents: [first.agent, other] };
    const approved = { ...second.approved, portrait: { ...second.approved.portrait, sha256 } };
    const shared = { ...first.approved, allowSharedPortrait: true };
    for (const agent of [first.approved, shared]) {
      expect(() => buildAgentDirectory(snapshot, { ...expected, agents: [agent, approved] }))
        .toThrow(/digest/);
    }
    expect(buildAgentDirectory(snapshot, {
      ...expected, agents: [shared, { ...approved, allowSharedPortrait: true }],
    })).toHaveLength(2);
  });

  it('keeps retained ties ahead of new equals while higher scores still lead', () => {
    const retained = fixture('aspen', 'a', 4, 0);
    const next = fixture('birch', 'b', 3, 1);
    const newcomer = fixture('cedar', 'c', 0, null);
    const later = fixture('elm', 'd', 2, null);
    const rows = [later, next, newcomer, retained];
    const project = () => buildAgentDirectory(
      { ...input, agents: rows.map(row => row.agent) },
      { ...expected, agents: rows.map(row => row.approved).reverse() },
    ).map(row => row.alias);
    expect(project()).toEqual(['aspen', 'birch', 'cedar', 'elm']);
    rows.reverse();
    expect(project()).toEqual(['aspen', 'birch', 'cedar', 'elm']);
    for (const row of [...newcomer.agent.coverage, ...newcomer.approved.coverage]) row.score = 11;
    expect(project()).toEqual(['cedar', 'aspen', 'birch', 'elm']);
  });

  it('scopes earlier positions to the exact state and Area', () => {
    const rows = [fixture('aspen', 'a', 1, 1), fixture('birch', 'b', 2, 0)];
    rows.forEach(({ agent, approved }, index) => {
      for (const [offset, area] of [south, { ...north, state: 'WY' }].entries()) {
        agent.coverage.push({ ...area, kind: 'service', score: 10 });
        approved.coverage.push({ ...area, score: 10, tieOrder: 3 + 2 * offset + index, previousPosition: index });
      }
    });
    const result = buildAgentDirectory(
      { ...input, agents: rows.map(row => row.agent) },
      { ...expected, agents: rows.map(row => row.approved) },
    );
    const aliases = (state: string, area: string) => result
      .filter(row => row.state === state && row.area === area).map(row => row.alias);
    expect(aliases('CO', 'North')).toEqual(['birch', 'aspen']);
    expect(aliases('CO', 'South')).toEqual(['aspen', 'birch']);
    expect(aliases('WY', 'North')).toEqual(['aspen', 'birch']);
  });

  it.each([undefined, -1, 0.5, Number.MAX_SAFE_INTEGER + 1, 0])(
    'rejects missing, invalid or duplicate previous position %s', position => {
      const left = fixture('aspen', 'a', 1, 0);
      const right = fixture('birch', 'b', 2, 1);
      for (const row of right.approved.coverage) {
        if (position === undefined) Reflect.deleteProperty(row, 'previousPosition');
        else row.previousPosition = position;
      }
      expect(() => buildAgentDirectory(input, { ...expected, agents: [left.approved, right.approved] }))
        .toThrow(/position/);
    },
  );

  it('uses approved agent-area order across shuffled lists and rejects ambiguous ties', () => {
    const coverage = [
      { ...south, kind: 'service', score: 10 },
      ...first.agent.coverage,
    ] as const;
    const snapshot = { ...input, agents: [second.agent, { ...first.agent, coverage }] };
    const inventory = (tieOrder: number) => ({
      ...expected,
      agents: [second.approved, {
        ...first.approved,
        coverage: [{ ...south, score: 10, previousPosition: null, tieOrder }, ...first.approved.coverage],
      }],
    });
    const rows = buildAgentDirectory(snapshot, inventory(3));
    expect(rows.map(row => [row.alias, row.area])).toEqual([
      ['aspen', 'North'], ['birch', 'North'], ['aspen', 'South'],
    ]);
    expect(() => buildAgentDirectory(snapshot, inventory(2))).toThrow(/order/);
  });

  it.each(['https://example.invalid/photo.jpg', '/images/agents/../other.jpg',
    '/images/agents/%2e%2e%2fother.png', '/images/agents/file.png?x=1', '/images/lenders/file.jpg',
  ])('rejects an uncontained URL even when listed in the inventory (%s)', url => {
    const agent = { ...first.agent, portrait: { ...first.agent.portrait, url } };
    const approved = { ...first.approved, portrait: { ...first.approved.portrait, url } };
    expect(() => buildAgentDirectory(
      { ...input, agents: [agent] }, { ...expected, agents: [approved] },
    )).toThrow(/portrait/);
  });
});
