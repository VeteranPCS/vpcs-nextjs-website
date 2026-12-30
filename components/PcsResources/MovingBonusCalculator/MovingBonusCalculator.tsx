'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { sendGTMEvent } from '@/lib/analytics/google-event';
import { allowsClientAnalytics, buyerMeasurementEnabled } from '@/lib/analytics/buyer-permission';
import { measurementEnabled } from '@/lib/analytics/measurement';
import { buyerMarketEnabled } from '@/lib/blog/market-release';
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

function mayMeasure(resource: boolean) {
  if (!allowsClientAnalytics()) return false;
  if (!buyerMeasurementEnabled()) return !resource;
  return (!resource || buyerMarketEnabled('national')) && measurementEnabled();
}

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

  const edited = useRef(false);
  useEffect(() => {
    if (!edited.current || !homeValue || !mayMeasure(onResources)) return;
    const timer = setTimeout(() => {
      if (!mayMeasure(onResources)) return;
      if (onDetails) {
        try { sendGTMEvent({ event: 'moving_bonus_calculator_interaction' }); }
        catch { /* Independent of the calculator and PostHog. */ }
      }
      calculation.current?.dispatchEvent(new Event('vpcs:calculated', { bubbles: true }));
      captureAnalyticsEvent('moving_bonus_calculated', {
        calculator_id: onHome ? 'homepage_bonus' : 'moving_bonus',
      });
    }, 750);
    return () => clearTimeout(timer);
  }, [onResources, onHome, onDetails, homeValue]);

  const handleConnectClick = () => {
    if (!mayMeasure(onResources)) return;
    if (onDetails) {
      try { sendGTMEvent({ event: 'moving_bonus_calculator_cta_click' }); }
      catch { /* A blocked legacy tag must not prevent navigation. */ }
    }
    captureAnalyticsEvent('calculator_cta_clicked', {
      calculator_id: 'moving_bonus',
      calculator_name: 'Moving Bonus Calculator',
      cta_id: 'moving_bonus_find_agent',
      cta_intent: 'contact_agent',
      cta_position: 'calculator',
      partner_type: 'agent',
      destination_path: '/contact-agent',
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
            onChange={(event) => { edited.current = true; setPrice(event.target.value); }}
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
                  edited.current = true;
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
                onClick={handleConnectClick}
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
