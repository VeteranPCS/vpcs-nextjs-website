import 'server-only';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { headers } from 'next/headers';
import { z } from 'zod';
import { ProtectedAgentSelection, type OperatorPin } from '@/components/ContactAgents/ProtectedAgentSelection';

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
      return { projection: expected.projection, bytes, capture: evidence.capture, authorized };
    } catch {
      return null;
    }
  }

  return {
    async page() {
      const admitted = await admit();
      if (!admitted) return <p role="status">Referral unavailable. Submission disabled.</p>;
      const { projection, capture, authorized } = admitted;
      const runtime = capture && { review: capture.review, readPin: () => {
        const pin = capture.readPin();
        return authorized() ? pin : null;
      } };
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
