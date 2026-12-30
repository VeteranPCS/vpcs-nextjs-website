import { normalizeStateSlug } from '@/lib/states';
import { buyerMarketEnabled, buyerStates } from '@/lib/blog/market-release';
import type { ReactNode } from 'react';
import TrackedCtaLink from '@/components/common/TrackedCtaLink';
import {
  getAuthorContactHref,
  resolveAuthor,
  resolvedAuthorMatchesSalesforceId,
} from '@/lib/blog/authors';
import type { ResolvedAuthor } from '@/lib/blog/types';

type Props = {
  salesforceId: string;
  name?: string;
  state?: string;
  stateSlug?: string;
  children: ReactNode;
  contentSlug?: string;
  resolvedAuthor?: ResolvedAuthor | null;
};

export default async function AgentContactLink({
  salesforceId,
  name,
  state,
  stateSlug,
  children,
  contentSlug,
  resolvedAuthor,
}: Props) {
  const authorInput = { salesforceId, name, state, stateSlug };
  const author = resolvedAuthorMatchesSalesforceId(resolvedAuthor, salesforceId)
    ? resolvedAuthor
    : await resolveAuthor(authorInput);

  const market = normalizeStateSlug(stateSlug || state || '');
  const fallback = market && (contentSlug ? buyerStates(contentSlug, market).includes(market) : buyerMarketEnabled(market)) &&
    (author.kind === 'fallback' || author.isLender);
  const href = fallback ? '/' + market + '#agents' : getAuthorContactHref(author, authorInput);

  return (
    <TrackedCtaLink
      href={href}
      className="text-[#a91f23] underline hover:text-[#871B1C]"
      cta={{
        ctaId: 'blog_mdx_agent_contact',
        ctaIntent: 'contact_agent',
        ctaPosition: 'mdx_body',
        ctaComponent: 'blog_mdx_agent_contact_link',
        ctaLabel: 'Agent contact link',
        destination: href,
        pageType: 'blog_post',
        stateSlug,
        partnerType: 'agent',
        partnerSalesforceId: fallback ? undefined : salesforceId,
      }}
    >
      {fallback ? 'browse local real estate agents' : children}
    </TrackedCtaLink>
  );
}
