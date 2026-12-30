import 'server-only';
import { z } from 'zod';
import type { ColoradoReviewProps } from '@/components/ContactAgents/ColoradoReview';
import { exactObservation } from './intakeReadback';
import { exposesKey } from './exposesKey';
import { retainedColoradoAsset, type RetainedPortraitInput } from './retainedColoradoAsset';
import { prepareOptimizedPortrait } from './optimizedPortrait';

type Preparation = Parameters<typeof prepareOptimizedPortrait>;
type Current = Preparation[0]['current'];

// Independently observed, normalized Contact property. Never infer it from Files metadata.
export type ColoradoContactPhoto = Pick<Current, 'directory' | 'contact' | 'canonicalKey' | 'alias' | 'role'> & {
  reference: string;
  displayName: string;
  verified: true;
  current: true;
  active: true;
  eligible: true;
  administrative: false;
  archived: false;
};

// Same display-only boundary as devtest/selection/app/page.tsx. Coverage is approved upstream.
const label = z.string().min(1).max(96).regex(/^[\p{L} .,'’&()-]+$/u)
  .refine(text => text === text.trim() && /\p{L}/u.test(text));
const slug = z.string().max(90).regex(/^[a-z]+(?:-[a-z]+)*$/);
const display = z.strictObject({
  agent: z.strictObject({ alias: slug, displayName: label }),
  areas: z.array(z.strictObject({ key: slug, name: label, state: z.literal('CO') })).length(3),
});

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('Unverified Colorado portrait export');
}

/** Server assembly only. The protected builder stages the bytes, then supplies its
 * independent readback. Only the returned component props belong in the export. */
export async function prepareColoradoPortraitExport(
  scope: 'hubspot-dev-test',
  projection: Pick<ColoradoReviewProps, 'agent' | 'areas'>,
  observed: ColoradoContactPhoto,
  input: Preparation[0],
  transport: Preparation[1],
) {
  return assemble(scope, projection, observed, input, () => prepareOptimizedPortrait(input, transport));
}

/** Already acquired sandbox evidence only. This entry point has no transport. */
export async function prepareRetainedColoradoPortraitExport(
  scope: 'hubspot-dev-test',
  projection: Pick<ColoradoReviewProps, 'agent' | 'areas'>,
  observed: ColoradoContactPhoto,
  input: RetainedPortraitInput,
) {
  return assemble(scope, projection, observed, input, () => retainedColoradoAsset(input, projection));
}

async function assemble(
  scope: 'hubspot-dev-test',
  projection: Pick<ColoradoReviewProps, 'agent' | 'areas'>,
  observed: ColoradoContactPhoto,
  input: Preparation[0],
  prepare: () => ReturnType<typeof prepareOptimizedPortrait>,
) {
  check(scope === 'hubspot-dev-test' && exactObservation(projection, projection));
  const parsed = display.safeParse(projection);
  check(parsed.success);
  const { agent, areas } = parsed.data;
  check(new Set(areas.map(area => area.key)).size === 3 &&
    new Set(areas.map(area => area.name.normalize('NFKC').replace(/\s+/g, ' ').toLowerCase())).size === 3);

  const field = Object.getOwnPropertyDescriptor(input, 'current');
  check(field?.enumerable && 'value' in field && exactObservation(field.value, field.value));
  const current: Current = structuredClone(field.value);
  const { directory, contact, canonicalKey, role, alias, id, revision } = current;
  const expected = { directory, contact, canonicalKey, role, alias, reference: id, displayName: agent.displayName,
    verified: true, current: true, active: true, eligible: true, administrative: false, archived: false };
  const privateKeys = new Set([contact, canonicalKey, id, directory.portalId, directory.targetVersion, revision]
    .map(key => key.toLowerCase()));
  check(agent.alias === alias && [alias, agent.displayName, ...areas.flatMap(area => [area.key, area.name])]
    .every(text => !exposesKey(text, privateKeys)));

  let held = false;
  function recheck() {
    if (!exactObservation(observed, expected) || !exactObservation(projection, parsed.data) ||
        !exactObservation(Object.getOwnPropertyDescriptor(input, 'current')?.value, current)) held = true;
    check(!held);
  }
  recheck();
  const asset = await prepare();
  recheck();
  return Object.freeze({
    path: asset.path,
    bytesForStaging() {
      recheck();
      return asset.bytesForStaging();
    },
    confirmStaged(path: string, bytes: Buffer): ColoradoReviewProps {
      recheck();
      const reviewedPortrait = asset.confirmStaged(path, bytes);
      check(reviewedPortrait.alias === agent.alias);
      return Object.freeze({ agent: Object.freeze(agent), areas: Object.freeze(areas.map(area => Object.freeze(area))),
        reviewedPortrait });
    },
  });
}
