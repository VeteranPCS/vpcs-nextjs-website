import { describe, expect, it, vi } from 'vitest';
import { buildContactCtaHref } from '@/lib/contactAgentUrl';
import { buildAgentCardLink, readAgentCardHint, resolveAgentCardLink } from '../agentCardLink';
import { buildDirectoryWithMatching, type CoveredDirectoryInput } from '../coveredDirectory';
import { createSelectionResolver } from '../resolveSelection';

vi.mock('server-only', () => ({}));

const area = 'Hill & Lake';
const aspen = { alias: 'aspen', displayName: 'Sample Aspen', imageUrl: '/images/agents/aspen.webp' };
const birch = { alias: 'birch', displayName: 'Sample Birch', imageUrl: '/images/agents/birch.png' };
const snapshot = {
  directory: { CO: { [area]: [birch, aspen], South: [aspen] }, WY: { [area]: [birch] } },
  matchingAreas: [
    { state: 'CO', area, action: 'request-human-match' as const },
    { state: 'CO', area: 'East', action: 'request-human-match' as const },
  ],
};
const selected = { alias: 'aspen', state: 'CO', area };
const href = '/contact-agent?form=agent&agent=aspen&state=colorado&area=hill-and-lake';

describe('Agent card links', () => {
  it('preserves the explicit second choice and requires confirmation even for another valid hint', () => {
    expect(buildAgentCardLink(snapshot, selected)).toBe(href);
    expect(readAgentCardHint(snapshot, href)).toStrictEqual({
      requiresConfirmation: true, agent: { ...aspen, state: 'CO', area },
    });
    expect(resolveAgentCardLink(snapshot, href, selected)).toStrictEqual(selected);
    const changed = href.replace('aspen', 'birch');
    expect(() => resolveAgentCardLink(snapshot, changed, selected)).toThrow(/confirmation/);
    const fresh = { ...selected, alias: 'birch' };
    expect(resolveAgentCardLink(snapshot, changed, fresh)).toStrictEqual(fresh);
    expect(() => resolveAgentCardLink(snapshot, href, undefined as never)).toThrow(/confirmation/);
  });

  it('distinguishes Areas and same-name locations across states', () => {
    const south = { ...selected, area: 'South' };
    const other = { alias: 'birch', area, state: 'WY' };
    for (const selection of [south, other]) {
      const link = buildAgentCardLink(snapshot, selection);
      expect(resolveAgentCardLink(snapshot, link, selection)).toStrictEqual(selection);
      expect(() => resolveAgentCardLink(snapshot, link, selected)).toThrow();
    }
    expect(() => buildAgentCardLink(snapshot, { ...selected, area: 'Hill and Lake' })).toThrow();
    expect(() => buildAgentCardLink(snapshot, { ...selected, state: 'WY' })).toThrow();
  });

  it('rejects withdrawn, staff-only, duplicate and slug-ambiguous choices', () => {
    for (const rows of [[birch], [aspen, aspen]]) {
      const changed = { ...snapshot, directory: { CO: { [area]: rows } } };
      expect(() => resolveAgentCardLink(changed, href, selected)).toThrow();
      expect(() => buildAgentCardLink(changed, selected)).toThrow();
    }
    const collision = { ...snapshot, directory: { CO: { ...snapshot.directory.CO, 'Hill and Lake': [birch] } } };
    expect(() => readAgentCardHint(collision, href)).toThrow(/Ambiguous/);
    expect(() => buildAgentCardLink(snapshot, { ...selected, area: 'East' })).toThrow();
  });

  it('rejects the old helper output which carries a source ID and loses the Area', () => {
    const legacy = buildContactCtaHref({ firstName: 'Sample', salesforceId: 'private-example', stateSlug: 'colorado' });
    expect(legacy).toContain('id=private-example');
    expect(legacy).not.toContain('area=');
    expect(() => resolveAgentCardLink(snapshot, legacy, selected)).toThrow();
  });

  it.each([
    href.replace('agent=aspen&', ''), href.split('&area')[0]!, href.replace('hill-and-lake', 'east'),
    href.replace('form=agent', 'form=lender'), href.replace('contact-agent', 'contact-lender'),
    href.replace('colorado', 'CO'), href.replace('colorado', 'wyoming'), href + '&id=private',
    href + '&agent=aspen', href + '&area=south', href + '&state=colorado', href + '&form=agent',
    href + '&%61gent=birch', href + '#fragment', 'https://example.invalid' + href, '/' + href,
  ])('rejects noncanonical or unavailable hints %s', link => {
    expect(() => resolveAgentCardLink(snapshot, link, selected)).toThrow();
  });

  it('passes the confirmed public tuple to the current private resolver only', async () => {
    const targetVersion = 'sample';
    const portrait = { reference: 'asset-1', url: aspen.imageUrl,
      sha256: '86be52bdb7547413cafb3ed175a806a798c65de98b40849e0b974c47d187de65' };
    const identity = { contact: 'private-1', canonicalKey: 'key-1', alias: aspen.alias, displayName: aspen.displayName };
    const assignment = { id: 'link-1', contact: identity.contact, areaId: 'region-1', state: 'CO',
      role: 'agent', status: 'active', eligible: true, score: 8 } as const;
    const input: CoveredDirectoryInput = {
      targetVersion,
      portraits: new Map([[portrait.reference, Buffer.from('UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==', 'base64')]]),
      inventory: { targetVersion, agents: [{ ...identity, portrait,
        coverage: [{ state: 'CO', area, score: 8, previousPosition: null, tieOrder: 0 }] }] },
      roster: { targetVersion, agents: [{ ...identity, eligible: true, status: 'active', allowedRoles: ['agent'],
        portrait: { ...portrait, verified: true, role: 'agent', owner: identity.contact } }] },
      coverageInventory: { targetVersion, assignments: [assignment],
        areas: [{ id: 'region-1', name: area, state: 'CO', kind: 'service' }] },
      evidence: { targetVersion, assignments: [{ ...assignment, current: true }], edges: [
        { label: 'assignment-to-agent', from: 'link-1', to: 'private-1', current: true },
        { label: 'agent-to-assignment', from: 'private-1', to: 'link-1', current: true },
        { label: 'assignment-to-area', from: 'link-1', to: 'region-1', current: true },
        { label: 'area-to-assignment', from: 'region-1', to: 'link-1', current: true },
      ] },
    };
    const current = await buildDirectoryWithMatching(input, { targetVersion, areas: [] });
    const resolve = await createSelectionResolver(input);
    const confirmed = resolveAgentCardLink(current, buildAgentCardLink(current, selected), selected);
    expect(resolve(confirmed, targetVersion)).toEqual({ contact: 'private-1', areaId: 'region-1' });
    expect(() => resolve(confirmed, 'old')).toThrow(/Stale/);
  });
});
