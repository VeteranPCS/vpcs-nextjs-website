import 'server-only';
import { exactObservation as same } from '@/lib/hubspot/intakeReadback';
import type { Summary } from './contract';
import { readVerifiedSummary, type SummarySource } from './verifiedSummary';

type Login = Readonly<{
  verified: true; environment: 'isolated-test';
  issuer: string; subject: string; session: string; expiresAt: string;
}>;
type Mapping = Readonly<{
  issuer: string; subject: string; grant: NonNullable<ReturnType<SummarySource['approval']>>;
}>;

// Server-only observations for one synthetic case. The login verifier and the
// independently approved mapping must both return null on withdrawal.
export type SignedInSummarySource = Pick<SummarySource, 'assignment' | 'now' | 'status'> & Readonly<{
  login(): Login | null;
  crosswalk(): readonly Mapping[] | null;
}>;
type Panel = Pick<Summary, 'label' | 'city' | 'state'>;

export async function readSignedInSummary(source: SignedInSummarySource, signal: AbortSignal): Promise<Panel | null> {
  try {
    if (signal.aborted) return null;
    const { login, crosswalk, assignment, now, status } = source;
    const verified = login.call(source);
    if (!verified || !same(verified, verified)) return null;
    const { issuer, subject, session, expiresAt } = verified;
    const expected = { verified: true, environment: 'isolated-test', issuer, subject, session, expiresAt };
    if (!same(verified, expected) || ![issuer, subject, session].every(s =>
      typeof s === 'string' && s.length > 0 && s.trim() === s)) return null;

    const matches = crosswalk.call(source);
    if (!Array.isArray(matches) || !same(matches, matches) || matches.length !== 1) return null;
    const grant = structuredClone(matches[0]?.grant);
    const mapping = [{ issuer, subject, grant }];
    if (!grant || grant.session !== session || !same(matches, mapping)) return null;

    // Keep the real login identity outside the fictional referral reader.
    // Never derive its fictional subject, permissions or referral from a login.
    const principal = { subject: grant.subject, session, expiresAt };
    const current = () => !signal.aborted && source.login === login && source.crosswalk === crosswalk &&
      source.assignment === assignment && source.now === now && source.status === status &&
      same(login.call(source), expected) && same(crosswalk.call(source), mapping);
    const result = await readVerifiedSummary({
      principal: () => current() ? principal : null,
      approval: () => current() ? grant : null,
      assignment: () => current() ? assignment.call(source) : null,
      now: () => now.call(source),
      status,
    }, signal);
    if (result.kind !== 'summary' || !current()) return null;
    const { label, city, state } = result.referral;
    return Object.freeze({ label, city, state });
  } catch { return null; }
}
