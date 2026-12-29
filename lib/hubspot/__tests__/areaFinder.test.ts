import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { findAreaChoices } from '../areaFinder';
import { buildDirectoryWithMatching, type CoveredDirectoryInput } from '../coveredDirectory';
import { createSelectionResolver } from '../resolveSelection';

vi.mock('server-only', () => ({}));

const targetVersion = 'sample-current';
const area = 'Hill & Lake';
const slug = 'hill-and-lake';
const service = { state: 'CO', name: area, id: 'region-1', kind: 'service' } as const;
const remote = { state: 'WY', name: area, id: 'region-2', kind: 'administrative' } as const;
const approval = { purpose: 'human-matching', current: true, verified: true, published: true } as const;

function fixture(): CoveredDirectoryInput {
  const portraits = new Map([
    ['asset-1', Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')],
    ['asset-2', Buffer.from('UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==', 'base64')],
  ]);
  const agents = Array.from(portraits, ([reference, bytes], index) => ({
    contact: 'private-' + index, canonicalKey: 'key-' + index,
    alias: index ? 'birch' : 'aspen', displayName: index ? 'Sample Birch' : 'Sample Aspen',
    portrait: {
      reference, sha256: createHash('sha256').update(bytes).digest('hex'),
      url: index ? '/images/agents/birch.webp' : '/images/agents/aspen.png',
    },
    coverage: [{ state: 'CO', area, score: 8, previousPosition: 1 - index, tieOrder: index }],
  }));
  const assignments = agents.map(({ contact }, index) => ({
    id: 'link-' + index, areaId: service.id, contact, state: 'CO', score: 8,
    role: 'agent', eligible: true, status: 'active',
  } as const));
  return {
    targetVersion, portraits, inventory: { targetVersion, agents },
    roster: { targetVersion, agents: agents.map(({ contact, canonicalKey, displayName, alias, portrait }) => ({
      contact, canonicalKey, displayName, alias, eligible: true, status: 'active', allowedRoles: ['agent'],
      portrait: { ...portrait, owner: contact, role: 'agent', verified: true },
    })) },
    coverageInventory: { targetVersion, areas: [service, remote], assignments },
    evidence: {
      targetVersion, assignments: assignments.map(row => ({ ...row, current: true })),
      edges: assignments.flatMap(({ contact, id, areaId }) => [
        { from: contact, to: id, label: 'agent-to-assignment', current: true },
        { from: id, to: contact, label: 'assignment-to-agent', current: true },
        { from: id, to: areaId, label: 'assignment-to-area', current: true },
        { from: areaId, to: id, label: 'area-to-assignment', current: true },
      ] as const),
    },
  };
}

const publication = { targetVersion, areas: [{ ...remote, ...approval }] };

describe('findAreaChoices', () => {
  it('keeps tied ranks and exact labels, then resolves only the deliberate second choice', async () => {
    const input = fixture();
    const snapshot = await buildDirectoryWithMatching(input, publication);
    const choices = findAreaChoices(snapshot, 'colorado', slug);
    expect(choices).toStrictEqual({
      agents: [
        { state: 'CO', area, alias: 'birch', displayName: 'Sample Birch', imageUrl: '/images/agents/birch.webp' },
        { state: 'CO', area, alias: 'aspen', displayName: 'Sample Aspen', imageUrl: '/images/agents/aspen.png' },
      ],
      matching: null,
    });
    const resolve = await createSelectionResolver(input);
    const second = choices.agents.at(1);
    if (!second) throw new Error('Missing second choice');
    const selection = { state: second.state, area: second.area, alias: second.alias };
    expect(resolve(selection, targetVersion)).toEqual({ contact: 'private-0', areaId: 'region-1' });
    expect(() => resolve(selection, 'old')).toThrow(/Stale/);
    expect(() => resolve({ ...selection, state: 'WY' }, targetVersion)).toThrow(/Unavailable/);
  });

  it('separates matching-only and explicitly shared locations across states', async () => {
    const snapshot = await buildDirectoryWithMatching(fixture(), {
      targetVersion, areas: [...publication.areas, { ...service, ...approval }],
    });
    expect(findAreaChoices(snapshot, 'wyoming', slug)).toStrictEqual({
      agents: [], matching: { state: 'WY', area, action: 'request-human-match' },
    });
    const shared = findAreaChoices(snapshot, 'CO', slug);
    expect(shared.matching).toStrictEqual({ state: 'CO', area, action: 'request-human-match' });
    expect(shared.agents.map(row => row.alias)).toEqual(['birch', 'aspen']);
  });

  it('rejects missing, invalid and withdrawn locations without fallback', async () => {
    const snapshot = await buildDirectoryWithMatching(fixture(), {
      targetVersion, areas: [{ ...remote, ...approval, published: false }],
    });
    for (const state of ['WY', 'UT', 'unknown']) expect(() => findAreaChoices(snapshot, state, slug)).toThrow();
    for (const value of ['', 'hill', area, '../hill']) expect(() => findAreaChoices(snapshot, 'CO', value)).toThrow();
  });

  it('rejects a same-state slug collision across service and matching', async () => {
    const input = fixture();
    const conflict = { ...remote, state: 'CO', name: 'Hill and Lake' };
    input.coverageInventory.areas = [service, conflict];
    const snapshot = await buildDirectoryWithMatching(input, {
      targetVersion, areas: [{ ...conflict, ...approval }],
    });
    expect(() => findAreaChoices(snapshot, 'CO', slug)).toThrow(/Ambiguous/);
  });
});
