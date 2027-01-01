'use client';

import { useLayoutEffect, useState } from 'react';
import { PartnerView } from './PartnerView';
import type { Command, PartnerPort, Result } from './contract';

const unavailable = { kind: 'unavailable' } as const;

function browserPort(signal: AbortSignal): PartnerPort {
  const url = window.location.origin + '/api/v1/hubspot/agent-actions';
  async function request(command?: Command): Promise<Result> {
    try {
      if (signal.aborted || window.location.protocol !== 'https:') return unavailable;
      const response = await fetch(url, {
        mode: 'same-origin', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
        referrerPolicy: 'origin', signal,
        ...(command ? { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(command) } : { method: 'GET' }),
      });
      if (signal.aborted || response.redirected || response.url !== url || response.status !== 200 ||
          !/^application\/json(?:;\s*charset=utf-8)?$/i.test(response.headers.get('content-type') ?? '')) return unavailable;
      const result = await response.json();
      return !signal.aborted && result?.kind === (command ? 'viewed' : 'summary') ? result : unavailable;
    } catch { return unavailable; }
  }
  return { summary: () => request(), submit: command => request(command) };
}

function ActiveSession() {
  const [port, setPort] = useState<PartnerPort | null>(null);
  useLayoutEffect(() => {
    const controller = new AbortController();
    setPort(browserPort(controller.signal));
    function close() {
      controller.abort();
      setPort(null);
    }
    window.addEventListener('pagehide', close);
    return () => {
      window.removeEventListener('pagehide', close);
      controller.abort();
    };
  }, []);
  return port ? <PartnerView port={port} protectedActions /> : null;
}

// The protected parent unmounts on sign-out and replaces this opaque render
// key on any session or case change. It never goes to the API.
export function PartnerSession({ instance }: { instance: string }) {
  return instance?.trim() ? <ActiveSession key={instance} /> : null;
}
