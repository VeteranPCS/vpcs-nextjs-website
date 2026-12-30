import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { stubProductionEnv, stubWebdevEnv, WEBDEV_ORIGIN } from '@/lib/salesforce/__tests__/configuration-fixtures';

vi.mock('server-only', () => ({}));

const { cachedAuthors } = vi.hoisted(() => {
  vi.stubEnv('VPCS_BLOG_HEADSHOT_PATHS', [
    '/images/agents/001AGENT0000001.jpg',
    '/images/agents/001AGENT0000001.webp',
    '/images/lenders/001AGENT0000001.webp',
    '/images/lenders/001LENDER000001.jpg',
  ].join('\n'));
  return { cachedAuthors: new Map<string, Promise<unknown>>() };
});

vi.mock('next/cache', () => ({
  unstable_cache: (fn: (...args: string[]) => Promise<unknown>, keyParts: string[]) => (...args: string[]) => {
    const key = JSON.stringify([...keyParts, ...args]);
    const existing = cachedAuthors.get(key);
    if (existing) return existing;
    const result = fn(...args);
    cachedAuthors.set(key, result);
    return result;
  },
}));

vi.mock('@/services/api', () => ({
  RequestType: {
    GET: 'get',
  },
  salesForceAPIWithRefresh: vi.fn(),
}));

import { salesForceAPIWithRefresh } from '@/services/api';
import { resolveAuthor } from '@/lib/blog/authors';
import AgentContactLink from '@/components/Blog/mdx/AgentContactLink';
import AgentCTA from '@/components/Blog/mdx/AgentCTA';
import AuthorByline from '@/components/Blog/AuthorByline';
import * as trackedLink from '@/components/common/TrackedCtaLink';
import { renderToStaticMarkup } from 'react-dom/server';

const AGENT_ID = '001AGENT0000001';
const LENDER_ID = '001LENDER000001';
const MARYLAND_AGENT_ID = '001MARYLAND0001';

function queryResponse(records: unknown[]) {
  return {
    status: 200,
    data: {
      records,
    },
  };
}

function account(overrides: Record<string, unknown> = {}) {
  return {
    Id: AGENT_ID,
    AccountId_15__c: AGENT_ID,
    FirstName: 'Test',
    LastName: 'Agent',
    Military_Status__pc: 'Veteran',
    Brokerage_Name__pc: 'Solid Oak Realty',
    BillingStateCode: 'CO',
    BillingAddress: { city: 'Colorado Springs', state: 'Colorado' },
    isAgent__pc: true,
    isLender__pc: false,
    Active_on_Website__pc: true,
    ...overrides,
  };
}

describe('resolveAuthor', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    cachedAuthors.clear();
    stubProductionEnv();
  });

  it('resolves an active agent and builds a specific contact-agent URL', async () => {
    vi.mocked(salesForceAPIWithRefresh).mockResolvedValueOnce(
      queryResponse([account()]) as never,
    );

    const author = await resolveAuthor({ salesforceId: AGENT_ID });

    expect(author.kind).toBe('salesforce');
    expect(author.name).toBe('Test Agent');
    expect(author.role).toBe('agent');
    expect(author.contactHref).toBe(
      `/contact-agent?form=agent&fn=Test&id=${AGENT_ID}&state=colorado`,
    );
  });

  it('preserves lender authors with the contact-lender flow', async () => {
    vi.mocked(salesForceAPIWithRefresh).mockResolvedValueOnce(
      queryResponse([
        account({
          Id: LENDER_ID,
          AccountId_15__c: LENDER_ID,
          FirstName: 'Lee',
          LastName: 'Lender',
          BillingStateCode: 'HI',
          BillingAddress: { city: 'Honolulu', state: 'Hawaii' },
          isAgent__pc: false,
          isLender__pc: true,
        }),
      ]) as never,
    );

    const author = await resolveAuthor({ salesforceId: LENDER_ID });

    expect(author.kind).toBe('salesforce');
    expect(author.role).toBe('lender');
    expect(author.contactHref).toBe(
      `/contact-lender?form=lender&fn=Lee&id=${LENDER_ID}&state=hawaii`,
    );
  });

  it.each([
    { isLender: false, folder: 'agents', extension: 'jpg' },
    { isLender: true, folder: 'lenders', extension: 'webp' },
  ])('prefers the $folder portrait and earliest extension', async ({ isLender, folder, extension }) => {
    vi.mocked(salesForceAPIWithRefresh).mockResolvedValueOnce(
      queryResponse([account({ isLender__pc: isLender })]) as never,
    );

    expect((await resolveAuthor({ salesforceId: AGENT_ID })).headshotPath)
      .toBe(`/images/${folder}/${AGENT_ID}.${extension}`);
  });

  it('finds an author portrait in the secondary folder', async () => {
    const lenderPortrait = account({ Id: LENDER_ID, AccountId_15__c: LENDER_ID });
    vi.mocked(salesForceAPIWithRefresh).mockResolvedValueOnce(queryResponse([lenderPortrait]) as never);

    expect((await resolveAuthor({ salesforceId: LENDER_ID })).headshotPath)
      .toBe(`/images/lenders/${LENDER_ID}.jpg`);
  });

  it('leaves the headshot empty when the index has no portrait for an active author', async () => {
    const noPortrait = account({ Id: MARYLAND_AGENT_ID, AccountId_15__c: MARYLAND_AGENT_ID });
    vi.mocked(salesForceAPIWithRefresh).mockResolvedValueOnce(queryResponse([noPortrait]) as never);

    expect((await resolveAuthor({ salesforceId: MARYLAND_AGENT_ID })).headshotPath).toBeNull();
  });

  it('falls back to VeteranPCS when a Salesforce author is inactive', async () => {
    vi.mocked(salesForceAPIWithRefresh).mockResolvedValueOnce(
      queryResponse([
        account({
          Active_on_Website__pc: false,
        }),
      ]) as never,
    );

    const author = await resolveAuthor({
      salesforceId: AGENT_ID,
      name: 'Stale Frontmatter Name',
    });

    expect(author.kind).toBe('fallback');
    expect(author.name).toBe('VeteranPCS');
    expect(author.salesforceId).toBeNull();
    expect(author.contactHref).toBe('/contact-agent');
    expect(salesForceAPIWithRefresh).toHaveBeenCalledTimes(1);
  });

  it('falls back to VeteranPCS when the Salesforce author is missing', async () => {
    vi.mocked(salesForceAPIWithRefresh).mockResolvedValueOnce(queryResponse([]) as never);

    const author = await resolveAuthor({
      salesforceId: AGENT_ID,
      name: 'Stale Frontmatter Name',
    });

    expect(author.kind).toBe('fallback');
    expect(author.name).toBe('VeteranPCS');
    expect(author.contactHref).toBe('/contact-agent');
    expect(salesForceAPIWithRefresh).toHaveBeenCalledTimes(1);
  });

  it.each(['agent', 'lender'] as const)('matches named %s card metadata to its actual form', async role => {
    const id = role === 'agent' ? AGENT_ID : LENDER_ID;
    const record = account({ Id: id, AccountId_15__c: id, isAgent__pc: role === 'agent', isLender__pc: role === 'lender' });
    vi.mocked(salesForceAPIWithRefresh).mockResolvedValueOnce(queryResponse([record]) as never);
    const tracked = vi.spyOn(trackedLink, 'default');
    const input = { salesforceId: id, stateSlug: 'nebraska' };
    const resolvedAuthor = await resolveAuthor(input);
    const card = await AgentCTA({ ...input, contentSlug: 'offutt-afb-pcs-guide-2025', resolvedAuthor });
    const html = renderToStaticMarkup(await AuthorByline(card.props.children.props));
    expect(html).toContain(`data-journey-intent="contact_${role}"`);
    expect(tracked.mock.calls[0]?.[0]).toMatchObject({
      href: `/contact-${role}?form=${role}&fn=Test&id=${id}&state=nebraska`,
      cta: { ctaId: 'blog_author_contact', ctaPosition: 'author_card', partnerType: role, ctaIntent: `contact_${role}` },
    });
    expect(salesForceAPIWithRefresh).toHaveBeenCalledTimes(1);
  });

  it.each(['georgia', 'alabama,georgia'])('keeps an explicit Georgia link usable without the named agent in %s', async markets => {
    vi.stubEnv('NEXT_PUBLIC_BUYER_MARKETS', markets);
    vi.mocked(salesForceAPIWithRefresh).mockResolvedValueOnce(queryResponse([]) as never);
    const link = await AgentContactLink({ salesforceId: AGENT_ID, stateSlug: 'georgia', children: 'Ask a named agent' });
    expect(link.props.href).toBe('/georgia#agents');
    expect(link.props.cta.partnerSalesforceId).toBeUndefined();
    expect(link.props.children).toBe('browse local real estate agents');
  });

  it.each([
    ['nebraska', 'offutt-afb-pcs-guide-2025', 'NE', '/contact-agent?form=agent&amp;state=nebraska'],
    ['louisiana', 'pcs-to-fort-polk-2026-guide', 'Louisiana', '/contact-agent?form=agent&amp;state=louisiana'],
    ['alabama,georgia', 'pcs-to-fort-benning-2026-guide', 'georgia', '#buyer-help'],
    ['georgia', 'pcs-to-fort-benning-2026-guide', 'georgia', '/contact-agent'],
    ['', 'air-university-maxwell-afb-rent-or-buy', 'alabama', '/contact-agent'],
    ['all', 'unrelated-guide', 'nebraska', '/contact-agent'],
    ['all', 'offutt-afb-pcs-guide-2025', 'florida', '/contact-agent'],
  ])('routes a missing professional on %s / %s / %s safely', async (markets, contentSlug, state, href) => {
    vi.stubEnv('NEXT_PUBLIC_BUYER_MARKETS', markets);
    vi.mocked(salesForceAPIWithRefresh).mockResolvedValueOnce(queryResponse([]) as never);
    const card = await AgentCTA({ salesforceId: AGENT_ID, contentSlug, state });
    const html = renderToStaticMarkup(await AuthorByline(card.props.children.props));
    expect(html).toContain(`href="${href}"`);
    expect(html).toContain('data-journey-id="blog_author_fallback_contact"');
    expect(html).toContain('data-journey-position="author_card"');
    expect(html).not.toContain(AGENT_ID);
    expect(salesForceAPIWithRefresh).toHaveBeenCalledTimes(1);
  });

  it('uses a post state override when the Salesforce billing state differs', async () => {
    vi.mocked(salesForceAPIWithRefresh).mockResolvedValueOnce(
      queryResponse([
        account({
          Id: MARYLAND_AGENT_ID,
          AccountId_15__c: MARYLAND_AGENT_ID,
          FirstName: 'Mary',
          LastName: 'Market',
          BillingStateCode: 'VA',
          BillingAddress: { city: 'Alexandria', state: 'Virginia' },
        }),
      ]) as never,
    );

    const author = await resolveAuthor({
      salesforceId: MARYLAND_AGENT_ID,
      stateSlug: 'maryland',
    });

    expect(author.kind).toBe('salesforce');
    expect(author.state).toBe('VA');
    expect(author.stateSlug).toBe('maryland');
    expect(author.contactHref).toBe(
      `/contact-agent?form=agent&fn=Mary&id=${MARYLAND_AGENT_ID}&state=maryland`,
    );
  });

  it('does not reuse the cached production identity in a sandbox with a matching account ID', async () => {
    vi.mocked(salesForceAPIWithRefresh)
      .mockResolvedValueOnce(queryResponse([account({ FirstName: 'Production' })]) as never)
      .mockResolvedValueOnce(queryResponse([account({ FirstName: 'Sandbox' })]) as never);

    const input = { salesforceId: AGENT_ID };
    expect((await resolveAuthor(input)).name).toBe('Production Agent');
    stubWebdevEnv();
    expect((await resolveAuthor(input)).name).toBe('Sandbox Agent');
    stubProductionEnv();
    expect((await resolveAuthor(input)).name).toBe('Production Agent');

    expect(salesForceAPIWithRefresh).toHaveBeenCalledTimes(2);
    expect(salesForceAPIWithRefresh).toHaveBeenLastCalledWith(expect.objectContaining({
      endpoint: expect.stringContaining(`${WEBDEV_ORIGIN}/services/data/v62.0/query?`),
    }));
  });
});
