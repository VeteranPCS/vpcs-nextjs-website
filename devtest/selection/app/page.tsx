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
  const temporaryAlias = process.env.VPCS_PROTECTED_PORTRAIT_ALIAS;
  const temporaryPortrait = temporaryAlias && temporaryAlias === parsed.data.agent.alias
    && process.env.VPCS_PROTECTED_EXPORT === 'hubspot-dev-test'
    ? { alias: temporaryAlias, path: '/directory/approved-portrait.webp', verified: true } as const
    : undefined;
  return (
    <>
      <h1 style={{ fontSize: 'clamp(1.65rem, 5vw, 2.4rem)', lineHeight: 1.15, marginBottom: '0.5rem' }}>
        Find an agent in Colorado
      </h1>
      <p style={{ color: '#455d71', marginTop: 0, lineHeight: 1.55 }}>
        Choose the area where you need help, then select an agent to review your choice.
      </p>
      <ColoradoReview {...parsed.data} temporaryPortrait={temporaryPortrait} />
    </>
  );
}
