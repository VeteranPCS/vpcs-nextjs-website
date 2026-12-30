'use client';

import { useState } from 'react';
import { ColoradoIntakePreview } from './ColoradoIntakePreview';
import { AreaAgentChooser } from './AreaIntroduction';

const reviewedPaths = ['/directory/reviewed-portrait.jpg', '/directory/reviewed-portrait.png',
  '/directory/reviewed-portrait.webp'] as const;
const websitePhoto = '/directory/approved-portrait.webp';

export type ColoradoReviewProps = Readonly<{
  intakeMode?: 'synthetic';
  /** Only the server's confirmStaged result for this protected build. */
  reviewedPortrait?: Readonly<{ alias: string; path: typeof reviewedPaths[number]; verified: true }>;
  /** Server approval for this website asset only. No private file binding. */
  temporaryPortrait?: Readonly<{ alias: string; path: typeof websitePhoto; verified: true }>;
  agent: Readonly<{ alias: string; displayName: string }>;
  areas: readonly Readonly<{ key: string; name: string; state: string }>[];
}>;

const label = { color: '#43576b', fontSize: '0.875rem', fontWeight: 600 };
const value = { margin: '0.25rem 0 0', fontSize: '1.125rem', fontWeight: 700 };

function validName(text: string) {
  return typeof text === 'string' && text === text.trim() && /[\p{L}\p{N}]/u.test(text) &&
    !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u.test(text);
}

/** Display only. The server supplies one verified public profile and its current Colorado service Areas. */
export function ColoradoReview({ agent, areas, temporaryPortrait, reviewedPortrait, intakeMode }: ColoradoReviewProps) {
  const unavailable = <p role="status">Agent selection is unavailable. Submission unavailable.</p>;
  if (typeof agent?.alias !== 'string' || agent.alias.length > 128 ||
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(agent.alias) || !validName(agent.displayName) ||
      !Array.isArray(areas) || !areas.length) return unavailable;

  const choices = [];
  const keys = new Set<string>();
  const names = new Set<string>();
  for (const area of areas) {
    if (area?.state !== 'CO' || !validName(area.name) || typeof area.key !== 'string' ||
        !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(area.key)) return unavailable;
    const name = area.name.normalize('NFKC').replace(/\s+/g, ' ').toLowerCase();
    const key = area.key.toLowerCase();
    if (keys.has(key) || names.has(name)) return unavailable;
    keys.add(key);
    names.add(name);
    choices.push({ key: area.key, name: area.name, state: 'CO' });
  }

  const reviewed = reviewedPortrait && typeof reviewedPortrait === 'object' &&
    Reflect.ownKeys(reviewedPortrait).length === 3 &&
    Object.getOwnPropertyDescriptor(reviewedPortrait, 'verified')?.value === true &&
    Object.getOwnPropertyDescriptor(reviewedPortrait, 'alias')?.value === agent.alias
    ? reviewedPaths.find(path => path === Object.getOwnPropertyDescriptor(reviewedPortrait, 'path')?.value)
    : undefined;
  const showPhoto = !reviewedPortrait && !!temporaryPortrait && typeof temporaryPortrait === 'object' &&
    Reflect.ownKeys(temporaryPortrait).length === 3 &&
    Object.getOwnPropertyDescriptor(temporaryPortrait, 'verified')?.value === true &&
    Object.getOwnPropertyDescriptor(temporaryPortrait, 'alias')?.value === agent.alias &&
    Object.getOwnPropertyDescriptor(temporaryPortrait, 'path')?.value === websitePhoto;
  const photo = reviewed ?? (showPhoto ? websitePhoto : undefined);
  return <Review key={JSON.stringify([agent.alias, agent.displayName, choices, photo, intakeMode])}
    agent={agent} areas={choices} photo={photo} intakeMode={intakeMode} />;
}

function Review({ agent, areas, photo, intakeMode }: ColoradoReviewProps & { photo?: string }) {
  const [selected, select] = useState('');
  const area = areas.find(item => item.key === selected);
  return (
    <section aria-label="Colorado agent review" style={{
      boxSizing: 'border-box', width: '100%', maxWidth: intakeMode === 'synthetic' ? '68rem' : '42rem', margin: '1.5rem auto',
      padding: 'clamp(1rem, 4vw, 2rem)', border: '1px solid #ccd8e3', borderRadius: 18,
      background: '#fff', color: '#132f49', fontFamily: 'system-ui, sans-serif', lineHeight: 1.5,
      overflowWrap: 'anywhere', boxShadow: '0 8px 28px rgba(16, 48, 80, 0.07)',
    }}>
      <header style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '1rem', marginBottom: '1.25rem' }}>
        {photo && (
          // Keep the approved local path intact without an image optimization request.
          // eslint-disable-next-line @next/next/no-img-element
          <img src={photo} alt={agent.displayName} width={96} height={96}
            style={{ borderRadius: photo === websitePhoto ? '50%' : 0, objectFit: photo === websitePhoto ? 'cover' : 'contain', maxWidth: '100%' }} />
        )}
        <div style={{ flex: '1 1 14rem', minWidth: 0 }}>
          <p style={{ ...label, margin: 0 }}>Colorado · Agent review</p>
          <h2 style={{ margin: '0.25rem 0', fontSize: 'clamp(1.4rem, 5vw, 2rem)' }}>{agent.displayName}</h2>
          <p style={{ margin: 0, color: '#75500b' }}>
            {photo === websitePhoto ? 'Website photo · HubSpot verification pending'
              : photo ? 'Reviewed HubSpot photo' : 'Photo verification pending'}
          </p>
        </div>
      </header>
      <div data-colorado-review="">
        <style>{`
          [data-colorado-review] { container-type:inline-size }
          [data-colorado-review] [data-review-grid] { display:grid; align-items:start; gap:1rem; margin-top:1rem }
          @container (min-width: 35rem) {
            [data-colorado-review] [data-review-grid=synthetic] { grid-template-columns:minmax(11rem, .85fr) minmax(0, 2fr) }
          }
          [data-colorado-review] fieldset { min-width:0; border:0; padding:0; margin:0 }
          [data-colorado-review] legend { padding:0; font-weight:700; margin-bottom:.6rem }
          [data-colorado-review] button { box-sizing:border-box; max-width:100%; min-height:44px;
            font:inherit; border:1px solid #42627e; border-radius:9px; background:white; color:#163652;
            padding:.6rem .85rem; margin:.25rem .4rem .25rem 0; cursor:pointer; overflow-wrap:anywhere }
          [data-colorado-review] button[aria-pressed=true] { background:#163652; color:white }
          [data-colorado-review] :focus-visible { outline:3px solid #2472b0; outline-offset:3px }
        `}</style>
        <fieldset>
          <legend>Choose a service area</legend>
          {areas.map(item => (
            <button key={item.key} type="button" aria-pressed={selected === item.key}
              onClick={() => select(item.key)}>{item.name}, {item.state}</button>
          ))}
        </fieldset>
        {area && <div style={{ marginTop: '1rem' }}>
          <AreaAgentChooser key={area.key} area={area} contextKey={area.key}
            choices={[{ alias: agent.alias, displayName: agent.displayName, area }]}
            renderIntake={() => (
              <div data-review-grid={intakeMode ?? 'summary'}>
                <dl aria-label="Your selection" aria-live="polite" style={{
                  display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 13rem), 1fr))',
                  gap: '1rem', background: '#eef5fa', padding: '1rem', borderRadius: 12, margin: 0,
                }}>
                  <div><dt style={label}>Selected agent</dt><dd style={value}>{agent.displayName}</dd></div>
                  <div><dt style={label}>Service area</dt><dd style={value}>{area.name}, {area.state}</dd></div>
                </dl>
                {intakeMode === 'synthetic' && <ColoradoIntakePreview />}
              </div>
            )} />
        </div>}
      </div>
      <footer style={{ marginTop: '1.25rem', paddingTop: '1rem', borderTop: '1px solid #dce5ed' }}>
        <strong>Submission unavailable</strong>
        <p style={{ margin: '0.25rem 0 0', color: '#43576b' }}>You can review your selection here. Nothing will be sent.</p>
      </footer>
    </section>
  );
}
