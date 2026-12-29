import 'server-only';
import { exactObservation } from './intakeReadback';
import type { HubSpotSubmissionSource } from './hubspotSubmissionReader';

type Target = HubSpotSubmissionSource['boundTarget'];
type Options = Readonly<{ method: 'GET'; redirect: 'error'; cache: 'no-store' }>;

/** Independently verify isolation and pin the account, form and revision for
 * the closed window. Target is private transport evidence, never a URL parameter
 * or a claim derived from the v1 payload. No ambient fetch or credential access.
 */
export interface SubmissionPageGet {
    readonly isolated: true;
    readonly boundTarget: Readonly<Target>;
    get(target: Readonly<Target>, url: string, options: Options): Promise<{
        target: Readonly<Target>;
        response: Pick<Response, 'status' | 'url' | 'redirected' | 'headers' | 'json'>;
    }>;
}

const options: Options = Object.freeze({ method: 'GET', redirect: 'error', cache: 'no-store' });
const guid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const cursor = /^[A-Za-z0-9_+=.~-]{1,512}$/;
const json = /^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i;

/** Use with createHubSpotSubmissionReader. It checks the independent admission,
 * validates the exact v1 schema and owns the page budget and cursor history.
 */
export function createHubSpotSubmissionSource(
    target: Target, transport: SubmissionPageGet,
    readAdmission: HubSpotSubmissionSource['readAdmission'], limit = 50,
): HubSpotSubmissionSource {
    if (!target || !exactObservation(target, target) || target.environment !== 'dev-test' ||
        typeof target.form !== 'string' || !guid.test(target.form) ||
        ![target.account, target.revision].every(id => typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(id)) ||
        !Number.isInteger(limit) || limit < 1 || limit > 50) throw new Error('Invalid submission scope');
    const { environment, account, form, revision } = target;
    const pinned = Object.freeze({ environment, account, form, revision });
    const current = () => exactObservation(target, pinned) && transport.isolated === true &&
        exactObservation(transport.boundTarget, pinned);
    if (!current()) throw new Error('Invalid submission scope');

    return {
        boundTarget: pinned, isolated: true,
        async readAdmission(key) {
            if (!current()) throw new Error('Invalid submission scope');
            return readAdmission(key);
        },
        async readPage(after) {
            try {
                if (!current() || (after !== null && (typeof after !== 'string' || !cursor.test(after)))) throw new Error();
                const url = new URL('https://api.hubapi.com/form-integrations/v1/submissions/forms/' + form);
                url.searchParams.set('limit', String(limit));
                if (after !== null) url.searchParams.set('after', after);
                const result = await transport.get(pinned, url.href, options);
                const { response } = result;
                if (!current() || !exactObservation(result.target, pinned) || response.url !== url.href ||
                    response.status !== 200 || response.redirected !== false ||
                    !json.test(response.headers.get('content-type')?.trim() ?? '')) throw new Error();
                const body: unknown = await response.json();
                if (current() && exactObservation(result.target, pinned) && body && typeof body === 'object' &&
                    'results' in body && Array.isArray(body.results) && body.results.length <= limit) {
                    return { target: pinned, after, body };
                }
            } catch {
                // Provider errors and invalid responses can contain original answers.
            }
            throw new Error('Original submission page unavailable');
        },
    };
}
