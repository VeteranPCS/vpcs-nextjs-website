'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { AreaCardChooser } from '@/components/ContactAgents/AreaCardChooser';
import { AgentContactFields, type AgentAnswers } from '@/components/ContactAgents/ColoradoIntakePreview';
import { createAgentChoice } from '@/lib/hubspot/agentChoice';
import { useAgentCardChoice } from '@/lib/hubspot/useAgentCardChoice';
import { validateCustomerWebsiteForm } from '@/lib/validation/contactForms';
import type { ReviewCard, ReviewRequest } from './reviewReceiver';

export type BoulderCaptureResult = 'accepted' | 'recovered' | 'hold';
export type BoulderCaptureProps = {
  card: ReviewCard;
  onCapture?: (request: ReviewRequest) => Promise<BoulderCaptureResult>;
  recoveryOnly?: boolean;
  onVerify?: () => Promise<'recovered' | 'hold'>;
  verifyReady?: boolean;
};

const portrait = '/directory/reviewed-portrait.webp';
const blank: AgentAnswers = {
  firstName: '', lastName: '', email: '', phone: '', currentBase: '', state: 'CO',
  destinationBase: '', howDidYouHear: '', tellusMore: '', additionalComments: '',
};
const messages = {
  ready: '',
  checking: 'Checking your answers…',
  sending: 'Submitting the test request…',
  accepted: 'Test request accepted. The operator will verify the referral separately.',
  recovered: 'HubSpot received this request. Do not submit again. Deal verification is pending.',
  hold: 'Submission on hold. Do not submit again. Ask the operator to check the result.',
};
// Prevent a second click or remount in this document. The server owns durable
// uniqueness, authorization, assignment and independent verification.
const submitted = new Set<string>();

export function BoulderCapture({ card, onCapture, recoveryOnly = false, onVerify, verifyReady }: BoulderCaptureProps) {
  if (typeof (recoveryOnly ? onVerify : onCapture) !== 'function' ||
      !card?.display || !z.uuidv4().lowercase().safeParse(card.attempt).success ||
      card.display.areaKey !== 'boulder' || card.display.areaName !== 'Boulder' || card.display.state !== 'CO') {
    return <p role="status">Test submission unavailable.</p>;
  }
  const { display, href, attempt } = card;
  const { alias, displayName, state, areaKey, areaName, contextKey, requestKey } = display;
  if (!createAgentChoice().review(display) || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(alias) ||
      href !== '/contact-agent?form=agent&agent=' + alias + '&state=colorado&area=boulder') {
    return <p role="status">Test submission unavailable.</p>;
  }
  return (
    <section aria-label="Boulder test request" data-boulder-capture="">
      <style>{`
        [data-boulder-capture] { max-width:44rem; margin:1rem auto; padding:1rem; color:#15344e; font:1rem/1.5 system-ui }
        [data-boulder-capture] fieldset { margin:1rem 0; border:1px solid #8196aa; border-radius:.6rem; padding:1rem; min-width:0 }
        [data-boulder-capture] legend, [data-boulder-capture] label { font-weight:600 }
        [data-boulder-capture] .review-pair { display:grid; gap:.75rem; grid-template-columns:repeat(auto-fit,minmax(min(100%,14rem),1fr)) }
        [data-boulder-capture] :is(input,textarea,select,button) { display:block; box-sizing:border-box; width:100%;
          padding:.6rem; border:1px solid #8196aa; border-radius:.45rem; min-height:44px; font:inherit; margin:.25rem 0 .6rem }
        [data-boulder-capture] button { background:#153e5c; color:white; font-weight:600; cursor:pointer }
        [data-boulder-capture] button[aria-pressed=false] { background:white; color:#153e5c }
        [data-boulder-capture] button:disabled { color:#15344e; background:#dae4eb; cursor:default }
        [data-boulder-capture] :focus-visible { outline:3px solid #2472b0; outline-offset:3px }
        [data-boulder-capture] .review-error { color:#952424 }
      `}</style>
      <h2>{recoveryOnly ? 'Submitted request' : 'Submit a Dev Test request'}</h2>
      {!recoveryOnly && <p>Use the approved fictional details only. Do not enter personal information.</p>}
      <figure style={{ display: 'flex', alignItems: 'center', gap: '1rem', margin: '1rem 0', flexWrap: 'wrap' }}>
        {/* Use only the reviewed static file, without a separate image optimizer. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={portrait} alt={displayName} width={88} height={88} referrerPolicy="no-referrer"
          style={{ objectFit: 'contain', borderRadius: '.6rem' }} />
        <figcaption><strong>{displayName}</strong><br />{areaName}, {state}</figcaption>
      </figure>
      {recoveryOnly ? <RecoveryCheck key={JSON.stringify(card)} attempt={attempt} onVerify={onVerify!}
        ready={verifyReady === true} /> :
      <AreaCardChooser key={attempt} area={{ key: areaKey, name: areaName, state }} contextKey={contextKey}
        requestKey={requestKey} cards={[{ alias, displayName, state, area: areaName,
          imageUrl: portrait, href }]}
        renderIntake={choice => <CaptureFields card={{ ...choice, attempt }} onCapture={onCapture!} />} />}
    </section>
  );
}

function RecoveryCheck({ attempt, onVerify, ready }: {
  attempt: string; onVerify: NonNullable<BoulderCaptureProps['onVerify']>; ready: boolean;
}) {
  const [phase, setPhase] = useState<'locked' | 'checking' | 'recovered' | 'hold'>('locked');
  const spent = useRef(false);
  const active = useRef(false);
  useLayoutEffect(() => {
    submitted.add(attempt);
    active.current = true;
    const close = () => { active.current = false; setPhase('hold'); };
    window.addEventListener('pagehide', close);
    window.addEventListener('popstate', close);
    return () => {
      active.current = false;
      window.removeEventListener('pagehide', close);
      window.removeEventListener('popstate', close);
    };
  }, [attempt]);
  async function check() {
    if (!ready || !active.current || spent.current || phase !== 'locked') return;
    spent.current = true;
    setPhase('checking');
    try {
      const result = await onVerify();
      if (active.current) setPhase(result === 'recovered' ? 'recovered' : 'hold');
    } catch {
      if (active.current) setPhase('hold');
    }
  }
  return (
    <div>
      <p role="status">{phase === 'checking' ? 'Checking the submitted request…'
        : phase === 'recovered' ? messages.recovered
        : phase === 'locked' ? 'Submission on hold. Do not submit again. The operator can check this request.'
        : 'Verification on hold. Do not submit again. Ask the operator to review the result.'}</p>
      <button type="button" disabled={!ready || phase !== 'locked'} onClick={check}>Check submitted request</button>
    </div>
  );
}

function CaptureFields({ card, onCapture }: Required<Pick<BoulderCaptureProps, 'card' | 'onCapture'>>) {
  const begin = useAgentCardChoice(card);
  const [answers, change] = useState(blank);
  const [errors, showErrors] = useState<Partial<Record<keyof AgentAnswers, string>>>({});
  const [phase, setPhase] = useState<keyof typeof messages>(() => submitted.has(card.attempt) ? 'hold' : 'ready');
  const busy = useRef(false);
  const active = useRef(false);
  const receiver = useRef(onCapture);
  useLayoutEffect(() => { receiver.current = onCapture; }, [onCapture]);
  useLayoutEffect(() => {
    active.current = true;
    const invalidate = () => { active.current = false; setPhase('hold'); };
    window.addEventListener('pagehide', invalidate);
    window.addEventListener('popstate', invalidate);
    return () => {
      active.current = false;
      window.removeEventListener('pagehide', invalidate);
      window.removeEventListener('popstate', invalidate);
    };
  }, []);

  async function submit() {
    if (!active.current || busy.current || phase !== 'ready') return;
    busy.current = true;
    setPhase('checking');
    try {
      const validation = await validateCustomerWebsiteForm(answers, 'contact_agent', '');
      if (!active.current) return;
      if (!validation.ok || !validation.data.email || !validation.data.phone) {
        showErrors({ ...validation.fieldErrors,
          ...(!answers.email.trim() && { email: 'Enter the approved fictional email.' }),
          ...(!answers.phone.trim() && { phone: 'Enter the approved fictional phone number.' }) });
        busy.current = false;
        setPhase('ready');
        return;
      }
      const selected = begin()?.();
      if (!selected || selected.href !== card.href || submitted.has(card.attempt) ||
          receiver.current !== onCapture) return setPhase('hold');
      submitted.add(card.attempt);
      showErrors({});
      setPhase('sending');
      // Preserve original order, optional blanks and formatting. Validation can
      // normalize fields, so never substitute its output for the browser answers.
      const { attempt, href, display } = card;
      const result = await onCapture(structuredClone({ attempt, href, display, answers }));
      if (active.current) {
        const confirmed = receiver.current === onCapture && (result === 'accepted' || result === 'recovered');
        setPhase(confirmed ? result : 'hold');
      }
    } catch {
      if (active.current) setPhase('hold');
    }
  }

  return (
    <div>
      <p>{card.display.displayName} · Boulder, CO. This test requires both the approved email and phone number.</p>
      <fieldset disabled={phase !== 'ready'} style={{ border: 0, margin: 0, padding: 0 }}>
        <AgentContactFields value={answers} change={change} errors={errors} requireEmailAndPhone />
      </fieldset>
      <button type="button" disabled={phase !== 'ready'} onClick={submit}>Submit test request</button>
      <p role="status">{messages[phase]}</p>
    </div>
  );
}
