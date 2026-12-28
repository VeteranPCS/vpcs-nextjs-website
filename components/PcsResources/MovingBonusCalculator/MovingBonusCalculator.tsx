'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { sendGTMEvent } from '@next/third-parties/google';
import { captureAnalyticsEvent } from '@/lib/analytics/client';
import { calculateMovingBonus } from '@/lib/bonus/calculate';
import HomeIcon from '@/components/homepage/StephHomepage/HomeIcon';
import HomeCta from '@/components/homepage/StephHomepage/HomeCta';
import styles from '@/components/homepage/StephHomepage/StephHomepage.module.css';

const currency = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 0,
});

const homeValueBucket = (value: number): string => {
  if (value < 100000) return 'under_100k';
  if (value < 200000) return '100k_199k';
  if (value < 300000) return '200k_299k';
  if (value < 400000) return '300k_399k';
  if (value < 500000) return '400k_499k';
  if (value < 650000) return '500k_649k';
  if (value < 800000) return '650k_799k';
  if (value < 1000000) return '800k_999k';
  return '1m_plus';
};

type Props = {
  surface: 'homepage' | 'how-it-works' | 'resources';
  children?: ReactNode;
};

export default function MovingBonusCalculator({ surface, children }: Props) {
  const calculation = useRef<HTMLInputElement>(null);
  const [price, setPrice] = useState('300000');
  const homeValue = Number(price);
  const movingBonus = calculateMovingBonus(homeValue);
  const charityDonation = Math.round(movingBonus * 0.1);
  const onHome = surface === 'homepage';
  const onResources = surface === 'resources';
  const onDetails = surface === 'how-it-works';

  useEffect(() => {
    if (onResources || !homeValue || homeValue === 300000) return;
    const timer = setTimeout(() => {
      if (onDetails) {
        sendGTMEvent({
          event: 'moving_bonus_calculator_interaction',
          home_value: homeValue,
          bonus_amount: movingBonus,
        });
      }
      calculation.current?.dispatchEvent(new Event('vpcs:calculated', { bubbles: true }));
      captureAnalyticsEvent('moving_bonus_calculated', {
        ...(onHome ? { calculator_id: 'homepage_bonus' } : { home_value_bucket: homeValueBucket(homeValue) }),
        bonus_amount: movingBonus,
        charity_amount: charityDonation,
      });
    }, 750);
    return () => clearTimeout(timer);
  }, [onResources, onHome, onDetails, charityDonation, homeValue, movingBonus]);

  const handleConnectClick = () => {
    sendGTMEvent({
      event: 'moving_bonus_calculator_cta_click',
      home_value: homeValue,
      bonus_amount: movingBonus,
    });
    captureAnalyticsEvent('calculator_cta_clicked', {
      calculator_id: 'moving_bonus',
      calculator_name: 'Moving Bonus Calculator',
      cta_id: 'moving_bonus_find_agent',
      cta_intent: 'contact_agent',
      cta_position: 'calculator',
      destination_path: '/contact-agent',
      home_value_bucket: homeValueBucket(homeValue),
      bonus_amount: movingBonus,
    });
  };

  return (
    <section
      className={styles.bonusBand}
      aria-labelledby={surface + '-bonus-title'}
      id={onDetails ? 'estimate-bonus' : undefined}
    >
      {children}
      <div className={styles.bonusLayout}>
        <div className={styles.bonusPhoto}>
          {onDetails ? (
            <Image
              src="/images/steph/vet-679/bonus.webp"
              width={760}
              height={1064}
              alt="A VeteranPCS recipient celebrating with a bonus check"
            />
          ) : (
            <Image
              src="/images/redesign/home-lender-family.webp"
              width={480}
              height={480}
              loading={onResources ? 'eager' : 'lazy'}
              alt="VeteranPCS family with a bonus check"
            />
          )}
        </div>
        <div className={styles.bonusCard}>
          <div className={styles.bonusHeading}>
            <HomeIcon name="calculator" />
            <div>
              <h2 id={surface + '-bonus-title'}>Estimated VeteranPCS Bonus</h2>
              <p>
                Adjust the slider to estimate your VeteranPCS bonus. We can confirm your options when we match
                you with an agent.
              </p>
            </div>
          </div>
          <input
            ref={calculation}
            data-calculator-resource="moving_bonus"
            type="range"
            aria-label={onResources ? 'Adjust planned home price' : 'Estimated home price'}
            id={surface + '-price-slider'}
            min={50000}
            max={1000000}
            step={onHome ? 10000 : 1000}
            value={Math.min(1000000, Math.max(50000, homeValue))}
            onChange={(event) => setPrice(event.target.value)}
          />
          <div className={styles.bonusFields}>
            <label>
              {onResources ? 'Planned home price' : 'Home Price'}
              <input
                id={surface + '-price-input'}
                type={onResources ? 'text' : 'number'}
                inputMode="numeric"
                min={0}
                max={10000000}
                value={price}
                onChange={(event) => {
                  const raw = event.target.value;
                  const value = onResources ? raw.replace(/[^0-9]/g, '') : raw;
                  if (value === '' || (/^[0-9]+$/.test(value) && Number(value) <= 10000000)) setPrice(value);
                }}
              />
            </label>
            <div>
              <p>VeteranPCS Bonus</p>
              <output aria-live="polite">{homeValue > 0 ? currency.format(movingBonus) : '—'}</output>
              {!homeValue && <p>Enter a home price greater than $0.</p>}
            </div>
            {onHome ? (
              <HomeCta href="/contact-agent" id="homepage_calculator_agent">
                Find an Agent
              </HomeCta>
            ) : (
              <Link
                className={styles.button}
                href="/contact-agent"
                onClick={onDetails ? handleConnectClick : undefined}
              >
                Find an Agent
              </Link>
            )}
          </div>
          <Link
            className={styles.bonusLearn}
            href={onDetails ? '#how-the-veteranpcs-bonus-works' : '/how-it-works'}
          >
            Learn more about how it works&nbsp;<span aria-hidden="true">›</span>
          </Link>
        </div>
      </div>
      <p className={styles.bonusDisclaimer}>
        * Bonus amounts are estimates and may vary based on final purchase price and actual commission rates.
      </p>
    </section>
  );
}
