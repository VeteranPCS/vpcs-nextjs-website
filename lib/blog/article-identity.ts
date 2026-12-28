import 'server-only';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { BlogPost } from './types';

export function articleIdentity(blog: Pick<BlogPost, 'slug' | 'filepath' | 'sanityId'>) {
  const source = readFileSync(blog.filepath);
  // Match git hash-object on the tracked MDX bytes, including multibyte copy.
  const revision = createHash('sha1').update(`blob ${source.length}\0`).update(source).digest('hex');
  return {
    articleId: blog.sanityId || `blog:${blog.slug}`,
    releaseId: process.env.VERCEL_DEPLOYMENT_ID || process.env.VERCEL_GIT_COMMIT_SHA || 'local',
    contentRevision: revision,
    templateVersion: 'recovery-1',
  };
}
