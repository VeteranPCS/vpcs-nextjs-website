'use client';

import { useState } from 'react';
import { AreaAgentChooser, type AreaChoice } from './AreaIntroduction';
import { AreaCardChooser } from './AreaCardChooser';
import type { ColoradoReviewProps } from './ColoradoReview';
import { ColoradoIntakePreview } from './ColoradoIntakePreview';
import { SelectedAgentCapture, type SyntheticAgentReview } from './SelectedAgentCapture';

type Props = Pick<ColoradoReviewProps, 'agent' | 'areas'> & {
  photo: NonNullable<ColoradoReviewProps['reviewedPortrait']>['path'];
  review: SyntheticAgentReview;
};

/** Runtime only. The static export keeps ColoradoReview and excludes the POST client. */
export function OperatorAreaSelection(props: Props) {
  return <Selection key={JSON.stringify(props)} {...props} />;
}

function Selection({ agent, areas, photo, review }: Props) {
  const [selected, select] = useState('');
  const area = areas.find(item => item.key === selected);
  const { display, href } = review;
  const approved = area && area.key === display.areaKey && area.name === display.areaName &&
    area.state === display.state && agent.alias === display.alias && agent.displayName === display.displayName;
  return (
    <section data-operator-area="" aria-label="Protected Colorado selection">
      <style>{`
        [data-operator-area] { max-width:48rem;margin:1rem auto;color:#15344e;font:1rem/1.5 system-ui;
          padding:clamp(.75rem,3vw,2rem);background:white;border:1px solid #cddde7;border-radius:16px;overflow-wrap:anywhere }
        [data-operator-area] fieldset { border:0;padding:0;min-width:0;margin:1rem 0 }
        [data-operator-area] legend { font-weight:700;padding:0 }
        [data-operator-area] button { min-height:46px;max-width:100%;font:inherit;cursor:pointer;
          border-radius:9px;border:1px solid #316084;padding:.55rem .85rem;margin:.35rem .3rem 0 0;color:inherit;background:white }
        [data-operator-area] button:is([aria-pressed=true],[data-intake-preview] button) { background:#164664;color:white }
        [data-operator-area] button:disabled { background:#e4ebef;color:#465a69;cursor:default }
        [data-operator-area] button:focus-visible { outline:3px solid #2472b0;outline-offset:3px }
        @media (max-width:32rem) { [data-operator-area] button { width:100%;margin-right:0 } }
      `}</style>
      <header style={{ display: 'flex', gap: '1rem', alignItems: 'center', flexWrap: 'wrap' }}>
        {/* Preserve the staged local asset without a remote optimizer. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={photo} alt={agent.displayName} width={88} height={88} style={{ objectFit: 'contain' }} />
        <div><strong>{agent.displayName}</strong><br />Colorado · Protected Dev Test</div>
      </header>
      <p>Only the approved synthetic example in {display.areaName} can be confirmed. Other areas are for review only.</p>
      <fieldset>
        <legend>Choose a service area</legend>
        {areas.map(item => <button key={item.key} type="button" aria-pressed={selected === item.key}
          onClick={() => select(item.key)}>{item.name}, {item.state}</button>)}
      </fieldset>
      {area && (approved ?
        <AreaCardChooser area={area} contextKey={display.contextKey} requestKey={display.requestKey}
          cards={[{ ...agent, state: area.state, area: area.name, imageUrl: photo, href }]}
          renderIntake={choice => <SelectedAgentCapture {...choice} mode="approved-dev-test" review={review} />} />
        : <ReviewArea key={area.key} agent={agent} area={area} />)}
    </section>
  );
}

function ReviewArea({ agent, area }: { agent: Props['agent']; area: AreaChoice }) {
  return <AreaAgentChooser contextKey={area.key} area={area} choices={[{ ...agent, area }]}
    renderIntake={() => <>
      <p>{agent.displayName} · {area.name}, {area.state} · Submission unavailable</p>
      <ColoradoIntakePreview />
    </>} />;
}
