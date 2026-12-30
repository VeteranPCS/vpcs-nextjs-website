import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { ColoradoReview } from '@/components/ContactAgents/ColoradoReview';

// Standalone static export. A deployment may contain only a separately verified
// public display projection. No CRM keys, credentials, answers or submission URL.
const display = z.string().trim().min(1).max(96).regex(/^[\p{L} .,'’&()-]+$/u);
const slug = z.string().max(90).regex(/^[a-z]+(?:-[a-z]+)*$/);
const projection = z.strictObject({
  agent: z.strictObject({ alias: slug, displayName: display }),
  areas: z.array(z.strictObject({ key: slug, name: display, state: z.literal('CO') })).length(3),
});

export default function Page() {
  const source = process.env.VPCS_DEV_TEST_PUBLIC_DIRECTORY;
  if (!source || process.env.VPCS_SELECTION_EXPORT !== 'verified') throw new Error('Missing approved directory');
  const parsed = projection.safeParse(JSON.parse(source));
  if (!parsed.success || new Set(parsed.data.areas.map(area => area.key)).size !== 3) {
    throw new Error('Invalid directory projection');
  }
  // The protected export builder checks the approved repository bytes and
  // agent crosswalk before supplying this optional, single-use display alias.
  const protectedBuild = process.env.VPCS_PROTECTED_EXPORT === 'hubspot-dev-test';
  const preview = process.env.VPCS_DEV_TEST_INTAKE === 'synthetic';
  if (preview && !protectedBuild) throw new Error('Protected export required');
  const temporaryAlias = process.env.VPCS_PROTECTED_PORTRAIT_ALIAS;
  const temporaryPortrait = temporaryAlias && temporaryAlias === parsed.data.agent.alias
    && process.env.VPCS_PROTECTED_EXPORT === 'hubspot-dev-test'
    ? { alias: temporaryAlias, path: '/directory/approved-portrait.webp', verified: true } as const
    : undefined;
  // Only the isolated assembler receives the independently verified Contact
  // binding. Check the actual staged bytes here and expose display props only.
  const reviewedAlias = process.env.VPCS_REVIEWED_PORTRAIT_ALIAS;
  const digest = process.env.VPCS_REVIEWED_PORTRAIT_SHA256;
  const reviewedPath = '/directory/reviewed-portrait.webp' as const;
  if (reviewedAlias !== undefined || digest !== undefined) {
    if (!protectedBuild || temporaryAlias !== undefined || !reviewedAlias ||
        reviewedAlias !== parsed.data.agent.alias || !digest || !/^[a-f0-9]{64}$/.test(digest) ||
        createHash('sha256').update(readFileSync('public' + reviewedPath)).digest('hex') !== digest) {
      throw new Error('Reviewed portrait mismatch');
    }
  }
  const reviewedPortrait = reviewedAlias
    ? { alias: reviewedAlias, path: reviewedPath, verified: true } as const
    : undefined;
  return (
    <>
      <h1 style={{ fontSize: 'clamp(1.65rem, 5vw, 2.4rem)', lineHeight: 1.15, marginBottom: '0.5rem' }}>
        Find an agent in Colorado
      </h1>
      <p style={{ color: '#455d71', marginTop: 0, lineHeight: 1.55 }}>
        Choose a service area, then select an agent to review your choice.
        {preview && ' Use fictional details only. This preview cannot submit a referral.'}
      </p>
      <ColoradoReview {...parsed.data} temporaryPortrait={temporaryPortrait} reviewedPortrait={reviewedPortrait}
        intakeMode={preview ? 'synthetic' : undefined} />
    </>
  );
}
