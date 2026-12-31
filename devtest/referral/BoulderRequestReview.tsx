'use client';

import { useRef, useState } from 'react';
import { AreaCardChooser } from '@/components/ContactAgents/AreaCardChooser';
import { AgentContactFields, type AgentAnswers } from '@/components/ContactAgents/ColoradoIntakePreview';
import { useAgentCardChoice } from '@/lib/hubspot/useAgentCardChoice';
import { validateCustomerWebsiteForm } from '@/lib/validation/contactForms';
import type { ReviewCard, ReviewRequest, ReviewResult } from './reviewReceiver';

type Review = (request: ReviewRequest) => Promise<ReviewResult>;
type Props = { card: ReviewCard; reviewAction?: Review };
const blank: AgentAnswers = {
  firstName: '', lastName: '', email: '', phone: '', currentBase: '', state: 'CO',
  destinationBase: '', howDidYouHear: '', tellusMore: '', additionalComments: '',
};

/** Separate protected review only. Pass only the public card and an independently bound review action. */
export function BoulderRequestReview({ card, reviewAction }: Props) {
  const { display, href, attempt } = card;
  const { alias, displayName, state, areaName, areaKey, contextKey, requestKey } = display;
  if (!reviewAction || areaName !== 'Boulder' || state !== 'CO') return <p role="status">Review unavailable.</p>;
  return (
    <section key={JSON.stringify([attempt, display, href])} aria-label="Fictional request review" data-boulder-review="">
      <style>{`
        [data-boulder-review] { max-width:44rem; margin:1rem auto; color:#15344e; font:1rem/1.5 system-ui }
        [data-boulder-review] fieldset { min-width:0; border:1px solid #a3bacb; border-radius:10px; margin:1rem 0; padding:1rem }
        [data-boulder-review] legend, [data-boulder-review] label { font-weight:600 }
        [data-boulder-review] button { min-height:44px; font:inherit; font-weight:600; cursor:pointer;
          border:1px solid #153e5c; border-radius:8px; padding:.6rem 1rem; background:#153e5c; color:white }
        [data-boulder-review] button[aria-pressed=false] { background:white; color:#153e5c }
        [data-boulder-review] button:disabled { cursor:default; background:#dae4eb; color:#153e5c }
        [data-boulder-review] :focus-visible { outline:3px solid #2472b0; outline-offset:3px }
      `}</style>
      <h2>Review a fictional request</h2>
      <p>Use only the approved example. Do not enter personal information. This review cannot send a referral.</p>
      <AreaCardChooser area={{ key: areaKey, name: areaName, state }} contextKey={contextKey} requestKey={requestKey}
        cards={[{ alias, displayName, state, area: areaName, imageUrl: '/directory/reviewed-portrait.webp', href }]}
        renderIntake={choice => <Answers card={{ ...choice, attempt }} reviewAction={reviewAction} />} />
    </section>
  );
}

function Answers({ card, reviewAction }: Required<Props>) {
  const begin = useAgentCardChoice(card);
  const [answers, change] = useState(blank);
  const [errors, showErrors] = useState<Partial<Record<keyof AgentAnswers, string>>>({});
  const [phase, setPhase] = useState<'ready' | 'checking' | ReviewResult>('ready');
  const busy = useRef(false);
  async function review() {
    if (busy.current) return;
    busy.current = true;
    setPhase('checking');
    try {
      const validation = await validateCustomerWebsiteForm(answers, 'contact_agent', '');
      if (!validation.ok || !validation.data.email) {
        showErrors({ ...validation.fieldErrors, ...(!answers.email.trim() && { email: 'Use the approved fictional email.' }) });
        busy.current = false;
        setPhase('ready');
        return;
      }
      const selected = begin()?.();
      if (!selected || selected.href !== card.href) return setPhase('hold');
      const result = await reviewAction({ ...card, answers });
      setPhase(result === 'pending' ? 'pending' : 'hold');
    } catch {
      setPhase('hold');
    }
  }
  return (
    <div>
      <style>{`
        [data-boulder-review] [data-boulder-fields] { border:0; padding:0; margin:0 0 1rem }
        [data-boulder-fields] .review-pair { display:grid; gap:.75rem; grid-template-columns:repeat(auto-fit,minmax(min(100%,14rem),1fr)) }
        [data-boulder-fields] :is(input,textarea,select) { display:block; width:100%; box-sizing:border-box; padding:.6rem; min-height:44px; font:inherit; border:1px solid #8196aa; border-radius:6px; margin:.25rem 0 .6rem }
        [data-boulder-fields] .review-error { color:#952424 }
      `}</style>
      <p>{card.display.displayName} · Boulder, CO. For this review, enter the approved fictional email even if you include a phone number.</p>
      <fieldset disabled={phase !== 'ready'} data-boulder-fields="">
        <AgentContactFields value={answers} change={change} errors={errors} />
      </fieldset>
      <button type="button" disabled={phase !== 'ready'} onClick={review}>Request review</button>
      <p role="status">{phase === 'checking' ? 'Checking answers…'
        : phase === 'pending' ? 'Awaiting independent review. No referral sent.'
        : phase === 'hold' ? 'Review on hold. Do not submit again.' : ''}</p>
    </div>
  );
}
