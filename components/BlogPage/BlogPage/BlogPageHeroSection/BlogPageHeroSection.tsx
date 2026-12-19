import Image from 'next/image';
import BlogSearchForm from '@/components/BlogPage/BlogSearchForm';
import styles from './BlogPageHeroSection.module.css';

export default function BlogPageHeroSection() {
  return (
    <header className={styles.hero}>
      <div className={styles.inner}>
        <div>
          <p>
            <span aria-hidden="true">★</span> VeteranPCS Blog
          </p>
          <h1>
            Stories, Insights
            <br />
            &amp; Your Next <span>Move.</span>
          </h1>
          <p>Military moves. Homeownership. Life in your next community.</p>
          <BlogSearchForm id="blog-hero-search-query" buttonLabel="Search" />
        </div>
        <Image
          src="/images/steph/vet-679/blog-family.webp"
          alt="A military family gathered around a laptop at home"
          width={1650}
          height={1100}
          priority
          sizes="(max-width:767px) 100vw, 430px"
        />
      </div>
    </header>
  );
}
