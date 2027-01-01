'use client';

import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { ReviewCard } from './reviewReceiver';
import styles from './WebsiteBoulder.module.css';

const notices = {
  checking: 'Checking your request…',
  pending: 'Your request is still being checked. Please don’t submit it again.',
  received: 'We received your request. We’re still checking the agent assignment.',
  verified: 'Your referral is confirmed.',
  hold: 'We couldn’t confirm your request. Please don’t submit it again.',
  unavailable: 'This link is unavailable. Please return to the Colorado directory.',
};
type Phase = keyof typeof notices;

// Shared by both receipt views. Wait from each completed GET, never from
// the original submission. A manual check replaces the remaining sequence.
export function useReceiptChecks() {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const count = useRef(0);
  const cancel = useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  }, []);
  useLayoutEffect(() => cancel, [cancel]);
  const follow = useCallback((status: string, read: () => void) => {
    if ((status !== 'pending' && status !== 'received') || timer.current !== null || count.current >= 2) return;
    const scheduled = setTimeout(() => {
      if (timer.current !== scheduled) return;
      timer.current = null;
      count.current++;
      read();
    }, count.current === 0 ? 3_000 : 8_000);
    timer.current = scheduled;
  }, []);
  return { cancel, follow };
}

// No pairing, capture transport or browser marker. The server has independently
// admitted an existing case. The attempt only selects that case for the GET.
export function WebsiteReceipt({ card }: { card: ReviewCard }) {
  const { attempt, href, display } = card;
  const [phase, setPhase] = useState<Phase>('checking');
  const binding = JSON.stringify([attempt, href, display]);
  const [initial] = useState(binding);
  const { cancel, follow } = useReceiptChecks();
  const active = useRef<AbortController | null>(null);
  const closed = useRef(false);
  const received = useRef(false);
  const matches = useCallback(() =>
    binding === initial &&
    window.location.href === window.location.origin + href &&
    href === '/contact-agent?form=agent&agent=' + display.alias + '&state=colorado&area=boulder' &&
    display.areaKey === 'boulder' && display.areaName === 'Boulder' && display.state === 'CO' &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(attempt),
  [binding, initial, attempt, href, display.alias, display.areaKey, display.areaName, display.state]);

  const close = useCallback(() => {
    closed.current = true;
    cancel();
    active.current?.abort();
    active.current = null;
    setPhase('unavailable');
  }, [cancel]);

  const check = useCallback(async function readStatus(automatic = true) {
    if (closed.current || active.current) return;
    if (!matches()) return close();
    cancel();
    const controller = new AbortController();
    active.current = controller;
    if (!received.current) setPhase('checking');
    const finish = (result: Phase) => {
      if (active.current !== controller) return;
      active.current = null;
      if (!matches()) return close();
      if (result === 'received' || result === 'verified') received.current = true;
      setPhase(received.current && result !== 'verified' ? 'received' : result);
      if (automatic) follow(result, () => void readStatus());
    };
    const timer = setTimeout(() => { controller.abort(); finish('hold'); }, 15_000);
    try {
      const url = window.location.origin + '/api/v1/hubspot/agent-status?attempt=' + attempt;
      const response = await fetch(url, {
        method: 'GET', mode: 'same-origin', credentials: 'same-origin', cache: 'no-store',
        redirect: 'error', referrerPolicy: 'origin', signal: controller.signal,
      });
      if (response.status === 200 && !response.redirected && response.url === url &&
          /^application\/json(?:\s*;\s*charset\s*=\s*(?:"utf-8"|utf-8))?$/i.test(response.headers.get('content-type') ?? '')) {
        const body = await response.text();
        for (const status of ['pending', 'received', 'verified'] as const) {
          if (body === JSON.stringify({ status })) return finish(status);
        }
      }
      finish('hold');
    } catch {
      finish('hold');
    } finally {
      clearTimeout(timer);
    }
  }, [attempt, close, matches, cancel, follow]);

  useLayoutEffect(() => {
    if (!matches()) return close();
    // Cancel a discarded mount before starting a read, including Strict Mode.
    const start = setTimeout(() => { void check(); }, 0);
    window.addEventListener('pagehide', close);
    window.addEventListener('popstate', close);
    window.addEventListener('hashchange', close);
    return () => {
      clearTimeout(start);
      cancel();
      active.current?.abort();
      active.current = null;
      window.removeEventListener('pagehide', close);
      window.removeEventListener('popstate', close);
      window.removeEventListener('hashchange', close);
    };
  }, [check, close, matches, cancel]);

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/icon/VeteranPCSlogo.svg" alt="VeteranPCS" width="200" height="47" />
        <span>Protected preview</span>
      </header>
      <main className={styles.layout}>
        <section className={styles.intro}>
          <h1>Your request status</h1>
          {phase !== 'unavailable' && phase !== 'checking' &&
            <div className={styles.agent}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/directory/reviewed-portrait.webp" alt={display.displayName} width="96" height="96" referrerPolicy="no-referrer" />
              <div><strong>{display.displayName}</strong><span>Boulder, CO</span></div>
            </div>}
        </section>
        <section className={styles.panel} aria-label="Request status">
          <h2 role="status">{notices[phase]}</h2>
          {phase === 'verified' && <p>Your assigned agent is {display.displayName} in Boulder, CO.</p>}
          {phase !== 'unavailable' && <button type="button" disabled={phase === 'checking'}
            onClick={() => void check(false)}>Check again</button>}
        </section>
      </main>
    </div>
  );
}
