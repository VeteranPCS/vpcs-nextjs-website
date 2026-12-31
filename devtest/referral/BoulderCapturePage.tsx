'use client';

import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { BoulderCapture, type BoulderCaptureResult } from './BoulderCapture';
import type { ReviewCard, ReviewRequest } from './reviewReceiver';

const endpoint = '/api/v1/hubspot/agent-presentations';
const assertion = (value: string) => value.length <= 4096 && /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(value);
const json = /^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i;
// Accept only this one JSON member, including when the server adds whitespace.
// JSON.parse alone silently collapses duplicate keys.
const accepted = /^[ \t\r\n]*\{[ \t\r\n]*"capture"[ \t\r\n]*:[ \t\r\n]*"accepted"[ \t\r\n]*\}[ \t\r\n]*$/;

export function BoulderCapturePage({ card, recoveryOnly = false }: { card: ReviewCard; recoveryOnly?: boolean }) {
  // Recovery is an explicit build choice or a one-way transition after a lost
  // submission reply. Remount the controls so no prior assertion is carried over.
  const [held, setHeld] = useState(recoveryOnly);
  const lock = useCallback(() => setHeld(true), []);
  const checkOnly = held || recoveryOnly;
  return <Presentation key={JSON.stringify([card.attempt, card.href, card.display, checkOnly])}
    card={card} recoveryOnly={checkOnly} lock={lock} />;
}

function Presentation({ card, recoveryOnly, lock }: { card: ReviewCard; recoveryOnly: boolean; lock: () => void }) {
  const first = useRef<HTMLInputElement>(null);
  const second = useRef<HTMLInputElement>(null);
  const spent = useRef(false);
  const dispatched = useRef(false);
  const closed = useRef(false);
  const [state, setState] = useState<'needed' | 'present' | 'closed'>('needed');

  useLayoutEffect(() => {
    const inputs = [first.current, second.current];
    const clear = () => { for (const input of inputs) if (input) input.value = ''; };
    const close = () => { clear(); spent.current = true; closed.current = true; setState('closed'); };
    window.addEventListener('pagehide', close);
    window.addEventListener('popstate', close);
    return () => {
      window.removeEventListener('pagehide', close);
      window.removeEventListener('popstate', close);
      clear();
    };
  }, []);

  function checkInputs() {
    if (!spent.current) setState(assertion(first.current?.value ?? '') && assertion(second.current?.value ?? '') &&
      first.current?.value !== second.current?.value
      ? 'present' : 'needed');
  }

  const post = useCallback(async (request: ReviewRequest | null): Promise<BoulderCaptureResult> => {
    if ((request === null) !== recoveryOnly || spent.current || !first.current || !second.current) return 'hold';
    spent.current = true;
    const clearance = first.current.value;
    const dispatch = second.current.value;
    first.current.value = '';
    second.current.value = '';
    setState('closed');
    if (!assertion(clearance) || !assertion(dispatch) || clearance === dispatch) return 'hold';

    // The protected server must verify both signatures, expiry, binding and
    // unused attempt. No approval or CRM capability is inferred in the browser.
    try {
      dispatched.current = true;
      const response = await fetch(endpoint, {
        method: 'POST', mode: 'same-origin', credentials: 'same-origin', cache: 'no-store',
        redirect: 'error', referrerPolicy: 'origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(recoveryOnly ? { action: 'verify-capture', clearance, dispatch } : { request, clearance, dispatch }),
      });
      if (response.status !== 200 || response.redirected ||
          response.url !== new URL(endpoint, window.location.origin).href ||
          !json.test(response.headers.get('content-type') ?? '')) return 'hold';
      const body = await response.text();
      // Only the server can attest independent readback after a lost native reply.
      if (body === '{"capture":"recovered"}') return 'recovered';
      return !recoveryOnly && accepted.test(body) ? 'accepted' : 'hold';
    } catch {
      return 'hold';
    }
  }, [recoveryOnly]);
  const capture = useCallback(async (request: ReviewRequest) => {
    const result = await post(request);
    if (result === 'hold' && dispatched.current && !closed.current && first.current) lock();
    return result;
  }, [post, lock]);
  const verify = useCallback(async (): Promise<'recovered' | 'hold'> =>
    await post(null) === 'recovered' ? 'recovered' : 'hold', [post]);

  const input = {
    type: 'password', autoComplete: 'off', spellCheck: false, autoCapitalize: 'none',
    maxLength: 4096, disabled: state === 'closed', onInput: checkInputs,
  } as const;
  return (
    <div data-boulder-page="">
      <style>{`
        [data-boulder-page] { --ink:#132f49; color:var(--ink); font:1rem/1.55 system-ui,sans-serif;
          max-width:65rem; margin:auto; padding:clamp(.5rem,2vw,1.4rem); overflow-wrap:anywhere }
        [data-boulder-page] * { box-sizing:border-box }
        [data-boulder-page] header { padding:clamp(1.25rem,4vw,2.25rem); background:#102d46; color:#fff;
          border-radius:1rem; border-bottom:4px solid #d6ae72 }
        [data-boulder-page] h1 { font-size:clamp(1.65rem,4vw,2.4rem); line-height:1.15; margin:.55rem 0 }
        [data-boulder-page] header p { max-width:60ch; color:#e6edf4; margin:.6rem 0 0 }
        [data-boulder-page] header strong { color:#f1cf9c; font-size:.85rem; letter-spacing:.08em; text-transform:uppercase }
        [data-boulder-page] .capture-grid { display:grid; gap:1.25rem; margin-top:1.25rem; align-items:start }
        [data-boulder-page] aside, [data-boulder-page] [data-boulder-capture] { background:white; min-width:0; margin:0;
          border:1px solid #ccd8e3; border-radius:1rem; padding:clamp(.9rem,2vw,1.5rem) }
        [data-boulder-page] h2 { margin:0; font-size:1.2rem }
        [data-boulder-page] aside p { margin:.6rem 0 }
        [data-boulder-page] details { border-top:1px solid #ccd8e3; margin-top:1rem }
        [data-boulder-page] summary { cursor:pointer; min-height:44px; padding:.75rem 0; font-weight:700 }
        [data-boulder-page] aside label { display:block; font-weight:600; margin:.75rem 0 }
        [data-boulder-page] aside input { display:block; min-width:0; width:100%; min-height:44px; font:inherit;
          color:var(--ink); background:#f7f9fc; padding:.5rem; border-radius:.4rem; border:1px solid #768ca0 }
        [data-boulder-page] aside :focus-visible { outline:3px solid #2472b0; outline-offset:3px }
        [data-boulder-page] aside small { display:block; font-size:.9rem; color:#385473 }
        @media (min-width:52rem) {
          [data-boulder-page] .capture-grid { grid-template-columns:minmax(0,1fr) minmax(17rem,33%) }
          [data-boulder-page] aside { grid-column:2; grid-row:1 }
          [data-boulder-page] [data-boulder-capture] { grid-column:1; grid-row:1 }
        }
      `}</style>
      <header>
        <strong>VeteranPCS · Protected Dev Test</strong>
        <h1>Boulder agent request</h1>
        {recoveryOnly ? <p>Protected synthetic test. Check the existing submission only.
          The Deal and its routing require separate verification.</p> :
          <p>Synthetic data only. Choose the approved agent and enter the fictional example.
            An accepted request still needs independent verification of the Deal and its routing.</p>}
      </header>
      <div className="capture-grid">
        <aside aria-label="Operator setup">
          <h2>{recoveryOnly ? 'Before you check' : 'Before you submit'}</h2>
          <p>{recoveryOnly ? 'Enter two fresh signed values issued for this status check only.'
            : 'Have the operator enter both signed values just before submission. Submit once.'}</p>
          <details>
            <summary>Operator only</summary>
            <p>Use the two short-lived approvals for this request. Never enter an account password or CRM credential.</p>
            <label>Clearance<input ref={first} {...input} /></label>
            <label>Dispatch<input ref={second} {...input} /></label>
          </details>
          <small aria-live="polite">{state === 'present' ? 'Both values entered. The server will check them.'
            : state === 'closed' ? 'Operator inputs cleared.' : 'Two signed values required.'}</small>
        </aside>
        {recoveryOnly ? <BoulderCapture card={card} recoveryOnly onVerify={verify} verifyReady={state === 'present'} />
          : <BoulderCapture card={card} onCapture={capture} />}
      </div>
    </div>
  );
}
