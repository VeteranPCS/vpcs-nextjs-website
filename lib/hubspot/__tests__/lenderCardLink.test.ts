import { describe, expect, it, vi } from 'vitest';
import { buildContactCtaHref } from '@/lib/contactAgentUrl';
import { buildAgentCardLink, readAgentCardHint } from '../agentCardLink';
import { buildLenderCardLink, readLenderCardHint, resolveLenderCardLink } from '../lenderCardLink';
import { buildLenderDirectory, type LenderDirectory } from '../lenderDirectory';
import { createLenderSelectionResolver } from '../lenderSelection';

vi.mock('server-only', () => ({}));

const profile = {
  alias: 'aspen', displayName: 'Sample Lender', firstName: 'Sample', brokerage: 'Sample Brokerage',
  bio: '', militaryService: '', militaryStatus: '', individualNmls: '0007', companyNmls: null,
};
const aspen = { ...profile, imageUrl: '/images/lenders/aspen.webp' };
const birch = { ...aspen, alias: 'birch', imageUrl: '/images/lenders/birch.webp' };
const directory: LenderDirectory = { byState: { CO: [birch, aspen], DC: [aspen] }, staffFlags: [] };
const choice = { alias: 'aspen', state: 'CO' };
const href = '/contact-lender?form=lender&lender=aspen&state=colorado';

describe('Lender card links', () => {
  it('preserves an explicit second choice and requires fresh confirmation for another valid lender or state', () => {
    expect(buildLenderCardLink(directory, choice)).toBe(href);
    expect(readLenderCardHint(directory, href)).toStrictEqual({
      requiresConfirmation: true, lender: { ...choice, displayName: 'Sample Lender' },
    });
    expect(resolveLenderCardLink(directory, href, choice)).toStrictEqual(choice);
    for (const other of [{ ...choice, alias: 'birch' }, { ...choice, state: 'DC' }]) {
      const changed = buildLenderCardLink(directory, other);
      expect(() => resolveLenderCardLink(directory, changed, choice)).toThrow(/confirmation/);
      expect(resolveLenderCardLink(directory, changed, other)).toStrictEqual(other);
    }
  });

  it('keeps Agent and Lender links distinct even when both use the same public alias', () => {
    const agents = { directory: { CO: { North: [
      { alias: 'aspen', displayName: 'Sample Agent', imageUrl: '/images/agents/aspen.webp' },
    ] } }, matchingAreas: [] };
    const agentLink = buildAgentCardLink(agents, { ...choice, area: 'North' });
    expect(() => readLenderCardHint(directory, agentLink)).toThrow();
    expect(() => readAgentCardHint(agents, href)).toThrow();
    expect(readAgentCardHint(agents, agentLink).agent.displayName).toBe('Sample Agent');
  });

  it('rejects the existing ID-based helper output', () => {
    const old = buildContactCtaHref({ form: 'lender', salesforceId: 'private-example',
      firstName: 'Sample', stateSlug: 'colorado' });
    expect(old).toBe('/contact-lender?form=lender&fn=Sample&id=private-example&state=colorado');
    expect(() => resolveLenderCardLink(directory, old, choice)).toThrow();
  });

  it('rejects withdrawal, duplicate listings and a lender absent from the selected state', () => {
    const cases: LenderDirectory['byState'][] = [{ DC: [aspen] }, { CO: [birch] }, { CO: [aspen, aspen] }];
    for (const byState of cases) {
      const current = { ...directory, byState };
      expect(() => buildLenderCardLink(current, choice)).toThrow();
      expect(() => resolveLenderCardLink(current, href, choice)).toThrow();
    }
    expect(() => buildLenderCardLink(directory, { alias: 'birch', state: 'DC' })).toThrow();
  });

  it.each([
    href.replace('form=lender', 'form=agent'), href.replace('lender=aspen&', ''), href.split('&state')[0]!,
    href.replace('colorado', 'CO'), href.replace('colorado', 'utah'), href + '&lender=birch',
    href + '&state=colorado', href + '&form=lender', href + '&agent=aspen', href + '&area=north',
    href + '&loanPurpose=buy', href + '&id=private', href + '#fragment', 'https://example.invalid' + href,
  ])('rejects noncanonical or unavailable hints %s', link => {
    expect(() => resolveLenderCardLink(directory, link, choice)).toThrow();
  });

  it('requires an independent exact plain choice without executing getters', () => {
    let reads = 0;
    for (const invalid of [
      undefined, { ...choice, area: 'North' }, { ...choice, role: 'agent' }, { ...choice, loanPurpose: 'buy' },
      readLenderCardHint(directory, href).lender, { get alias() { reads++; return 'aspen'; }, state: 'CO' },
    ]) {
      expect(() => resolveLenderCardLink(directory, href, invalid as typeof choice)).toThrow();
      expect(() => buildLenderCardLink(directory, invalid as typeof choice)).toThrow();
    }
    expect(reads).toBe(0);
  });

  it('passes the confirmed tuple to the actual current state-only resolver', async () => {
    const targetVersion = 'sample';
    const portrait = { reference: 'asset-1', url: aspen.imageUrl,
      sha256: '86be52bdb7547413cafb3ed175a806a798c65de98b40849e0b974c47d187de65' };
    const portraits = new Map([[portrait.reference, Buffer.from('UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==', 'base64')]]);
    const identity = { contact: 'contact-1', canonicalKey: 'key-1', role: 'lender' as const, profile };
    const inventory = { targetVersion, lenders: [{ ...identity, portrait, jurisdictions: [
      { state: 'CO', sources: ['licensed'], highestScore: null, previousPosition: null },
      { state: 'DC', sources: ['other'], highestScore: null, previousPosition: null },
    ] }] } as const;
    const evidence = { targetVersion, lenders: [{ ...identity, licensed: 'CO', other: 'DC', scores: [],
      active: true, eligible: true, verified: true, administrative: false,
      portrait: { ...portrait, owner: identity.contact, verified: true, role: 'lender' },
    }] } as const;
    const current = await buildLenderDirectory(targetVersion, evidence, inventory, portraits);
    const resolve = await createLenderSelectionResolver(targetVersion, evidence, inventory, portraits);
    const dc = { alias: 'aspen', state: 'DC' };
    const link = buildLenderCardLink(current, dc);
    expect(link).toBe('/contact-lender?form=lender&lender=aspen&state=washington-dc');
    const confirmed = resolveLenderCardLink(current, link, dc);
    expect(resolve(confirmed, targetVersion)).toStrictEqual({ contact: 'contact-1', state: 'DC' });
    expect(() => resolve(confirmed, 'old')).toThrow(/Stale/);
  });
});
