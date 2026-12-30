import matter from 'gray-matter';
import { publicationDates } from './publication';
import { mapMarkdown } from './installation-map';
import type { BlogPost } from '@/lib/blog/types';
import type { InternalLinkRegistryPost } from '@/lib/blog/registry';

export function stripMdxForMarkdown(mdx: string): string {
  return mdx
    .replace(/^(import|export)\s.*?$/gm, '')
    // Strip each component tag independently. Unwrapping a Callout in a
    // single pass otherwise leaves nested contact attributes in the export.
    .replace(/<\/?[A-Z][A-Za-z0-9]*(?:\s(?:[^>"']|"[^"]*"|'[^']*')*)?\/?>/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

type BuildBlogPageMarkdownOptions = {
  baseUrl: string;
  registryPost?: Pick<InternalLinkRegistryPost, 'componentSlug' | 'stateSlug'> | null;
};

export function buildBlogPageMarkdown(
  post: BlogPost,
  { baseUrl, registryPost }: BuildBlogPageMarkdownOptions,
): string {
  const canonical = `${baseUrl.replace(/\/$/, '')}/blog/${post.slug}`;
  const author = post.author?.name ?? 'VeteranPCS';
  const { publishedAt, updatedAt } = publicationDates(post);
  const accessibleContent = post.content.replace(
    /<InstallationMap\s+state=["']([a-z-]+)["']\s*\/>/g,
    (_, state: string) => mapMarkdown(state, baseUrl.replace(/\/$/, '')),
  );
  const frontmatter: Record<string, unknown> = {
    title: post.title,
    slug: post.slug,
    description: post.metaDescription ?? '',
    publishedAt,
    updatedAt,
    author,
    categories: post.categories ?? [],
    canonical,
  };

  if (registryPost?.componentSlug) {
    frontmatter.componentSlug = registryPost.componentSlug;
  }
  if (registryPost?.stateSlug) {
    frontmatter.stateSlug = registryPost.stateSlug;
  }

  return matter.stringify(
    [`# ${post.title}`, '', stripMdxForMarkdown(accessibleContent), ''].join('\n'),
    frontmatter,
  );
}
