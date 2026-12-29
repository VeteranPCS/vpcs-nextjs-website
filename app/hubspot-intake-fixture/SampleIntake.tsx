'use client';

import Image from 'next/image';
import { useState } from 'react';
import { AgentDestination, type AgentDisplay } from './AgentDestination';
import { AreaAgentChooser, AreaIntroduction } from '@/components/ContactAgents/AreaIntroduction';

const boulder = { key: 'sample-boulder', name: 'Boulder', state: 'CO' };
const choices = [
  boulder,
  { key: 'sample-denver', name: 'Denver', state: 'CO' },
];

// Each scenario supplies its own verified customer destination, independent of coverage labels.
const stateOnly = { agent: 'Jordan Reed', destination: 'CO' };
const cityExamples = new Map<string, AgentDisplay>([
  ['sample-boulder', { agent: 'Jordan Reed', destination: 'Boulder, CO' }],
  ['sample-denver', { agent: 'Jordan Reed', destination: 'Denver, CO' }],
]);

const panel = 'rounded-2xl bg-white p-6 shadow-sm ring-1 ring-slate-200 only:col-span-full only:mx-auto only:w-full only:max-w-xl md:p-8';
const staffArea = {
  verified: true, availability: 'administrative-only', contextKey: 'sample-staff', revision: 'v1',
  area: { key: 'sample-fort-collins', name: 'Fort Collins', state: 'CO' },
} as const;

export function SampleIntake() {
  const [view, setView] = useState<'initial' | 'staff' | 'selection' | 'location' | 'stateOnly'>('initial');
  return (
    <section aria-label="Introduction details" className="mt-5">
      <button type="button" className="font-semibold text-primary underline focus-visible:outline-offset-4"
        onClick={() => setView(view === 'staff' ? 'selection' : 'staff')}>
        {view === 'staff' ? 'Show agent example' : 'Show area without an agent'}
      </button>
      {view !== 'staff' && (
        <button type="button" className="ml-4 py-2 font-semibold text-primary underline focus-visible:outline-offset-4"
          onClick={() => setView(view === 'stateOnly' ? 'selection' : 'stateOnly')}>
          {view === 'stateOnly' ? 'Back to agent selection' : 'Show agent with state only'}
        </button>
      )}
      {view !== 'staff' && (
        <button type="button" className="ml-4 py-2 font-semibold text-primary underline focus-visible:outline-offset-4"
          onClick={() => setView(view === 'location' ? 'selection' : 'location')}>
          {view === 'location' ? 'Cancel location selection' : 'Start with a location'}
        </button>
      )}
      <div className="mt-5 grid items-start gap-6 md:grid-cols-[2fr_3fr]">
        {view === 'stateOnly' ? (
          <div className={panel}><SampleDetails display={stateOnly} /></div>
        ) : view === 'location' ? <LocationSample /> : view === 'staff' ? (
          <AreaIntroduction className={panel} matchingOnly={staffArea} matching={{
            contextKey: 'sample-staff', revision: 'v1', areaKey: 'sample-fort-collins', verifiedState: 'CO',
            render: state => <SampleDetails destination={state} matching="Staff" />,
          }} />
        ) : <AgentSample initial={view === 'initial'} />}
      </div>
    </section>
  );
}

const boulderAgents = [
  { alias: 'example-agent', displayName: 'Jordan Reed', area: boulder },
  { alias: 'sample-casey', displayName: 'Casey Example', area: boulder },
];

function LocationSample() {
  return (
    <div className={panel}>
      <AreaAgentChooser contextKey="sample-boulder-introduction" area={boulder} choices={boulderAgents}
        renderIntake={({ displayName }) => (
          <SampleDetails display={{ agent: displayName, destination: 'Boulder, CO' }} />
        )} />
    </div>
  );
}

function AgentSample({ initial }: { initial: boolean }) {
  return (
    <AreaIntroduction agentKey="example-agent" choices={choices} initialAreaKey={initial ? 'sample-boulder' : undefined}
      className={panel}
      matching={{ contextKey: 'sample-colorado-introduction', verifiedState: 'CO', render: state => <SampleDetails destination={state} matching="Manual" /> }}
      renderIntake={area => {
        const display = cityExamples.get(area.key);
        return display ? <SampleDetails display={display} /> : null;
      }}>
      <article className="overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-slate-200">
        <Image unoptimized src="/images/states/colorado.webp" width={700} height={320}
          alt="" className="hidden h-52 w-full bg-indigo-50 object-contain py-2 md:block" />
        <div className="px-6 pb-6 pt-5 md:pt-0">
          <span aria-hidden="true" className="relative float-left mr-3 flex size-16 md:float-none md:-mt-9 md:mr-0 md:size-20 items-center justify-center rounded-full border-4 border-white bg-primary text-2xl font-bold text-white">JR</span>
          <h2 className="mt-1 text-xl md:mt-3 md:text-2xl font-bold text-primary">Jordan Reed</h2>
          <p className="mt-1 text-slate-600">Sample real estate agent</p>
          <p className="clear-both mt-5 border-t border-slate-200 pt-4 text-sm text-slate-700">Serving Boulder and Denver, Colorado</p>
        </div>
      </article>
    </AreaIntroduction>
  );
}

type Details = { display: AgentDisplay } | { destination: string; matching: 'Manual' | 'Staff' };

function SampleDetails(props: Details) {
  const [review, setReview] = useState(false);
  const destination = 'display' in props ? props.display.destination : props.destination;
  const request = 'display' in props
    ? `Requested agent · ${props.display.agent}`
    : `${props.matching} matching · No agent selected`;
  return (
    <div className="mt-6">
      <h2 className="font-semibold text-primary">Sample contact details</h2>
      {'display' in props && <AgentDestination display={props.display} />}
      <dl className="mt-3 space-y-3 text-sm">
        {Object.entries({ Name: 'Alex Example', Email: 'alex@example.invalid', Phone: 'Optional · omitted' }).map(([label, value]) => (
          <div key={label} className="flex flex-wrap justify-between gap-2 border-b border-slate-100 pb-3">
            <dt className="text-slate-600">{label}</dt><dd>{value}</dd>
          </div>
        ))}
      </dl>
      <button type="button" onClick={() => setReview(!review)} aria-expanded={review}
        className="mt-6 w-full rounded-lg bg-accent-red px-4 py-3 font-semibold text-white hover:bg-accent-red-dark focus-visible:outline-offset-4">
        {review ? 'Hide request summary' : 'Review sample request'}
      </button>
      <div role="status" aria-live="polite">
        {review && <div className="mt-5 rounded-xl bg-indigo-50 p-4 text-sm text-primary">
          <p className="font-semibold">Alex Example - {destination}</p>
          <p className="mt-1">{request}</p>
          <p className="mt-3">Preview only. No CRM records were created.</p>
        </div>}
      </div>
    </div>
  );
}
