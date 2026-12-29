import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { buildStaticDirectory } from '../staticDirectory';

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);
const webp = Buffer.from('UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==', 'base64');
const version = 'sample-current';

function fixture(bytes = webp, extension = 'webp') {
  const portraits = new Map([['asset-first', png], ['asset-second', bytes]]);
  const labels = ['first', 'second'];
  const agents = Array.from(portraits, ([asset, buffer], index) => ({
    contact: 'contact-' + labels[index],
    canonicalKey: 'key-' + labels[index],
    alias: 'sample-' + labels[index],
    displayName: 'Sample ' + labels[index],
    portrait: {
      reference: asset,
      sha256: createHash('sha256').update(buffer).digest('hex'),
      url: '/images/agents/sample-' + labels[index] + '.' + (index ? extension : 'png'),
    },
    coverage: [
      { state: 'CO', area: 'North', score: 5, previousPosition: null, tieOrder: 2 - index },
      { state: index ? 'WY' : 'CO', area: index ? 'North' : 'South', score: 1, previousPosition: null, tieOrder: 3 + index },
    ],
  }));
  const inventory = { targetVersion: version, agents };
  const input = {
    targetVersion: version,
    agents: agents.map(agent => ({
      ...agent,
      status: 'active' as const,
      eligible: true,
      allowedRoles: ['agent'] as const,
      portrait: { ...agent.portrait, owner: agent.contact, role: 'agent' as const, verified: true },
      coverage: agent.coverage.map(({ area, state, score }) => ({
        area, state, score, kind: 'service' as const,
      })),
    })),
  };
  return { input, inventory, portraits };
}

describe('buildStaticDirectory', () => {
  it.each(['asset-first', 'ASSET-SECOND', 'contact-first', 'Contact-Second', 'key-first', 'KEY-SECOND'])(
    'rejects a portrait filename exposing an inventory key (%s)', async stem => {
      const { input, inventory, portraits } = fixture();
      for (const agent of [...input.agents, ...inventory.agents]) {
        if (agent.alias === 'sample-first') agent.portrait.url = '/images/agents/' + stem + '.png';
      }
      await expect(buildStaticDirectory(version, input, inventory, portraits)).rejects.toThrow(/portrait/);
    },
  );

  it('groups only public fields and preserves approved ties through shuffled input', async () => {
    const { input, inventory, portraits } = fixture();
    const first = { alias: 'sample-first', displayName: 'Sample first', imageUrl: '/images/agents/sample-first.png' };
    const second = { alias: 'sample-second', displayName: 'Sample second', imageUrl: '/images/agents/sample-second.webp' };
    const snapshot = await buildStaticDirectory(version, input, inventory, portraits);
    expect(snapshot).toEqual({
      CO: { North: [second, first], South: [first] },
      WY: { North: [second] },
    });
    input.agents.reverse();
    inventory.agents.reverse();
    for (const agent of input.agents) agent.coverage.reverse();
    const reordered = await buildStaticDirectory(version, input, inventory, portraits);
    expect(JSON.stringify(reordered)).toBe(JSON.stringify(snapshot));
  });

  it('rejects stale matching sources, mixed versions and coverage drift', async () => {
    const { input, inventory, portraits } = fixture();
    await expect(buildStaticDirectory('newer', input, inventory, portraits)).rejects.toThrow(/target/);
    await expect(buildStaticDirectory(version, { ...input, targetVersion: 'old' }, inventory, portraits))
      .rejects.toThrow(/version/);
    input.agents.at(-1)?.coverage.pop();
    await expect(buildStaticDirectory(version, input, inventory, portraits)).rejects.toThrow(/coverage/);
  });

  it('rejects missing, substituted and unexpected media without returning a partial directory', async () => {
    const { input, inventory, portraits } = fixture();
    portraits.delete('asset-second');
    await expect(buildStaticDirectory(version, input, inventory, portraits)).rejects.toThrow(/inventory/);
    portraits.set('unexpected', webp);
    await expect(buildStaticDirectory(version, input, inventory, portraits)).rejects.toThrow(/Missing/);
    portraits.set('asset-second', png);
    await expect(buildStaticDirectory(version, input, inventory, portraits)).rejects.toThrow(/inventory/);
    portraits.delete('unexpected');
    await expect(buildStaticDirectory(version, input, inventory, portraits)).rejects.toThrow(/digest/);
  });

  it('rejects unknown bytes and mislabeled URLs even when digests match', async () => {
    for (const { input, inventory, portraits } of [fixture(Buffer.from('unknown')), fixture(webp, 'jpg')]) {
      await expect(buildStaticDirectory(version, input, inventory, portraits))
        .rejects.toThrow(/Unsupported|extension requires review/);
    }
  });
});
