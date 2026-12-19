import Image from 'next/image';
import TrackedCtaLink from '@/components/common/TrackedCtaLink';
import { buildBlogCardCta, type BlogCardData } from '@/lib/blog/cards';
import styles from './Landing.module.css';

function pillarIcon(post: BlogCardData) {
  if (post.badge === 'VA Loan Help') return 'shield';
  if (post.slug.includes('bah-rates')) return 'calculator';
  if (post.badge === 'U.S. Military Bases') return 'pin';
  return 'house';
}

export default function StartHereRow({ items }: { items: BlogCardData[] }) {
  if (!items.length) return null;
  return (
    <section className={styles.pillars} aria-labelledby="recommended-reads">
      <p className={styles.eyebrow}>Recommended reads</p>
      <h2 id="recommended-reads">A confident move starts here.</h2>
      <p>
        Planning a PCS or buying your first home? Start with these essential guides for military families.
      </p>
      <div className={styles.cards}>
        {items.map((item) => (
          <TrackedCtaLink
            key={item.slug}
            href={'/blog/' + item.slug}
            className={styles.card}
            cta={buildBlogCardCta(
              {
                ctaId: 'blog_landing_start_here',
                ctaPosition: 'blog_landing_start_here',
                pageType: 'blog_landing',
              },
              item.slug,
            )}
          >
            <div className={styles.eyebrow}>
              <Image
                src={'/images/steph/vet-679/pillar-' + pillarIcon(item) + '.svg'}
                width={58}
                height={58}
                alt=""
              />
              {item.badge}
            </div>
            <h3>{item.shortTitle || item.title}</h3>
            <p>{item.description}</p>
            <div className={styles.cardFooter}>
              <strong>
                Read the guide <span aria-hidden="true">›</span>
              </strong>
              <span>{item.readTimeMinutes} min read</span>
            </div>
          </TrackedCtaLink>
        ))}
      </div>
    </section>
  );
}
