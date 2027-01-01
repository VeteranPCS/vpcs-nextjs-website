import 'server-only';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { location as websiteLocation } from '@/lib/hubspot/websiteAgentFields';
import { ColoradoReview, type ColoradoReviewProps } from './ColoradoReview';
import { OperatorAreaSelection } from './OperatorAreaSelection';
import type { SyntheticAgentReview } from './SelectedAgentCapture';

const slug = z.string().max(90).regex(/^[a-z]+(?:-[a-z]+)*$/);
const key = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/);
const label = z.string().max(96).regex(/^[\p{L} .,'’&()-]+$/u)
  .refine(name => name === name.trim() && /\p{L}/u.test(name));
const publicDisplay = z.strictObject({
  intakeMode: z.literal('synthetic').optional(),
  temporaryPortrait: z.strictObject({
    alias: slug, verified: z.literal(true), path: z.literal('/directory/approved-portrait.webp'),
  }).optional(),
  agent: z.strictObject({ alias: slug, displayName: label }),
  areas: z.array(z.strictObject({ key: slug, name: label, state: z.literal('CO') })).length(3),
  reviewedPortrait: z.strictObject({
    alias: slug, verified: z.literal(true),
    path: z.enum(['/directory/reviewed-portrait.webp', '/directory/reviewed-portrait.jpg', '/directory/reviewed-portrait.png']),
  }).optional(),
}).refine(({ agent, areas, reviewedPortrait, temporaryPortrait }) =>
  !(reviewedPortrait && temporaryPortrait) &&
  (!reviewedPortrait || reviewedPortrait.alias === agent.alias) &&
  (!temporaryPortrait || temporaryPortrait.alias === agent.alias) &&
  new Set(areas.map(area => area.key)).size === areas.length &&
  new Set(areas.map(area => area.name.normalize('NFKC').replace(/\s+/g, ' ').toLowerCase())).size === areas.length);

const location = z.string().min(1).refine(value => value === value.trim()).pipe(websiteLocation);
const reviewedAnswers = z.strictObject({
  synthetic: z.literal(true), attempt: z.uuidv4().lowercase(), href: z.string(),
  display: z.strictObject({ alias: slug, displayName: label, state: z.literal('CO'),
    areaName: z.literal('Boulder'), areaKey: slug, requestKey: key, contextKey: key }),
  answers: z.strictObject({
    firstName: z.string().min(1), lastName: z.string().min(1), email: z.email().max(200).lowercase(), phone: z.string(),
    currentBase: location, destinationBase: location, state: z.literal('CO'),
    howDidYouHear: z.string(), tellusMore: z.string(), additionalComments: z.string(),
  }),
});

export type OperatorPin = Readonly<{
  hostedGate: 'approved-dev-test';
  operatorVerified: true;
  wire: 'reserved-requestRef-verified';
  attempt: string;
  projection: Pick<ColoradoReviewProps, 'agent' | 'areas' | 'reviewedPortrait'>;
  review: SyntheticAgentReview;
}>;

type Props = {
  projection: ColoradoReviewProps;
  runtime?: { review: SyntheticAgentReview; readPin: () => OperatorPin | null };
};

/** Server page only. readPin independently checks the current operator, target, wire,
 * approval and unused attempt. Both POST handlers must repeat admission at use time. */
export function ProtectedAgentSelection({ projection, runtime }: Props) {
  const parsed = publicDisplay.safeParse(projection);
  if (!parsed.success) return <p role="status">Agent selection is unavailable. Submission unavailable.</p>;
  const { agent, areas, reviewedPortrait, temporaryPortrait } = parsed.data;
  const review = verifiedSelection(parsed.data, runtime);
  if (!review || !reviewedPortrait) {
    return <ColoradoReview agent={agent} areas={areas} reviewedPortrait={reviewedPortrait}
      temporaryPortrait={temporaryPortrait} intakeMode="synthetic" />;
  }
  return <OperatorAreaSelection key={review.attempt} agent={agent} areas={areas}
    photo={reviewedPortrait.path} review={review} />;
}

function verifiedSelection({ agent, areas, reviewedPortrait }: z.output<typeof publicDisplay>, runtime: Props['runtime']) {
  if (!runtime || !reviewedPortrait) return null;
  try {
    const parsed = reviewedAnswers.safeParse(runtime.review);
    if (!parsed.success) return null;
    const review = parsed.data;
    const { display, attempt } = review;
    if (display.alias !== agent.alias || display.displayName !== agent.displayName ||
        !areas.some(area => area.name === display.areaName && area.key === display.areaKey) ||
        review.href !== '/contact-agent?form=agent&agent=' + agent.alias + '&state=colorado&area=boulder' ||
        !isDeepStrictEqual(runtime.readPin(), {
          hostedGate: 'approved-dev-test', operatorVerified: true, wire: 'reserved-requestRef-verified',
          attempt, projection: { agent, areas, reviewedPortrait }, review,
        })) return null;
    return review;
  } catch {
    return null;
  }
}

/** Expose the website choice only. The approved answers and operator proof stay server-side. */
export function verifiedWebsiteCard({ projection, runtime }: Props) {
  const parsed = publicDisplay.safeParse(projection);
  if (!parsed.success) return null;
  const review = verifiedSelection(parsed.data, runtime);
  if (!review || review.display.areaKey !== 'boulder' ||
      review.display.state !== 'CO' || review.display.areaName !== 'Boulder') return null;
  const { href, display, attempt } = review;
  // The retained capture and the Deal continuation compare the original wire bytes.
  const { requestKey, contextKey, alias, displayName, state, areaKey, areaName } = display;
  return { href, display: { requestKey, contextKey, alias, displayName, state, areaKey, areaName }, attempt };
}
