import 'server-only';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { headers } from 'next/headers';
import { z } from 'zod';
import { ProtectedAgentSelection, verifiedWebsiteCard, type OperatorPin } from '@/components/ContactAgents/ProtectedAgentSelection';

import { WebsiteBoulderPage } from './WebsiteBoulderPage';

const slug = z.string().max(90).regex(/^[a-z]+(?:-[a-z]+)*$/);
const name = z.string().max(96).regex(/^[\p{L} .,'’&()-]+$/u)
  .refine(value => value === value.trim() && /\p{L}/u.test(value));
const approval = z.strictObject({
  environment: z.literal('dev-test'),
  origin: z.url({ protocol: /^https$/ }).refine(value => new URL(value).origin === value),
  deployment: z.string().trim().min(1).max(128),
  expiresAtMs: z.number().int().positive(),
  portraitSha256: z.string().regex(/^[a-f0-9]{64}$/),
  projection: z.strictObject({
    agent: z.strictObject({ alias: slug, displayName: name }),
    areas: z.array(z.strictObject({ key: slug, name, state: z.literal('CO') })).length(3),
    reviewedPortrait: z.strictObject({
      alias: slug, verified: z.literal(true), path: z.literal('/directory/reviewed-portrait.webp'),
    }),
  }).refine(({ agent, areas, reviewedPortrait }) => agent.alias === reviewedPortrait.alias &&
    new Set(areas.map(area => area.key)).size === areas.length &&
    new Set(areas.map(area => area.name.normalize('NFKC').replace(/\s+/g, ' ').toLowerCase())).size === areas.length),
});

export type ReferralApproval = z.input<typeof approval>;

// Request-local only. The independently approved projection comes from confirmStaged.
// observe must authenticate this operator and check protection on the actual deployment.
// Neither Host nor a browser flag is proof. readPin separately authorizes capture.
export type ReferralSource = () => Promise<Readonly<{
  expected: ReferralApproval;
  observe: () => ReferralApproval & { protected: true; operatorVerified: true } | null;
  readStagedWebp: () => Buffer;
  website?: 'selected-agent';
  capture?: { review: OperatorPin['review']; readPin: () => OperatorPin | null };
}> | null>;

export function createReferral(source?: ReferralSource) {
  async function admit() {
    if (!source) return null;
    try {
      const host = (await headers()).get('host');
      const evidence = await source();
      if (!evidence) return null;
      const expected = approval.parse(evidence.expected);
      const authorized = () => host === new URL(expected.origin).host &&
        isDeepStrictEqual(evidence.expected, expected) &&
        isDeepStrictEqual(evidence.observe(), { ...expected, protected: true, operatorVerified: true }) &&
        Date.now() < expected.expiresAtMs;
      if (!authorized()) return null;
      const staged = evidence.readStagedWebp();
      if (!Buffer.isBuffer(staged) || !staged.length) return null;
      const bytes = new Uint8Array(staged);
      if (createHash('sha256').update(bytes).digest('hex') !== expected.portraitSha256 || !authorized()) return null;
      return { projection: expected.projection, bytes, capture: evidence.capture, website: evidence.website, authorized };
    } catch {
      return null;
    }
  }

  return {
    async colorado() {
      const admitted = await admit();
      if (!admitted || admitted.website !== 'selected-agent') return <p role="status">Directory unavailable.</p>;
      const card = verifiedWebsiteCard({ projection: admitted.projection, runtime: admitted.capture });
      if (!card || !admitted.authorized()) return <p role="status">Directory unavailable.</p>;
      return (
        <main style={{ maxWidth: '38rem', margin: '2rem auto', padding: '1.25rem' }}>
          <strong>VeteranPCS · Protected preview</strong>
          <h1>Find an agent in Colorado</h1>
          <h2>{card.display.areaName}, CO</h2>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img alt={card.display.displayName} width="152" height="152"
            src={admitted.projection.reviewedPortrait.path} style={{ borderRadius: '50%' }} />
          <h3>{card.display.displayName}</h3>
          <p>Use the fictional details provided for this test.</p>
          <a href={card.href} style={{ display: 'inline-block', padding: '1rem', borderRadius: '0.6rem',
            background: '#a91f23', color: 'white' }}>Contact {card.display.displayName}</a>
        </main>
      );
    },
    async page() {
      const admitted = await admit();
      if (!admitted) return <p role="status">Referral unavailable. Submission disabled.</p>;
      const { projection, capture, authorized } = admitted;
      const runtime = capture && { review: capture.review, readPin: () => {
        const pin = capture.readPin();
        return authorized() ? pin : null;
      } };
      if (admitted.website === 'selected-agent') {
        const card = verifiedWebsiteCard({ projection, runtime });
        return card && authorized() ? <WebsiteBoulderPage card={card} />
          : <p role="status">Referral unavailable. Submission disabled.</p>;
      }
      return (
        <>
          <h1>Find an agent in Colorado</h1>
          <p>Choose a service area, then select an agent. Use fictional details only.</p>
          <ProtectedAgentSelection projection={projection} runtime={runtime} />
        </>
      );
    },
    async portrait() {
      const admitted = await admit();
      const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
        'Cross-Origin-Resource-Policy': 'same-origin' };
      return admitted
        ? new Response(admitted.bytes, { headers: { ...headers, 'Content-Type': 'image/webp' } })
        : new Response(null, { status: 404, headers });
    },
  };
}
