import AuthorByline from '@/components/Blog/AuthorByline';
import { referralStates } from '@/lib/analytics/referral-scope';
import { buyerMarketEnabled } from '@/lib/blog/market-release';
import { buildContactCtaHref } from '@/lib/contactAgentUrl';
import { normalizeStateSlug } from '@/lib/states';
import { resolveAuthor, resolvedAuthorMatchesSalesforceId } from '@/lib/blog/authors';
import type { ResolvedAuthor } from '@/lib/blog/types';

type Props = {
  salesforceId: string;
  name?: string;
  state?: string;
  stateSlug?: string;
  contentSlug?: string;
  resolvedAuthor?: ResolvedAuthor | null;
};

export default async function AgentCTA({
  salesforceId,
  name,
  state,
  stateSlug,
  contentSlug,
  resolvedAuthor,
}: Props) {
  const frontmatterAuthor = { salesforceId, name, state, stateSlug };
  const author = resolvedAuthorMatchesSalesforceId(
    resolvedAuthor,
    salesforceId,
  )
    ? resolvedAuthor
    : await resolveAuthor(frontmatterAuthor);

  // A missing professional is a general request. Retain a verified single
  // market or let the reader choose the property state on a shared guide.
  const market = normalizeStateSlug(stateSlug || state);
  const choices = author.kind === 'fallback' && contentSlug && market && buyerMarketEnabled(market)
    ? referralStates(contentSlug) : [];
  const fallbackState = choices.length === 1 && choices[0] === market ? market : undefined;
  const fallbackHref = fallbackState ? buildContactCtaHref({ stateSlug: fallbackState })
    : choices.length > 1 ? '#buyer-help' : undefined;

  return (
    <div className="my-8 flex justify-center">
      <AuthorByline
        frontmatterAuthor={frontmatterAuthor}
        resolvedAuthor={fallbackHref ? { ...author, contactHref: fallbackHref } : author}
        ctaStateSlug={fallbackState}
        variant="card"
      />
    </div>
  );
}
