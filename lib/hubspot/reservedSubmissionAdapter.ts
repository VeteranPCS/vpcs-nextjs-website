import 'server-only';
import { createHubSpotSubmissionReader, type HubSpotSubmissionSource } from './hubspotSubmissionReader';
import { exactObservation } from './intakeReadback';
import type { NativeSubmissionReader } from './nativeSubmission';
import { lookupReservedSubmission } from './reservedSubmissionLookup';

type Discovery = Parameters<typeof lookupReservedSubmission>;

/** Explicit synthetic selected-agent path only. Discovery checks the marker,
 * the existing reader checks independent admission, and the strict consumer
 * still compares the complete business submission to its retained original. */
export function createReservedSubmissionReader(
    trusted: Discovery[0], retained: Discovery[1], source: Discovery[2] & HubSpotSubmissionSource,
): NativeSubmissionReader {
    const inputs = { trusted, retained };
    const pinned = exactObservation(inputs, inputs) ? structuredClone(inputs) : null;
    return {
        async readOriginal(lookup, purpose) {
            try {
                if (!pinned || purpose !== undefined || !exactObservation(inputs, pinned) ||
                    !exactObservation(lookup, lookup)) throw new Error();
                const { field, ...scope } = pinned.trusted;
                const { requestId, target, fromMs, throughMs } = scope;
                const key = structuredClone(lookup);
                const pages = new Map<string | null, { raw: unknown; copy: unknown }>();
                const current = () => exactObservation(inputs, pinned) && exactObservation(lookup, key) &&
                    source.isolated === true && exactObservation(source.boundTarget, target) &&
                    exactObservation(source.coverage, { coverage: 'complete', target, fromMs, throughMs }) &&
                    Array.from(pages.values()).every(({ raw, copy }) => exactObservation(raw, copy));

                // Validate the same unmodified GET pages twice without refetching them.
                const pair = await lookupReservedSubmission(trusted, retained, {
                    get isolated() { return source.isolated; },
                    get boundTarget() { return source.boundTarget; },
                    get coverage() { return source.coverage; },
                    async readPage(after) {
                        const raw = await source.readPage(after);
                        if (!current() || !exactObservation(raw, raw)) throw new Error();
                        pages.set(after, { raw, copy: structuredClone(raw) });
                        return raw;
                    },
                });
                if (pair === 'hold' || !current() ||
                    !exactObservation(key, { requestId, target, submissionKey: pair.conversionId })) throw new Error();

                const reader = createHubSpotSubmissionReader(scope, {
                    get isolated() { return source.isolated; },
                    get boundTarget() { return source.boundTarget; },
                    readAdmission: candidate => source.readAdmission(candidate),
                    async readPage(after) {
                        if (!current()) throw new Error();
                        return pages.get(after)?.copy;
                    },
                });
                const result = await reader.readOriginal(key);
                const [row] = result.matches;
                if (!current() || result.matches.length !== 1 || !row || row.requestId !== pair.requestId ||
                    row.submissionKey !== pair.conversionId) throw new Error();
                const markers = row.entries.filter(([name]) => name === field);
                if (!exactObservation(markers, [[field, pinned.retained.reference]])) throw new Error();
                const entries = row.entries.filter(([name]) => name !== field);
                return { ...result, matches: [{ ...row, entries }] };
            } catch {
                throw new Error('Reserved submission unavailable');
            }
        },
    };
}
