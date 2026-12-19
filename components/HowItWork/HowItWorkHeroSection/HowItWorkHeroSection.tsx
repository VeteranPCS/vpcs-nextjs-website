import Image from 'next/image';
import Link from 'next/link';
import { getHowItWorksSection } from '@/lib/content/how-it-works';
import HomeMap, { SectionStar } from '@/components/homepage/StephHomepage/HomeMap';
import Mission from '@/components/homepage/StephHomepage/Mission';
import MovingBonusCalculator from '@/components/PcsResources/MovingBonusCalculator/MovingBonusCalculator';
import home from '@/components/homepage/StephHomepage/StephHomepage.module.css';
import { HOW_IT_WORKS_CONTENT, SERVICE_COST, SERVICE_FACTS } from '../HowItWorksDetails/howItWorksContent';
import styles from './HowItWorkHeroSection.module.css';

const service = HOW_IT_WORKS_CONTENT['4f9600b4-0e71-492e-a8ce-2b7036b7d844'];

export default function HowItWorkHeroSection() {
  const overview = getHowItWorksSection('how-veteranpcs-works');
  if (!overview) throw new Error('Missing How VeteranPCS Works overview');
  const [intro, ...conditions] = overview.description;
  const title = overview.component_header
    .flatMap((block) => block.children.map((span) => span.text))
    .join('');

  return (
    <div className={home.home}>
      <section className={styles.hero}>
        <Image
          src="/images/steph/vet-679/how-it-works.webp"
          alt="A service member talking with a real estate agent"
          width={1688}
          height={1118}
          priority
          sizes="(max-width:767px) 100vw, 60vw"
        />
        <div className={styles.heroInner}>
          <h1>{title}</h1>
          <p>{intro?.children.map((span) => span.text)}</p>
          <div className={styles.actions}>
            <Link href="#agent-map" className={home.button}>
              Find an Agent <span aria-hidden="true">›</span>
            </Link>
            <Link href="#estimate-bonus">
              Estimate my bonus <span aria-hidden="true">›</span>
            </Link>
          </div>
        </div>
      </section>
      <Mission />
      <MovingBonusCalculator surface="how-it-works">
        <div className={styles.eligibility}>
          <SectionStar />
          <h2>Your VeteranPCS Bonus</h2>
          <p>
            Eligible buyers and sellers can receive $200 to $4,000 at closing when they buy or sell with a
            VeteranPCS agent.
          </p>
          <div className={styles.conditions}>
            <h3>Military bonus eligibility details</h3>
            <ul>
              {conditions.map((block) => (
                <li key={block._key}>{block.children.map((span) => span.text)}</li>
              ))}
            </ul>
          </div>
        </div>
      </MovingBonusCalculator>
      <section className={styles.service} id={service.slug}>
        <div className={styles.summary}>
          <div>
            <SectionStar />
            <h2>{service.title}</h2>
            <p>Military families helping military families move.</p>
            {SERVICE_FACTS}
          </div>
          <Image
            src="/images/steph/vet-679/service.webp"
            alt="A military family receiving their VeteranPCS Bonus check"
            width={850}
            height={904}
            sizes="(max-width:767px) 80vw, 360px"
          />
        </div>
        <div className={styles.cost}>{SERVICE_COST}</div>
      </section>
      <HomeMap pageType="how_it_works" />
    </div>
  );
}
