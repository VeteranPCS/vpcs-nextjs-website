import HomeIcon from './HomeIcon';
import Image from 'next/image';
import { fetchGoogleReviews } from '@/utils/googleBusinessProfile';
import HomePartners from './HomePartners';
import { HOME_PARTNERS } from './partners';
import AgentLoanExpert from '@/components/homepage/AgentLoanExpert/AgentLoanExpert';
import SkillFuturesBuild from '@/components/homepage/SkillsFuturesBuild/SkillsFuturesBuild';
import KeepInTouch from '@/components/homepage/KeepInTouch/KeepInTouch';
import LeadCaptureDialog from '@/components/redesign/LeadCaptureDialog';
import HomeSearch from './HomeSearch';
import HomeMap, { Benefits, SectionStar } from './HomeMap';
import HomeReviews from './HomeReviews';
import Mission from './Mission';
import MovingBonusCalculator from '@/components/PcsResources/MovingBonusCalculator/MovingBonusCalculator';
import HomeCta from './HomeCta';
import HomeImpact, { LenderImpactBadge } from './HomeImpact';
import styles from './StephHomepage.module.css';

function Guide({ lender = false }: { lender?: boolean }) {
  return <div className={styles.guide}><Image src="/images/redesign/guide-covers.webp" width={136} height={115} alt="Free home buying guides" /><div><h3>{lender ? 'Get the Free VA Loan Guide' : 'FREE HOMEBUYER GUIDE'}</h3>{lender && <p>Everything you need to know about your VA home loan benefits.</p>}{!lender && <LeadCaptureDialog kind={lender ? 'va-guide' : 'homebuyer-guide'} triggerLabel={lender ? 'Download Guide' : 'Download Now'} className={styles.button} />}</div>{lender && <LeadCaptureDialog kind="va-guide" triggerLabel="Download Guide" className={styles.button}/>}</div>;
}
export default async function StephHomepage() {
  const { reviews } = await fetchGoogleReviews();
  const written = reviews.filter((review) => review.comment?.trim()).slice(0, 6);
  return <main className={styles.home}>
    <section className={styles.hero} aria-labelledby="home-hero-title"><div className={styles.heroInner}><div className={styles.heroCopy}><p className={styles.heroEyebrow}><span aria-hidden="true">★</span> Free Military-Friendly Agent Matching</p><h1 id="home-hero-title">Together,<br />We’ll Make <span className={styles.brush}>It Home.</span></h1><p className={styles.heroSubtitle}>Veteran & Military Spouse Real Estate Agents and VA Loan Experts.</p><div className={styles.heroChecks}><p><HomeIcon name="check" />Free to Use</p><p><HomeIcon name="check" />Get Cash Back</p></div></div><div className={styles.heroArt}><Image className={styles.heroComposite} src="/images/steph/vet-675/hero-house-check.webp" alt="Military family holding their VeteranPCS Bonus check in front of their home" width={2200} height={1595} sizes="(max-width:767px) 100vw, 55vw" priority /></div></div><div className={styles.heroSearch}><HomeSearch guide={<Guide />} /></div></section>
    <Mission />
    <HomeMap /><MovingBonusCalculator surface="homepage" /><HomeReviews reviews={written} />
    <HomeImpact />
    <HomePartners partners={HOME_PARTNERS} />
    <section className={styles.lender} aria-labelledby="home-lender-title"><div className={styles.lenderInner}><div className={styles.lenderPhoto}><LenderImpactBadge/><Image src="/images/redesign/home-lender-family.webp" width={560} height={560} alt="VeteranPCS military family holding their VeteranPCS Bonus check" loading="eager" /></div><div className={styles.lenderCopy}><SectionStar /><h2 id="home-lender-title">Together, We’ll<br /> Make It <span className={styles.brush}>Home.</span></h2><p>Connect with our veteran and military spouse<br className={styles.desktopOnly} /> VA loan experts to guide you through your next move.</p><Benefits lender /><HomeCta href="/contact-lender" id="homepage_lender_expert" intent="contact_lender">Contact a VA Loan Expert</HomeCta><small>Our service is 100% FREE</small><Guide lender /></div></div></section>
    <div className={styles.legacySections}><AgentLoanExpert /><SkillFuturesBuild /><KeepInTouch /></div>
  </main>;
}
