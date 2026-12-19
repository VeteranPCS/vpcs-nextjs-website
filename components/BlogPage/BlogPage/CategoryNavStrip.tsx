import TrackedCtaLink from "@/components/common/TrackedCtaLink";

export type CategoryNavItem = {
  slug: string;
  label: string;
  count: number;
};

type Props = {
  items: CategoryNavItem[];
};

export default function CategoryNavStrip({ items }: Props) {
  if (!items.length) return null;

  return (
    <nav
      aria-label="Blog categories"
      className="border-t pt-6 border-[#E2E4E5] bg-white px-5"
    >
      <div className="container mx-auto">
        <p className="text-sm uppercase text-[#495a76]">Explore by topic</p>
        <ul className="flex items-center gap-3 overflow-x-auto md:flex-wrap py-3 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <li className="shrink-0"><a className="inline-flex min-h-11 items-center rounded-full bg-[#071f42] px-5 text-sm font-bold text-white" href="#latest-guides">All posts</a></li>
          {items.map((item) => (
            <li key={item.slug} className="shrink-0">
              <TrackedCtaLink
                href={`/blog/category/${item.slug}`}
                className="inline-flex min-h-11 items-center gap-2 rounded-full bg-[#f3f5f8] border border-[#E2E4E5] px-4 py-2 roboto text-sm font-bold text-[#292F6C] hover:border-[#292F6C]"
                cta={{
                  ctaId: "blog_landing_category_nav",
                  ctaIntent: "content_navigation",
                  ctaPosition: "blog_landing_nav_strip",
                  ctaComponent: "blog_category_nav_strip",
                  ctaLabel: item.label,
                  destination: `/blog/category/${item.slug}`,
                  pageType: "blog_landing",
                }}
              >
                {item.label}
                <span className="font-normal text-[#6C757D]">{item.count}</span>
              </TrackedCtaLink>
            </li>
          ))}
        </ul>
      </div>
    </nav>
  );
}
