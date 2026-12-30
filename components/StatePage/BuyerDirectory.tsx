import Link from "next/link";
import TrackedCtaLink from '@/components/common/TrackedCtaLink';
import { buildContactCtaHref } from '@/lib/contactAgentUrl';
import type { InternalLinkRegistryPost } from '@/lib/blog/registry';
import { sanitizeCityName } from '@/utils/sanitizeCityName';

type State = { slug: string; name: string };
const linkStyle = 'inline-flex min-h-11 items-center py-2 text-[#292F6C] underline underline-offset-4 hover:text-[#a91f23] focus-visible:outline focus-visible:outline-2';

export function DirectoryNav({slug, name}: State) {
  return <nav aria-label={name + ' directory'} className="flex flex-wrap justify-center gap-x-8 px-5 py-2 bg-white border-b">
    {(['lender','agent'] as const).map(role =>
      <TrackedCtaLink key={role} href={'#' + role + 's'} className={linkStyle} data-destination-role={role}
        cta={{ctaId:'directory_jump_' + role, ctaComponent:'directory_nav', ctaPosition:'below_hero',
          ctaIntent:'contact_' + role, partnerType:role, stateSlug:slug, pageType:'state_page'}}>
        {role === 'agent' ? 'Real estate agents' : 'VA lenders'}
      </TrackedCtaLink>)}
    <a data-buyer-guides="" className={linkStyle} href="#pcs-guides">PCS guides</a>
  </nav>;
}

export function DirectoryHeading({slug, name, cities}: State & {cities: string[]}) {
  return <section aria-labelledby="agents" className="px-5 pt-10 text-center">
    <h2 id="agents" tabIndex={-1} data-directory-section="agent" className="scroll-mt-[calc(var(--site-header-height,160px)+16px)] text-[#292F6C] text-2xl md:text-4xl font-bold">
      {name} real estate agents
    </h2>
    {cities.length ? <nav aria-label="Browse agents by area" className="mx-auto mt-4 max-w-4xl flex flex-wrap justify-center gap-x-6">
      {cities.map(city => <a data-buyer-area="" key={city} href={'#'+sanitizeCityName(city)} className={linkStyle}>{city}</a>)}
    </nav> : <p className="mt-4">No agents are currently listed for this state.</p>}
    <div className="mt-2">
      <TrackedCtaLink href={buildContactCtaHref({stateSlug:slug,form:'agent'})} className={linkStyle}
        cta={{ctaId:'directory_agent_match',ctaPosition:'agent_heading',ctaIntent:'contact_agent',
          ctaComponent:'directory_heading',pageType:'state_page',stateSlug:slug,partnerType:'agent'}}>
        Help me find an agent in {name}
      </TrackedCtaLink>
    </div>
  </section>;
}

export function DirectoryGuides({slug, name, guides}: State & {guides: InternalLinkRegistryPost[]}) {
  const list = (items: InternalLinkRegistryPost[]) =>
    <ul className="grid gap-x-10 md:grid-cols-2">
      {items.map(guide => <li className="border-b border-[#dce0ef] py-1" key={guide.slug}>
        <TrackedCtaLink className={linkStyle} href={guide.url}
          cta={{ctaId:'state_related_guide', ctaPosition:'state_related_guides',ctaComponent:'state_page_related_guides',
            ctaIntent:'content_navigation', pageType:'state_page',stateSlug:slug,contentSlug:guide.slug,contentType:'blog_post'}}>
          {guide.title}
        </TrackedCtaLink>
      </li>)}
    </ul>;
  return <section className="mx-auto max-w-6xl px-5 py-12" aria-labelledby="pcs-guides">
    <h2 id="pcs-guides" tabIndex={-1} className="scroll-mt-[calc(var(--site-header-height,160px)+16px)] text-2xl md:text-4xl font-bold text-[#292F6C] mb-5">PCS guides for {name}</h2>
    {guides.length > 0 ? list(guides.slice(0, 4)) : <Link className={linkStyle} href="/blog/military-bases-near-me-how-to-find-bases-by-state">Find your duty station</Link>}
    {guides.length > 4 && <details className="mt-3">
      <summary className="cursor-pointer min-h-11 py-3 text-[#292F6C] font-semibold">More guides for {name} ({guides.length - 4})</summary>
      {list(guides.slice(4))}
    </details>}
  </section>;
}
