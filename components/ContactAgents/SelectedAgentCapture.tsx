'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import { z } from 'zod';
import type { AgentChoice } from '@/lib/hubspot/agentChoice';
import { useAgentCardChoice } from '@/lib/hubspot/useAgentCardChoice';
import { AgentContactFields, ColoradoIntakePreview, type AgentAnswers } from './ColoradoIntakePreview';

type Card = Readonly<{ display: AgentChoice; href: string }>;
export type SyntheticAgentReview = Card & Readonly<{
  synthetic: true;
  attempt: string;
  answers: Readonly<AgentAnswers>;
}>;

export type SelectedAgentCaptureProps = Card & (
  | { mode?: 'review-only'; review?: never }
  | { mode: 'approved-dev-test'; review: SyntheticAgentReview }
);

const reserve = '/api/v1/hubspot/agent-reservations';
const confirm = '/api/v1/hubspot/agent-confirmations';
// Browser guard against double clicks and remounts. Durable one-use enforcement
// and authorization belong to the independently admitted server attempt.
const spent = new Set<string>();
const sources = new Map([
  ['Google', 'google'], ['Facebook', 'facebook'], ['Instagram', 'instagram'], ['Linkedin', 'linkedin'],
  ['Tiktok', 'tiktok'], ['Base Event', 'base_event'], ['Transition Brief', 'transition_brief'],
  ['Agent Referral', 'agent_referral'], ['Friend Referral', 'friend_referral'], ['Skillbridge', 'skillbridge'],
  ['Youtube', 'youtube'], ['Other', 'other'],
]);

// Mirror the server-only websiteAgentFields location rules without rewriting pinned answers.
function validLocation(place: string) {
  return place.length > 0 && place.length <= 255 && place === place.trim() &&
    !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u.test(place);
}

function fields(a: AgentAnswers, attempt: string) {
  const phone = a.phone.replace(/[\s().-]/g, '');
  const source = sources.get(a.howDidYouHear);
  if (a.state !== 'CO' || !z.uuidv4().lowercase().safeParse(attempt).success ||
      !z.email().max(200).safeParse(a.email).success ||
      [a.firstName, a.lastName].some(name => !name.trim() || name.length > 120) ||
      !validLocation(a.currentBase) || !validLocation(a.destinationBase) ||
      (a.phone && !/^\+?[1-9]\d{9,14}$/.test(phone)) || (a.howDidYouHear && !source) ||
      (a.tellusMore && source !== 'other') || a.tellusMore.length > 5000 || a.additionalComments.length > 5000) return null;

  return Object.entries({
    firstname: a.firstName, lastname: a.lastName, email: a.email,
    ...(phone && { mobilephone: phone }),
    vpcs_destination_base: a.destinationBase, vpcs_destination_state: 'co',
    vpcs_customer_intake_bucket: 'chose_an_agent', vpcs_current_base: a.currentBase,
    ...(source && { vpcs_how_heard: source }),
    ...(a.tellusMore && { vpcs_how_heard_details: a.tellusMore }),
    ...(a.additionalComments && { vpcs_additional_comments: a.additionalComments }),
    submission_attempt_id: attempt,
  });
}

async function post(path: typeof reserve | typeof confirm, body: unknown) {
  const response = await fetch(path, {
    method: 'POST', mode: 'same-origin', credentials: 'same-origin', redirect: 'error',
    cache: 'no-store', referrerPolicy: 'origin', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (response.redirected || !/^application\/json(?:;\s*charset=utf-8)?$/i.test(response.headers.get('content-type') ?? ''))
    throw new Error('Unverified response');
  const text = await response.text();
  const data: unknown = JSON.parse(text);
  // Require the compact server reply, including absence of duplicate keys.
  if (JSON.stringify(data) !== text) throw new Error('Invalid response');
  return { status: response.status, data };
}

const reservation = z.strictObject({
  status: z.literal('reserved'), requestRef: z.string().regex(/^[0-9a-f]{32}$/),
});
const verification = z.strictObject({ status: z.literal('verified') });
const messages = {
  ready: 'Check the selected agent, area and fictional details before continuing.',
  reserving: 'Checking the protected reservation…',
  confirming: 'Waiting for server verification…',
  pending: 'Verification pending. Do not submit again.',
  verified: 'The server verified this Dev Test capture.',
};

function Capture({ display, href, review }: Card & { review: SyntheticAgentReview }) {
  const begin = useAgentCardChoice({ display, href });
  const { answers, attempt } = review;
  const [phase, setPhase] = useState<keyof typeof messages>(() => spent.has(attempt) ? 'pending' : 'ready');
  const entries = fields(answers, attempt);
  const active = useRef(false);
  const snapshot = JSON.stringify([display, href, review]);
  function current() {
    return active.current && snapshot === JSON.stringify([display, href, review]);
  }
  useLayoutEffect(() => {
    active.current = true;
    const invalidate = () => { active.current = false; setPhase('pending'); };
    window.addEventListener('popstate', invalidate);
    window.addEventListener('pagehide', invalidate);
    return () => {
      active.current = false;
      window.removeEventListener('popstate', invalidate);
      window.removeEventListener('pagehide', invalidate);
    };
  }, []);

  async function capture() {
    if (!entries || phase !== 'ready' || spent.has(attempt)) return;
    const finish = begin();
    if (!finish || !current()) return setPhase('pending');
    spent.add(attempt);
    setPhase('reserving');
    try {
      const first = await post(reserve, entries);
      const parsed = reservation.safeParse(first.data);
      if (!current() || !finish() || first.status !== 201 || !parsed.success || parsed.data.requestRef === attempt)
        return setPhase('pending');
      setPhase('confirming');
      const second = await post(confirm, { requestRef: parsed.data.requestRef });
      setPhase(current() && second.status === 200 && verification.safeParse(second.data).success ? 'verified' : 'pending');
    } catch {
      setPhase('pending');
    }
  }

  return (
    <section aria-label="Protected synthetic capture" data-intake-preview="">
      <style>{`
        [data-capture-fields] { display:grid; gap:1rem }
        [data-capture-fields] .review-pair { display:grid; gap:.75rem; grid-template-columns:repeat(auto-fit,minmax(min(100%,13rem),1fr)) }
        [data-capture-fields] :is(input,select,textarea) { display:block; box-sizing:border-box; width:100%;
          border:1px solid #b3c4d2; padding:.6rem; border-radius:8px; font:inherit; color:#132f49; background:#f4f7fb; opacity:1 }
      `}</style>
      <h3>Dev Test · Approved synthetic details</h3>
      <p>{display.displayName} · {display.areaName}, {display.state}</p>
      <fieldset data-capture-fields="" disabled style={{ minWidth: 0, margin: 0, padding: 0, border: 0 }}>
        <legend>Review only the approved example</legend>
        <AgentContactFields value={answers} change={() => {}} errors={{}} />
      </fieldset>
      <p role="status">{!answers.email && answers.phone ? 'Phone-only capture pending. Email is required for this test.'
        : !entries ? 'Incomplete synthetic details. Capture unavailable.' : messages[phase]}</p>
      <button type="button" disabled={!entries || phase !== 'ready'} onClick={capture}>Confirm Dev Test capture</button>
    </section>
  );
}

/** Mount with the chooser's public handoff and a separate server-approved synthetic review.
 * The server alone resolves assignment, validates all answers and performs native submission. */
export function SelectedAgentCapture(props: SelectedAgentCaptureProps) {
  if (props.mode !== 'approved-dev-test') return <ColoradoIntakePreview />;
  const { display, href, review } = props;
  if (typeof display?.areaName !== 'string' || !review?.display || !review.answers || !['firstName', 'lastName', 'email', 'phone', 'currentBase', 'state',
    'destinationBase', 'howDidYouHear', 'tellusMore', 'additionalComments'].every(key =>
    typeof review.answers[key as keyof AgentAnswers] === 'string')) return <p role="status">Incomplete synthetic review.</p>;
  const slug = display.areaName.toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const query = new URLSearchParams({ form: 'agent', agent: display.alias, state: 'colorado', area: slug });
  if (review?.synthetic !== true || display.state !== 'CO' || !slug || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(display.alias)
    || href !== '/contact-agent?' + query || href !== review.href ||
    !Object.keys(display).every(key => display[key as keyof AgentChoice] === review.display[key as keyof AgentChoice])) {
    return <p role="status">The selected review is unavailable.</p>;
  }
  return <Capture key={JSON.stringify([display, href, review.attempt, review.answers])}
    display={display} href={href} review={review} />;
}
