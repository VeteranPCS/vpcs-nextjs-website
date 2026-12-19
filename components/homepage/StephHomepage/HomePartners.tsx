'use client';

import { useRef } from 'react';
import Image from 'next/image';
import { useAutoAdvance } from '@/components/common/useAutoAdvance';
import type { HomePartner } from './partners';
import { SectionStar } from './HomeMap';
import styles from './StephHomepage.module.css';

export default function HomePartners({ partners }: { partners: readonly HomePartner[] }) {
  const viewport = useRef<HTMLDivElement>(null);
  const region = useAutoAdvance(() => {
    const row = viewport.current;
    const item = row?.querySelector('li');
    if (!row || !item) return;
    const atEnd = row.scrollLeft + row.clientWidth >= row.scrollWidth - 1;
    row.scrollTo({
      left: atEnd ? 0 : row.scrollLeft + item.getBoundingClientRect().width,
      behavior: atEnd ? 'instant' : 'smooth',
    });
  }, 3000);

  return (
    <section
      ref={region}
      className={styles.partners}
      aria-labelledby="home-partners"
      aria-roledescription="carousel"
    >
      <SectionStar />
      <h2 id="home-partners">Features &amp; Partners</h2>
      <div className={styles.partnerViewport} ref={viewport}>
        <ul className={styles.partnerSlides}>
          {partners.map((partner) => (
            <li key={partner.id} data-partner-id={partner.id}>
              <a href={partner.url} target="_blank" rel="noopener noreferrer" aria-label={partner.name}>
                <Image
                  src={partner.image}
                  width={partner.width}
                  height={partner.height}
                  alt={partner.alt}
                  loading="eager"
                  sizes="(max-width:767px) 40vw, 240px"
                />
              </a>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
