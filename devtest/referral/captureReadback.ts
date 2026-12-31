import 'server-only';
import { z } from 'zod';
import { exactObservation } from '@/lib/hubspot/intakeReadback';

// Same Contact fields as nativeFormTransport. These are v1 original answers,
// not the current Contact or the website's internal submission_attempt_id.
const fields = [
  'firstname', 'lastname', 'email', 'mobilephone', 'vpcs_current_base',
  'vpcs_destination_state', 'vpcs_destination_base', 'vpcs_customer_intake_bucket',
  'vpcs_how_heard', 'vpcs_how_heard_details', 'vpcs_additional_comments', 'synthetic_join',
] as const;
const instant = z.number().int().positive();
const conversion = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/);
const marker = z.string().regex(/^[a-f0-9]{32}$/);
const answer = z.strictObject({ name: z.string().min(1), value: z.string() });
const original = z.strictObject({
  conversionId: conversion, submittedAt: instant, pageUrl: z.string(), values: z.array(answer),
});
// The isolated native form returns a null page URL with Contact-typed values.
// Keep the two complete response formats separate, including on prior rows.
const contactAnswer = answer.extend({ name: z.enum(fields), objectTypeId: z.literal('0-1') });
const contactOriginal = original.extend({
  pageUrl: z.null(),
  values: z.array(contactAnswer).length(fields.length).refine(values =>
    new Set(values.map(item => item.name)).size === fields.length &&
    marker.safeParse(values.find(item => item.name === 'synthetic_join')?.value).success),
});
const evidence = z.strictObject({
  source: z.literal('independent-server'), coverage: z.literal('complete'),
  fromMs: instant, throughMs: instant, submissionId: conversion.optional(),
  expected: z.array(answer).length(fields.length),
  results: z.union([z.array(original).min(1).max(20 * 50), z.array(contactOriginal).min(1).max(20 * 50)]),
});

export type CaptureReadback = z.input<typeof evidence>;
type Result = Readonly<{ status: 'verified'; conversionId: string } | { status: 'hold' }>;
const hold = Object.freeze({ status: 'hold' } as const);

/** Compare one isolated capture only. The caller must independently authenticate
 * the form, its revision, the complete original pages and the retained dispatch
 * fields/window. An optional submissionId must be in the conversionId namespace.
 * A match grants no Contact/Deal admission, further submission or retry. */
export function verifyCaptureReadback(input: unknown): Result {
  try {
    if (!exactObservation(input, input)) return hold;
    const parsed = evidence.parse(input);
    if (!exactObservation(input, parsed)) return hold;
    const { fromMs, throughMs, expected, results, submissionId } = parsed;
    const answers = new Map(expected.map(({ name, value }) => [name, value]));
    if (fromMs > throughMs || !fields.every(name => answers.has(name))) return hold;
    const reference = marker.parse(answers.get('synthetic_join'));
    const seen = new Set<string>();
    let key: string | undefined;

    for (const { conversionId, submittedAt, values } of results) {
      if (seen.has(conversionId) || submittedAt > throughMs) return hold;
      seen.add(conversionId);
      if (submittedAt < fromMs) {
        // A stale use of this exact reference also disqualifies a fresh result.
        if (values.some(({ name, value }) => name === 'synthetic_join' && value === reference)) return hold;
        continue;
      }
      // This form window is exclusive. Even a second, differently tagged
      // submission is an unexplained effect. Never pick the first or latest.
      if (key || (submissionId !== undefined && conversionId !== submissionId) ||
          expected.some(({ value }) => value === conversionId) || values.length !== fields.length) return hold;
      for (const { name, value } of values) {
        if (answers.get(name) !== value || !answers.delete(name)) return hold;
      }
      if (answers.size) return hold;
      key = conversionId;
    }
    return key ? Object.freeze({ status: 'verified', conversionId: key }) : hold;
  } catch {
    // Do not return parsing errors, original answers or the reference.
    return hold;
  }
}
