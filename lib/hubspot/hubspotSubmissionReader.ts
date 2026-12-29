import 'server-only';
import { z } from 'zod';
import { regionalOwner } from './agentForm';
import { exactObservation } from './intakeReadback';
import type { NativeSubmissionReader } from './nativeSubmission';

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/);
const target = z.strictObject({ environment: z.literal('dev-test'), account: id, form: id, revision: id });
const timestamp = z.number().int().positive();
const scope = z.strictObject({
    target, requestId: id, fromMs: timestamp, throughMs: timestamp, maxPages: z.number().int().min(1).max(20),
}).refine(value => value.fromMs <= value.throughMs);
const conversion = z.string().min(1).max(256).regex(/^[^\s\p{Cc}\p{Cf}\p{Cs}\p{Default_Ignorable_Code_Point}]+$/u);
const pair = z.strictObject({ requestId: id, conversionId: conversion });
const admission = z.strictObject({
    source: z.literal('independent-server'), status: z.literal('accepted'), target,
    coverage: z.literal('complete'), byRequest: z.tuple([pair]), byConversion: z.tuple([pair]),
    originalSelection: z.string(), optIn: z.boolean().nullable(),
});

// The target and requested cursor are transport evidence, outside the v1 response.
const page = z.strictObject({
    target, after: z.string().nullable(),
    body: z.strictObject({
        results: z.array(z.strictObject({
            conversionId: conversion, submittedAt: timestamp, pageUrl: z.string(),
            values: z.array(z.strictObject({ name: z.string().min(1), value: z.string() })),
        })),
        paging: z.strictObject({ next: z.strictObject({
            after: z.string().regex(/^[A-Za-z0-9_+=.~-]{1,512}$/), link: z.string().optional(),
        }) }).optional(),
    }),
});

export type HubSpotSubmissionScope = z.input<typeof scope>;

/** Server-only dependencies. Bind the isolated form and its revision independently
 * for the entire closed window. The admission store must cover both directions
 * at that cutoff. It cannot derive the pair from the form answers or callback.
 */
export interface HubSpotSubmissionSource {
    readonly boundTarget: HubSpotSubmissionScope['target'];
    readonly isolated: true;
    readAdmission(key: Readonly<z.input<typeof pair>>): Promise<unknown>;
    readPage(after: string | null): Promise<unknown>;
}

// Validate ordinary data before invoking parsers and reject dropped keys, including
// properties on arrays. Keep raw answer pairs separate until the strict planner.
function parse<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
    if (!exactObservation(value, value)) throw new Error();
    const parsed = schema.parse(value);
    if (!exactObservation(value, parsed)) throw new Error();
    return parsed;
}

function selectedColorado(original: string, expected: HubSpotSubmissionScope) {
    const selection = JSON.parse(original);
    const owner = regionalOwner.parse(selection.regionalOwner);
    return JSON.stringify(selection) === original && selection.verified === true &&
        selection.requestId === expected.requestId && selection.state === 'CO' &&
        owner.requestId === expected.requestId && owner.account === expected.target.account &&
        exactObservation(selection.identity, expected.target) &&
        id.safeParse(selection.binding?.contact).success && id.safeParse(selection.transaction?.areaId).success;
}

/** No HTTP, authorization, enrollment or Deal creation. Consume only through
 * readNativeSubmission, which checks the raw fields, consent, original selection,
 * current eligibility and Customer against independent retained evidence.
 */
export function createHubSpotSubmissionReader(
    trusted: HubSpotSubmissionScope, source: HubSpotSubmissionSource,
): NativeSubmissionReader {
    const pinned = exactObservation(trusted, trusted) ? scope.safeParse(trusted) : null;
    return {
        async readOriginal(lookup, purpose) {
            try {
                if (!pinned?.success || !exactObservation(lookup, lookup)) throw new Error();
                const expected = pinned.data;
                const { requestId, target, fromMs, throughMs, maxPages } = expected;
                const submissionKey = conversion.parse(lookup.submissionKey);
                const key = Object.freeze({ requestId, conversionId: submissionKey });
                const current = () => source.isolated === true && exactObservation(source.boundTarget, target) &&
                    exactObservation(trusted, expected) && exactObservation(lookup, { target, requestId, submissionKey });
                if (!current()) throw new Error();
                const evidence = await source.readAdmission(key);
                const accepted = parse(admission, evidence);
                if (!current() || !exactObservation(accepted.target, target) ||
                    !exactObservation(accepted.byRequest[0], key) || !exactObservation(accepted.byConversion[0], key) ||
                    !selectedColorado(accepted.originalSelection, expected)) throw new Error();

                const cursors = new Set<string>();
                const seen = new Set<string>();
                let after: string | null = null;
                let match: { submittedAt: number; entries: [string, string][] } | undefined;
                for (let count = 0; count < maxPages; count++) {
                    const result: z.output<typeof page> = parse(page, await source.readPage(after));
                    if (!current() || !exactObservation(evidence, accepted) ||
                        !exactObservation(result.target, target) || result.after !== after) throw new Error();

                    for (const row of result.body.results) {
                        if (seen.has(row.conversionId)) throw new Error();
                        seen.add(row.conversionId);
                        if (row.conversionId !== submissionKey) continue;
                        if (row.submittedAt < fromMs || row.submittedAt > throughMs) throw new Error();
                        match = { submittedAt: row.submittedAt, entries: row.values.map(({ name, value }) => [name, value]) };
                    }
                    // Always finish paging. The first match does not prove uniqueness.
                    const next: string | undefined = result.body.paging?.next.after;
                    if (!next) {
                        if (!match) throw new Error();
                        return {
                            source: 'native-submission', coverage: 'complete',
                            matches: [{ requestId, target: { ...target }, submissionKey, status: 'accepted',
                                originalSelection: accepted.originalSelection, optIn: accepted.optIn, entries: match.entries,
                                ...(purpose === 'agent-review' && { submittedAt: match.submittedAt }) }],
                        };
                    }
                    if (cursors.has(next)) throw new Error();
                    cursors.add(next);
                    after = next; // Never dereference paging links or pageUrl.
                }
            } catch {
                // Neither provider messages nor validation details may carry answers into logs.
            }
            throw new Error('Original submission unavailable');
        },
    };
}
