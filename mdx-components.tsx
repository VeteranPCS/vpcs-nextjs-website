import type { MDXComponents } from 'mdx/types';
import { Children, isValidElement, type ComponentProps } from 'react';
import Image, { type ImageProps } from 'next/image';
import Link from 'next/link';
import * as BlogMdx from '@/components/Blog/mdx';
import BAHCalculator from '@/components/BAHCalculator';
import MovingBonusCalculator from '@/components/PcsResources/MovingBonusCalculator/MovingBonusCalculator';
import type { ResolvedAuthor } from '@/lib/blog/types';
import type { TocHeading } from '@/lib/blog/mdx';
import TrackedCtaLink from '@/components/common/TrackedCtaLink';
import { blogContactTracking, blogGuideTracking, internalBlogHref } from '@/lib/blog/contact-link';
import TableFrame from '@/components/BlogDetails/StephArticle/TableFrame';
import { isProductionSalesforceRuntime } from '@/lib/salesforce/environment.mjs';

function isExternal(href: string): boolean {
  return /^https?:\/\//i.test(href);
}

export const mdxComponents: MDXComponents = {
    h1: (props) => (
      <h1
        className="text-3xl md:text-4xl font-bold text-[#212529] mt-10 mb-4"
        {...props}
      />
    ),
    h2: (props) => (
      <h2
        className="text-2xl md:text-3xl font-bold text-[#212529] mt-8 mb-3"
        {...props}
      />
    ),
    h3: (props) => (
      <h3
        className="text-xl md:text-2xl font-bold text-[#212529] mt-6 mb-3"
        {...props}
      />
    ),
    h4: (props) => (
      <h4
        className="text-lg md:text-xl font-bold text-[#212529] mt-5 mb-2"
        {...props}
      />
    ),
    p: (props) => (
      <p className="roboto text-base leading-7 text-[#495057] my-4" {...props} />
    ),
    ul: (props) => (
      <ul
        className="roboto list-disc pl-6 my-4 text-[#495057] [&>li]:my-1"
        {...props}
      />
    ),
    ol: (props) => (
      <ol
        className="roboto list-decimal pl-6 my-4 text-[#495057] [&>li]:my-1"
        {...props}
      />
    ),
    li: (props) => <li className="leading-7" {...props} />,
    blockquote: (props) => (
      <blockquote
        className="border-l-4 border-[#A81F23] pl-4 my-6 italic text-[#495057]"
        {...props}
      />
    ),
    strong: (props) => <strong className="font-bold text-[#212529]" {...props} />,
    em: (props) => <em className="italic" {...props} />,
    code: (props) => (
      <code
        className="rounded bg-[#F1F3F5] px-1.5 py-0.5 text-sm font-mono text-[#212529]"
        {...props}
      />
    ),
    pre: (props) => (
      <pre
        className="rounded-xl bg-[#212529] text-[#F8F9FA] p-4 my-6 overflow-x-auto text-sm"
        {...props}
      />
    ),
    hr: () => <hr className="my-8 border-[#E5E5E5]" />,
    table: (props: ComponentProps<'table'> & { 'data-comparison'?: string }) => {
      const table = (
        <table className="roboto w-full border-collapse text-left text-sm md:text-base" {...props} />
      );
      return props['data-comparison']
        ? <TableFrame label={props['aria-label'] ?? 'Comparison'}>{table}</TableFrame>
        : <div className="my-6 overflow-x-auto">{table}</div>;
    },
    thead: (props) => <thead className="bg-accent-blue text-white" {...props} />,
    tbody: (props) => (
      <tbody
        className="text-[#495057] [&_tr:nth-child(even)]:bg-[#F8F9FA]"
        {...props}
      />
    ),
    tr: (props) => <tr className="border-b border-[#E5E5E5]" {...props} />,
    th: ({ children, ...props }: ComponentProps<'th'> & { 'data-column'?: string }) => (
      <th className="px-4 py-3 font-bold text-white text-left align-top" {...props}>
        {props['data-column'] && <span aria-hidden="true">{props['data-column']}</span>}
        {children}
      </th>
    ),
    td: ({ children, ...props }: ComponentProps<'td'> & { 'data-column'?: string }) => (
      <td className="px-4 py-3 align-top leading-6" {...props}>
        {props['data-column'] && <span aria-hidden="true">{props['data-column']}</span>}
        {children}
      </td>
    ),
    a: ({ href, children, ...rest }) => {
      const target = internalBlogHref(href ?? '', isProductionSalesforceRuntime()) ?? href ?? '#';
      if (isExternal(target)) {
        return (
          <a
            href={target}
            target="_blank"
            rel="noopener noreferrer"
            className="text-[#A81F23] underline hover:text-[#871B1C]"
            {...rest}
          >
            {children}
          </a>
        );
      }
      return (
        <Link
          href={target}
          className="text-[#A81F23] underline hover:text-[#871B1C]"
        >
          {children}
        </Link>
      );
    },
    img: ({ src, alt, ...rest }: ImageProps) => {
      if (typeof src !== 'string') return null;
      return (
        <Image
          src={src}
          alt={alt ?? ''}
          width={800}
          height={450}
          sizes="(min-width: 1536px) 1200px, (min-width: 1280px) 990px, 100vw"
          className="w-full h-auto rounded-xl object-cover my-6"
          {...rest}
        />
      );
    },
    ...BlogMdx,
    BAHCalculator,
    MovingBonusCalculator,
};

type BlogMdxContext = {
  fullSizeImages?: boolean;
  contentSlug?: string;
  resolvedAuthor?: ResolvedAuthor | null;
  headingIds?: TocHeading[];
};

export function createBlogMdxComponents({
  contentSlug,
  fullSizeImages = false,
  resolvedAuthor,
  headingIds = [],
}: BlogMdxContext = {}): MDXComponents {
  let h2Index = 0;
  return {
    ...mdxComponents,
    // Only a standalone, locally hosted illustration. Keep linked images and
    // images inside prose intact, and use the original asset for native zoom.
    p: ({ children, ...props }) => {
      const parts = fullSizeImages ? Children.toArray(children).filter(
        part => typeof part !== 'string' || part.trim().length > 0,
      ) : [];
      const [first, caption] = parts;
      const standalone = parts.length === 1 || (parts.length === 2
        && isValidElement(caption) && caption.type === mdxComponents.em);
      const image = standalone && isValidElement<{ src?: string; alt?: string }>(first)
        && first.type === mdxComponents.img ? first.props : undefined;
      const src = image?.src;
      return (
        <p className="roboto text-base leading-7 text-[#495057] my-4" {...props}>
          {children}
          {typeof src === 'string' && /^\/images\/blog\/[a-z0-9-]+\/[a-z0-9-]+[.](?:png|webp|jpe?g)$/i.test(src) && (
            <a href={src} target="_blank" rel="noopener noreferrer"
              className="flex w-fit items-center min-h-11 text-[#A81F23] text-base underline underline-offset-4">
              View full-size image (new tab)<span className="sr-only"> {image?.alt}</span>
            </a>
          )}
        </p>
      );
    },
    a: ({ href, children, ...rest }) => {
      const target = internalBlogHref(href ?? '', isProductionSalesforceRuntime()) ?? href ?? '#';
      const cta = blogContactTracking(target, contentSlug) ?? blogGuideTracking(target, contentSlug);
      if (cta) {
        return (
          <TrackedCtaLink {...rest} href={target} cta={cta} target="_self" className="text-[#A81F23] underline hover:text-[#871B1C]">
            {children}
          </TrackedCtaLink>
        );
      }
      return isExternal(target) || target.startsWith('//') ? (
        <a {...rest} href={target} target="_blank" rel="noopener noreferrer" className="text-[#A81F23] underline hover:text-[#871B1C]">{children}</a>
      ) : (
        <Link {...rest} href={target} className="text-[#A81F23] underline hover:text-[#871B1C]">{children}</Link>
      );
    },
    h2: ({ children, ...props }) => {
      const heading = headingIds[h2Index];
      h2Index += 1;
      return (
        <h2
          id={heading?.id}
          tabIndex={heading ? -1 : undefined}
          className="scroll-mt-28 text-2xl md:text-3xl font-bold text-[#212529] mt-8 mb-3"
          {...props}
        >
          {children}
        </h2>
      );
    },
    AgentCTA: (props: ComponentProps<typeof BlogMdx.AgentCTA>) => (
      <BlogMdx.AgentCTA {...props} contentSlug={contentSlug} resolvedAuthor={resolvedAuthor} />
    ),
    AgentContactLink: (
      props: ComponentProps<typeof BlogMdx.AgentContactLink>,
    ) => (
      <BlogMdx.AgentContactLink {...props} contentSlug={contentSlug} resolvedAuthor={resolvedAuthor} />
    ),
  };
}

export function useMDXComponents(components: MDXComponents): MDXComponents {
  return { ...mdxComponents, ...components };
}
