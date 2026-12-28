import type { BlogFrontmatter } from './types';

// Several legacy drafts were edited before their scheduled publish time. Never present
// those edits as post-publication updates or use the build time to imply freshness.
export function publicationDates(post: Pick<BlogFrontmatter, 'publishedAt' | 'updatedAt'>) {
  const published = new Date(post.publishedAt).getTime();
  const modified = post.updatedAt ? new Date(post.updatedAt).getTime() : NaN;
  return {
    publishedAt: new Date(published).toISOString(),
    updatedAt: new Date(modified > published ? modified : published).toISOString(),
  };
}
