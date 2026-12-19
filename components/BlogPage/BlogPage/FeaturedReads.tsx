'use client';

import Image from 'next/image';
import { useState } from 'react';
import TrackedCtaLink from '@/components/common/TrackedCtaLink';
import { useAutoAdvance } from '@/components/common/useAutoAdvance';
import type { BlogCardData } from '@/lib/blog/cards';
import { formatDate } from '@/utils/helper';
import styles from './Landing.module.css';

export default function FeaturedReads({ posts }: { posts: BlogCardData[] }) {
  const [current, setCurrent] = useState(0);
  const [paused, setPaused] = useState(false);
  const region = useAutoAdvance(
    () => setCurrent((i) => (i + 1) % posts.length),
    7000,
    paused || posts.length < 2,
  );
  const post = posts[current];
  if (!post) return null;

  return (
    <section
      ref={region}
      className={styles.featured}
      aria-roledescription="carousel"
      aria-labelledby="featured-read"
    >
      <h2 className={styles.eyebrow} id="featured-read">
        Featured read
      </h2>
      <div className={styles.slide}>
        <div className={styles.photo}>
          <Image
            src={post.image?.src ?? '/assets/BlogpostImage.png'}
            alt={post.image?.alt ?? ''}
            fill
            sizes="(max-width:767px) 90vw, 53vw"
          />
        </div>
        <div>
          <span>Latest from the blog</span>
          <h3>{post.title}</h3>
          <p>{post.description}</p>
          <small>
            {post.publishedAt && formatDate(post.publishedAt)} · {post.readTimeMinutes} min read
          </small>
          <TrackedCtaLink
            href={'/blog/' + post.slug}
            cta={{
              ctaId: 'blog_landing_featured_post',
              ctaIntent: 'content_navigation',
              ctaPosition: 'blog_landing_hero',
              ctaComponent: 'blog_page_hero',
              ctaLabel: 'Featured guide',
              pageType: 'blog_landing',
              contentSlug: post.slug,
              contentType: 'blog_post',
            }}
          >
            Read the article <span aria-hidden="true">›</span>
          </TrackedCtaLink>
          {posts.length > 1 && (
            <div className={styles.controls}>
              {posts.map((item, i) => (
                <button
                  key={item.slug}
                  type="button"
                  aria-label={'Show ' + item.title}
                  aria-current={current === i}
                  onClick={() => setCurrent(i)}
                />
              ))}
              <button type="button" onClick={() => setPaused((value) => !value)}>
                {paused ? 'Resume' : 'Pause'}
              </button>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
