'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import type { Command, PartnerPort, Result, Summary } from './contract';
import styles from './PartnerView.module.css';

type Viewed = Extract<Result, { kind: 'viewed' }>;
type Props = { port: PartnerPort; protectedActions?: boolean };
const unavailable = { kind: 'unavailable' } as const;

function validSummary(summary: Summary) {
  return summary.label === 'Agent referral' && summary.city === 'Boulder' && summary.state === 'CO' &&
    Number.isSafeInteger(summary.version) && summary.version >= 0;
}

function validDate(value: string) {
  const date = new Date(value + 'T00:00:00Z');
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

function matches(result: Viewed, command: Command, prior: Exclude<Result, { kind: 'unavailable' }>) {
  const { referral, customer, progress, viewedAt } = result;
  if (!validSummary(referral) || !validDate(result.attemptDate) || !viewedAt || !customer.name || !customer.phone || !customer.email ||
      (progress !== null && (!progress.updatedAt || !validDate(progress.nextContact) ||
        (progress.status !== 'Attempted' && progress.status !== 'Meeting scheduled')))) return false;
  const advanced = referral.version === command.version + 1;
  // An explicit reopen can return the same version without another acknowledgment.
  if (command.action === 'view') return prior.kind === 'summary' && (advanced || referral.version === command.version);
  return prior.kind === 'viewed' && advanced && viewedAt === prior.viewedAt &&
    customer.name === prior.customer.name && customer.phone === prior.customer.phone && customer.email === prior.customer.email &&
    progress?.status === command.status && progress.nextContact === command.nextContact;
}

// The offline assembler supplies a distinct port for each authorized session.
// Remount on replacement so even a pending response cannot cross identities.
export function PartnerView({ port, protectedActions }: Props) {
  const [session, setSession] = useState({ port, key: 0 });
  if (session.port !== port) {
    setSession({ port, key: session.key + 1 });
    return null;
  }
  return <Referral key={session.key} port={port} protectedActions={protectedActions} />;
}

function PartnerFrame({ children, offline, protectedActions }: {
  children: React.ReactNode; offline: boolean; protectedActions?: boolean;
}) {
  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <strong>VeteranPCS</strong>
        <span>Partner preview</span>
      </header>
      <main className={styles.main}>
        <p className={styles.preview}>{protectedActions ? 'Protected Dev Test' :
          offline ? 'Offline preview' : 'Protected sign-in test'} · Fictional data</p>
        <h1>Agent referral</h1>
        {children}
      </main>
    </div>
  );
}

// Mounted only after an independent server session check. No command port.
export function SignInSummary() {
  return (
    <PartnerFrame offline={false}>
      <p className={styles.location}>Boulder, CO</p>
      <section className={styles.panel} aria-label="Referral summary">
        <h2>Sign-in verified</h2>
        <p>This fictional referral is read-only. Opening this page does not acknowledge the referral.</p>
      </section>
    </PartnerFrame>
  );
}

function Referral({ port, protectedActions }: Props) {
  const [result, setResult] = useState<Result | null>(null);
  const [pending, setPending] = useState<Command['action'] | null>(null);
  const [saved, setSaved] = useState(false);
  const [status, setStatus] = useState('');
  const active = useRef(false);
  const busy = useRef(false);

  useLayoutEffect(() => {
    active.current = true;
    const load = async () => {
      try {
        const summary = await port.summary();
        if (active.current) setResult(summary.kind === 'summary' && validSummary(summary.referral)
          ? structuredClone(summary) : unavailable);
      } catch {
        if (active.current) setResult(unavailable);
      }
    };
    const timer = setTimeout(() => { void load(); }, 0);
    return () => { clearTimeout(timer); active.current = false; };
  }, [port]);

  async function submit(command: Command) {
    if (!active.current || busy.current || !result || result.kind === 'unavailable' ||
        (command.action === 'view') !== (result.kind === 'summary')) return;
    busy.current = true;
    setSaved(false);
    setPending(command.action);
    try {
      const next = await port.submit({ ...command });
      if (!active.current) return;
      if (next.kind !== 'viewed' || !matches(next, command, result)) {
        setResult(unavailable);
        return;
      }
      setResult(structuredClone(next));
      setStatus('');
      setSaved(command.action === 'progress');
    } catch {
      if (active.current) setResult(unavailable);
    } finally {
      if (active.current) { busy.current = false; setPending(null); }
    }
  }

  return (
    <PartnerFrame offline protectedActions={protectedActions}>
        {!result ? <p role="status">Loading referral…</p> : result.kind === 'unavailable' ? (
          <p role="alert">This referral is unavailable. No further action is available here.</p>
        ) : <>
          <p className={styles.location}>{result.referral.city}, {result.referral.state}</p>
          {result.kind === 'summary' ? (
            <section className={styles.panel} aria-label="Referral summary">
              <p id="view-note">View the customer’s contact details and record your first view of this referral.</p>
              <button type="button" aria-describedby="view-note" disabled={!!pending}
                onClick={() => submit({ action: 'view', version: result.referral.version })}>
                {pending ? 'Opening…' : 'View Lead'}
              </button>
            </section>
          ) : (
            <div className={styles.grid}>
              <section className={styles.panel} aria-labelledby="customer">
                <h2 id="customer">Customer details</h2>
                <dl>
                  <dt>Name</dt><dd>{result.customer.name}</dd>
                  <dt>Phone</dt><dd>{result.customer.phone}</dd>
                  <dt>Email</dt><dd>{result.customer.email}</dd>
                </dl>
              </section>
              <section className={styles.panel} aria-labelledby="progress">
                <h2 id="progress">Referral progress</h2>
                <p role="status">{pending ? 'Saving progress…' : saved ? 'Progress saved.' : 'Lead viewed.'}</p>
                {result.progress && <dl>
                  <dt>Current status</dt><dd>{result.progress.status}</dd>
                  <dt>Next contact</dt><dd><time dateTime={result.progress.nextContact}>{result.progress.nextContact}</time></dd>
                </dl>}
                {(!protectedActions || !result.progress) && <form key={result.referral.version} aria-label="Update progress" onSubmit={event => {
                  event.preventDefault();
                  const fields = new FormData(event.currentTarget);
                  const status = fields.get('status'), nextContact = fields.get('nextContact');
                  if ((status === 'Attempted' || status === 'Meeting scheduled') &&
                      typeof nextContact === 'string' && validDate(nextContact)) {
                    void submit({ action: 'progress', version: result.referral.version, status, nextContact });
                  }
                }}>
                  <label>Progress status
                    <select name="status" value={status} required disabled={!!pending}
                      onChange={event => setStatus(event.currentTarget.value)}>
                      <option value="" disabled>Choose a status</option>
                      <option value="Attempted">Tried to reach customer</option>
                      <option>Meeting scheduled</option>
                    </select>
                  </label>
                  <label>Next contact date
                    <input key={status} name="nextContact" type="date" required disabled={!!pending}
                      defaultValue={status === 'Attempted' ? result.attemptDate : ''}
                      readOnly={status === 'Attempted'} />
                  </label>
                  {status === 'Attempted' && <p>Follow up three days after an unsuccessful attempt.</p>}
                  <button type="submit" disabled={!!pending}>Save progress</button>
                </form>}
              </section>
            </div>
          )}
        </>}
    </PartnerFrame>
  );
}
