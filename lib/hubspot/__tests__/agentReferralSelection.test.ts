import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { CoveredDirectoryInput } from '../coveredDirectory';
import { createSelectionResolver } from '../resolveSelection';

const targetVersion = 'sample-v1';
const selection = { alias: 'aspen', state: 'CO', area: 'Front Range' };

function referralFixture(): CoveredDirectoryInput {
  const bytes = Buffer.from('UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==', 'base64');
  return {
    targetVersion,
    // Approved values are independent of the observed rows and actual byte digest.
    inventory: {
      targetVersion,
      agents: [{
        contact: 'contact-a', canonicalKey: 'key-a', alias: 'aspen', displayName: 'Sample Aspen',
        coverage: [{ state: 'CO', area: 'Front Range', score: 8, previousPosition: null, tieOrder: 1 }],
        portrait: {
          reference: 'photo-a', url: '/images/agents/aspen.webp',
          sha256: '86be52bdb7547413cafb3ed175a806a798c65de98b40849e0b974c47d187de65',
        },
      }],
    },
    coverageInventory: {
      targetVersion,
      areas: [{ id: 'area-a', name: 'Front Range', state: 'CO', kind: 'service' }],
      assignments: [{
        id: 'link-a', contact: 'contact-a', areaId: 'area-a', state: 'CO',
        role: 'agent', status: 'active', eligible: true, score: 8,
      }],
    },
    portraits: new Map([['photo-a', bytes]]),
    roster: {
      targetVersion,
      agents: [{
        alias: 'aspen', displayName: 'Sample Aspen', canonicalKey: 'key-a', contact: 'contact-a',
        status: 'active', eligible: true, allowedRoles: ['agent'],
        portrait: {
          owner: 'contact-a', role: 'agent', verified: true, reference: 'photo-a',
          url: '/images/agents/aspen.webp', sha256: createHash('sha256').update(bytes).digest('hex'),
        },
      }],
    },
    evidence: {
      targetVersion,
      assignments: [{
        id: 'link-a', current: true, status: 'active', eligible: true, role: 'agent',
        contact: 'contact-a', state: 'CO', areaId: 'area-a', score: 8,
      }],
      edges: [
        { label: 'area-to-assignment', from: 'area-a', to: 'link-a', current: true },
        { label: 'agent-to-assignment', from: 'contact-a', to: 'link-a', current: true },
        { label: 'assignment-to-area', from: 'link-a', to: 'area-a', current: true },
        { label: 'assignment-to-agent', from: 'link-a', to: 'contact-a', current: true },
      ],
    },
  };
}

describe('agent referral selection', () => {
  it('resolves service coverage independently of the transaction city', async () => {
    const transactionCity = 'Denver';
    const resolve = await createSelectionResolver(referralFixture());
    expect(resolve(selection, targetVersion)).toStrictEqual({ contact: 'contact-a', areaId: 'area-a' });
    expect(() => resolve({ ...selection, area: transactionCity }, targetVersion)).toThrow(/Unavailable/);
    expect(() => resolve({ ...selection, alias: 'birch' }, targetVersion)).toThrow(/Unavailable/);
    expect(() => resolve(selection, 'sample-v2')).toThrow(/Stale/);
  });

  it('withholds resolution after contact or assignment eligibility is withdrawn', async () => {
    const hidden = referralFixture();
    for (const agent of hidden.roster.agents) agent.eligible = false;
    await expect(createSelectionResolver(hidden)).rejects.toThrow(/eligibility/);
    const withdrawn = referralFixture();
    for (const row of withdrawn.evidence.assignments) row.eligible = false;
    await expect(createSelectionResolver(withdrawn)).rejects.toThrow(/assignment mismatch/);
  });

  it('requires the approved portrait', async () => {
    const input = referralFixture();
    input.portraits = new Map();
    await expect(createSelectionResolver(input)).rejects.toThrow(/Portrait inventory/);
  });

  it('rejects a missing reverse edge and a reciprocal reassignment to another contact', async () => {
    const partial = referralFixture();
    partial.evidence.edges = partial.evidence.edges.filter(edge => edge.label !== 'assignment-to-agent');
    await expect(createSelectionResolver(partial)).rejects.toThrow(/missing association/);

    const changed = referralFixture();
    for (const edge of changed.evidence.edges) {
      if (edge.label === 'agent-to-assignment') edge.from = 'contact-b';
      if (edge.label === 'assignment-to-agent') edge.to = 'contact-b';
    }
    await expect(createSelectionResolver(changed)).rejects.toThrow(/unexpected association/);
    for (const row of changed.evidence.assignments) row.contact = 'contact-b';
    await expect(createSelectionResolver(changed)).rejects.toThrow(/assignment mismatch/);
  });
});
