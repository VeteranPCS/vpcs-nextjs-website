import Image from 'next/image';
import styles from './StephHomepage.module.css';

export default function Mission() {
  const steps = [
    ['location.svg', 'Tell us where you’re moving', 'Share a few details about your move.'],
    ['people.svg', 'Agent & VA Loan Expert', 'We connect you with trusted experts.'],
    ['Loanred.svg', 'Receive your VeteranPCS Bonus', 'Get cash back up to $4,000 at closing.'],
    ['Giveback.svg', '10% back', 'A portion of every closing goes back to military charities.'],
  ];
  return (
    <section className={styles.mission} aria-labelledby="homepage-mission">
      <div className={styles.missionIntro}>
        <h2 id="homepage-mission">
          Our Mission. <span>Your Move.</span>
        </h2>
        <p>We make your PCS move easier, more rewarding, and give back along the way.</p>
        <small>
          <Image src="/icon/Loan.svg" width={16} height={16} className="h-4 w-4 object-contain" alt="" />
          Our service is 100% FREE for military families.
        </small>
      </div>
      <ol>
        {steps.map(([icon, title, copy], index) => (
          <li key={title}>
            <span className={styles.stepNumber}>{index + 1}</span>
            <span
              aria-hidden="true"
              data-mission-pictogram={icon}
              className={styles.missionPictogram}
              style={{
                maskImage: `url(${icon === 'Loanred.svg' || icon === 'Giveback.svg' ? `/icon/${icon}` : `/images/steph/vet-675/icons/${icon}`})`,
              }}
            />
            <div>
              <h3>{title}</h3>
              <p>{copy}</p>
            </div>
          </li>
        ))}
      </ol>
      <small className={styles.missionMobileFree}>
        Our service is 100% FREE
        <br /> for military families.
      </small>
    </section>
  );
}
