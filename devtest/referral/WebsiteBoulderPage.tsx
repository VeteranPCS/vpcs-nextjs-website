'use client';

import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { WebsiteBoulder } from './WebsiteBoulder';
import type { ReviewCard, ReviewRequest } from './reviewReceiver';

const capturePath = '/api/v1/hubspot/agent-presentations';
const statusPath = '/api/v1/hubspot/agent-status';
const json = /^application\/json(?:\s*;\s*charset\s*=\s*(?:"utf-8"|utf-8))?$/i;

// One POST only. A lost response is resolved through a separate read. The
// operator pairs the approved test in this tab. No signed value is put in
// a URL, page source or persistent storage. The server verifies both grants.
type Pair = { clearance: string; dispatch: string };
const valid = (a: string) => a.length <= 4096 && /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(a);
export function websiteTransport(card: ReviewCard) {
  let dispatched = false;
  async function run(path: string, body?: string, signal?: AbortSignal) {
    if (window.location.pathname + window.location.search + window.location.hash !== card.href) return null;
    const url = new URL(path, window.location.origin);
    const response = await fetch(url.href, {
      method: body ? 'POST' : 'GET', mode: 'same-origin', credentials: 'same-origin',
      referrerPolicy: 'origin', cache: 'no-store', redirect: 'error',
      ...(body ? { body, headers: { 'Content-Type': 'application/json' } } : { signal }),
    });
    if (response.status !== 200 || response.redirected || response.url !== url.href ||
        !json.test(response.headers.get('content-type') ?? '')) return null;
    return response.text();
  }

  async function onCapture(request: ReviewRequest, take: () => Pair | null): Promise<'accepted' | 'recovered' | 'hold'> {
    if (dispatched || request.attempt !== card.attempt || request.href !== card.href) return 'hold';
    dispatched = true;
    try {
      const pair = take();
      if (!pair || !valid(pair.clearance) || !valid(pair.dispatch) || pair.clearance === pair.dispatch) return 'hold';
      const text = await run(capturePath, JSON.stringify({ request, ...pair }));
      if (text === '{"capture":"accepted"}') return 'accepted';
      if (text === '{"capture":"recovered"}') return 'recovered';
    } catch { /* The status endpoint can reconcile a lost reply. */ }
    return 'hold';
  }

  async function checkStatus(signal: AbortSignal): Promise<'pending' | 'received' | 'verified' | 'hold'> {
    try {
      const text = await run(statusPath + '?attempt=' + encodeURIComponent(card.attempt), undefined, signal);
      for (const status of ['pending', 'received', 'verified'] as const) {
        if (text === JSON.stringify({ status })) return status;
      }
    } catch { /* Indeterminate. Never resubmit to learn the result. */ }
    return 'hold';
  }
  return { onCapture, checkStatus };
}

export function WebsiteBoulderPage({ card }: { card: ReviewCard }) {
  // Changing the card must invalidate this page, never reset the one-shot
  // pairing and capture state by mounting another attempt in its place.
  const binding = JSON.stringify(card);
  const [initial, setInitial] = useState<{ binding: string; card: ReviewCard } | null>(
    () => ({ binding, card: structuredClone(card) }),
  );
  if (initial === null || binding !== initial.binding) {
    if (initial !== null) setInitial(null);
    return <p role="status">This link is unavailable. Please return to the Colorado directory.</p>;
  }
  return <PairedWebsite card={initial.card} />;
}

function PairedWebsite({ card }: { card: ReviewCard }) {
  const clearance = useRef<HTMLInputElement>(null);
  const dispatch = useRef<HTMLInputElement>(null);
  const [state, setState] = useState<'waiting' | 'paired' | 'closed'>('waiting');
  const closed = useRef(false);
  const clear = useCallback(() => {
    closed.current = true;
    if (clearance.current) clearance.current.value = '';
    if (dispatch.current) dispatch.current.value = '';
    setState('closed');
  }, []);
  const take = useCallback(() => {
    if (closed.current) return null;
    const pair = { clearance: clearance.current?.value ?? '', dispatch: dispatch.current?.value ?? '' };
    clear();
    return pair;
  }, [clear]);
  const transport = useMemo(() => websiteTransport(card), [card]);
  const onCapture = useCallback((request: ReviewRequest) => transport.onCapture(request, take), [transport, take]);
  useLayoutEffect(() => {
    try {
      if (sessionStorage.getItem('vpcs:boulder:sent:' + card.attempt) !== null) clear();
    } catch { clear(); }
    window.addEventListener('pagehide', clear);
    window.addEventListener('popstate', clear);
    window.addEventListener('hashchange', clear);
    return () => {
      window.removeEventListener('pagehide', clear);
      window.removeEventListener('popstate', clear);
      window.removeEventListener('hashchange', clear);
    };
  }, [clear, card.attempt]);
  function check() {
    const a = clearance.current?.value ?? '';
    const b = dispatch.current?.value ?? '';
    if (!closed.current) setState(valid(a) && valid(b) && a !== b ? 'paired' : 'waiting');
  }
  const input = { type: 'password', autoComplete: 'off', maxLength: 4096, spellCheck: false, onInput: check };
  return <>
    <WebsiteBoulder card={card} approved={state === 'paired'} onCapture={onCapture} checkStatus={transport.checkStatus} />
    {state !== 'closed' && <aside style={{ maxWidth: '36rem', margin: '1rem auto', padding: '1rem' }}>
      <details>
        <summary>Test operator setup</summary>
        <p>Use the two temporary approvals for this test only. Never enter passwords or CRM credentials.</p>
        <label>Clearance<input ref={clearance} {...input} /></label>
        <label>Dispatch<input ref={dispatch} {...input} /></label>
      </details>
      <p role="status">{state === 'paired' ? 'Test approvals entered.' : 'Waiting for test approvals before sending.'}</p>
    </aside>}
  </>;
}
