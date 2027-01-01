'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { AgentContactFields, type AgentAnswers } from '@/components/ContactAgents/ColoradoIntakePreview';
import { createAgentChoice } from '@/lib/hubspot/agentChoice';
import { useAgentCardChoice } from '@/lib/hubspot/useAgentCardChoice';
import { validateCustomerWebsiteForm } from '@/lib/validation/contactForms';
import type { ReviewCard, ReviewRequest } from './reviewReceiver';
import { useReceiptChecks } from './WebsiteReceipt';
import styles from './WebsiteBoulder.module.css';

export type WebsiteBoulderProps = {
  card: ReviewCard;
  approved?: boolean;
  onCapture: (request: ReviewRequest) => Promise<'accepted' | 'recovered' | 'hold'>;
  checkStatus: (signal: AbortSignal) => Promise<'pending' | 'received' | 'verified' | 'hold'>;
};

const blank: AgentAnswers = {
  firstName: '', lastName: '', email: '', phone: '', currentBase: '', state: 'CO',
  destinationBase: '', howDidYouHear: '', tellusMore: '', additionalComments: '',
};

const notices = {
  starting: 'Checking your selection…',
  unavailable: 'This link is unavailable. Please return to the Colorado directory.',
  sending: 'Sending your request…',
  checking: 'Checking your request…',
  hold: 'We couldn’t confirm your request. Please don’t submit it again.',
  pending: 'Your request is still being checked. Please don’t submit it again.',
  received: 'We received your request. We’re still checking the agent assignment.',
  verified: 'Your referral is confirmed.',
};
type Phase = 'editing' | 'validating' | keyof typeof notices;

function matches(href: string) {
  return window.location.pathname + window.location.search + window.location.hash === href;
}

// Limit the wait, never restart the operation. Late resolutions cannot change the view.
async function bounded<T>(work: () => Promise<T>, ms: number, onDeadline?: () => void): Promise<T | 'hold'> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<'hold'>(resolve => {
      timer = setTimeout(() => { onDeadline?.(); resolve('hold'); }, ms);
    });
    return await Promise.race([work(), timeout]);
  } catch {
    return 'hold';
  } finally {
    clearTimeout(timer);
  }
}

export function WebsiteBoulder(props: WebsiteBoulderProps) {
  const { card, onCapture, checkStatus } = props;
  const display = card?.display;
  const binding = JSON.stringify([card?.attempt, card?.href, display]);
  const [initial] = useState(binding);
  if (binding !== initial || typeof onCapture !== 'function' || typeof checkStatus !== 'function' ||
      !display || !createAgentChoice().review(display) || !z.uuidv4().lowercase().safeParse(card.attempt).success ||
      display.areaKey !== 'boulder' || display.areaName !== 'Boulder' || display.state !== 'CO' ||
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(display.alias) ||
      card.href !== '/contact-agent?form=agent&agent=' + display.alias + '&state=colorado&area=boulder') {
    return <p role="status">{notices.unavailable}</p>;
  }
  return <Request key={binding} {...props} />;
}

function Request({ card, onCapture, checkStatus, approved = true }: WebsiteBoulderProps) {
  const { attempt, display, href } = card;
  const begin = useAgentCardChoice(card);
  const [answers, change] = useState(blank);
  const [errors, showErrors] = useState<Partial<Record<keyof AgentAnswers, string>>>({});
  const [phase, setPhase] = useState<Phase>('starting');
  const form = useRef<HTMLFormElement>(null);
  const active = useRef(false);
  const busy = useRef(false);
  const reading = useRef<AbortController | null>(null);
  const received = useRef(false);
  const ports = useRef({ onCapture, checkStatus });
  const { cancel, follow } = useReceiptChecks();
  const marker = 'vpcs:boulder:sent:' + attempt;

  function abortRead() {
    reading.current?.abort();
    reading.current = null;
  }

  // A tab-local marker can only *prevent* submission. The server independently
  // owns the request, the single-use claim, the selection and status evidence.
  useLayoutEffect(() => {
    if (busy.current && (ports.current.onCapture !== onCapture || ports.current.checkStatus !== checkStatus)) {
      active.current = false;
      abortRead();
      cancel();
      setPhase('unavailable');
    }
    ports.current = { onCapture, checkStatus };
  }, [onCapture, checkStatus, cancel]);

  function current() {
    return active.current && matches(href) && ports.current.onCapture === onCapture &&
      ports.current.checkStatus === checkStatus;
  }

  async function readStatus(automatic = true) {
    if (reading.current || !current()) return;
    cancel();
    const controller = new AbortController();
    reading.current = controller;
    if (!received.current) setPhase('checking');
    const result = await bounded(() => checkStatus(controller.signal), 15_000, () => controller.abort());
    if (reading.current !== controller) return;
    reading.current = null;
    if (!current()) return setPhase('unavailable');
    if (result === 'received') received.current = true;
    if (result === 'verified') return setPhase('verified');
    // Failure to establish assignment cannot undo an independently accepted capture.
    setPhase(received.current ? 'received' : result === 'pending' ? 'pending' : 'hold');
    if (automatic) follow(result, () => void readStatus());
  }

  useLayoutEffect(() => {
    active.current = true;
    const invalidate = () => { active.current = false; abortRead(); cancel(); setPhase('unavailable'); };
    window.addEventListener('popstate', invalidate);
    window.addEventListener('pagehide', invalidate);
    window.addEventListener('hashchange', invalidate);
    let restore: ReturnType<typeof setTimeout> | undefined;
    try {
      if (!matches(href)) invalidate();
      else if (sessionStorage.getItem(marker) !== null) {
        busy.current = true;
        // Defer one turn so an aborted mount cannot start a second status read.
        restore = setTimeout(() => void readStatus(), 0);
      } else setPhase('editing');
    } catch {
      invalidate();
    }
    return () => {
      clearTimeout(restore);
      active.current = false;
      abortRead();
      window.removeEventListener('popstate', invalidate);
      window.removeEventListener('pagehide', invalidate);
      window.removeEventListener('hashchange', invalidate);
    };
    // The parent keys this component by the exact selection and attempt.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [href, marker]);

  useLayoutEffect(() => {
    if (phase === 'editing' && Object.keys(errors).length) {
      form.current?.querySelector<HTMLElement>('[aria-invalid=true]')?.focus();
    }
  }, [errors, phase]);

  async function submit() {
    if (!approved || busy.current || phase !== 'editing') return;
    if (!current()) return setPhase('unavailable');
    busy.current = true;
    setPhase('validating');
    try {
      const validation = await validateCustomerWebsiteForm(answers, 'contact_agent', '');
      if (!current()) return setPhase('unavailable');
      const issues = {
        ...(!validation.ok && validation.fieldErrors),
        ...(!answers.email.trim() && { email: 'Enter your email address.' }),
        ...(!answers.phone.trim() && { phone: 'Enter your phone number.' }),
        ...(answers.howDidYouHear !== 'Other' && { howDidYouHear: 'Choose Other for this example.' }),
        ...(!answers.tellusMore.trim() && answers.howDidYouHear === 'Other' &&
          { tellusMore: 'Tell us how you heard about VeteranPCS.' }),
        ...(!answers.additionalComments.trim() && { additionalComments: 'Add a comment about your move.' }),
      };
      if (Object.keys(issues).length) {
        showErrors(issues);
        busy.current = false;
        return setPhase('editing');
      }
      if (begin()?.()?.href !== href || sessionStorage.getItem(marker) !== null) return setPhase('unavailable');
      const request = structuredClone({ attempt, href, display, answers });
      sessionStorage.setItem(marker, '1');
      change(blank);
      setPhase('sending');
      const result = await bounded(() => onCapture(request), 60_000);
      if (!current()) return setPhase('unavailable');
      if (result === 'accepted' || result === 'recovered') {
        received.current = true;
        setPhase('received');
      }
      await readStatus();
    } catch {
      setPhase('unavailable');
    }
  }

  const editing = phase === 'editing' || phase === 'validating';
  const verify = phase === 'hold' || phase === 'pending' || phase === 'received';
  return (
    <div className={styles.page}>
      <header className={styles.header}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/icon/VeteranPCSlogo.svg" alt="VeteranPCS" width="200" height="47" />
        <span>Protected preview</span>
      </header>
      <main className={styles.layout}>
        <section className={styles.intro} aria-label="Selected agent">
          <h1>Contact {display.displayName}</h1>
          <div className={styles.agent}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/directory/reviewed-portrait.webp" alt={display.displayName}
              width="96" height="96" referrerPolicy="no-referrer" />
            <div><strong>{display.displayName}</strong><span>Boulder, CO</span></div>
          </div>
          <p>Use the fictional details provided for this test. No messages will be sent.</p>
        </section>
        {editing ? (
          <form ref={form} className={styles.panel} aria-label="Contact your agent" noValidate autoComplete="off"
            onSubmit={event => { event.preventDefault(); void submit(); }}>
            {Object.keys(errors).length > 0 && <p role="alert">Check the highlighted fields.</p>}
            <fieldset disabled={phase !== 'editing'} className={styles.fields}>
              <legend>Tell us about your move</legend>
              <p>Complete all fields. For this example, choose Other and include a comment.</p>
              <AgentContactFields value={answers} change={change} errors={errors} requireEmailAndPhone />
            </fieldset>
            <button disabled={!approved || phase !== 'editing'} type="submit">
              {phase === 'validating' ? 'Checking your details…' : 'Send request'}
            </button>
          </form>
        ) : (
          <section className={styles.panel} aria-label="Request status">
            <h2 role="status">{notices[phase]}</h2>
            {phase === 'verified' && <p>Your assigned agent is {display.displayName} in Boulder, CO.</p>}
            {verify && <button type="button" onClick={() => void readStatus(false)}>Check request status</button>}
          </section>
        )}
      </main>
    </div>
  );
}
