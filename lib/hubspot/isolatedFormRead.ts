import 'server-only';
import { z } from 'zod';
import type { SubmissionPageGet } from './hubspotSubmissionPage';
import { exactObservation } from './intakeReadback';

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/);
const form = z.string().regex(/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i);
const scope = z.strictObject({
    deployment: z.literal('hubspot-dev-test'),
    protection: z.literal('protected'),
    audience: z.literal('forms-submissions:GET'),
    purpose: z.literal('synthetic-only'),
    target: z.strictObject({ environment: z.literal('dev-test'), account: id, form, revision: id }),
    heldOriginal: z.strictObject({ form, revision: id }),
    fromMs: z.number().int().positive(), throughMs: z.number().int().positive(),
    limit: z.number().int().min(1).max(50), maxPages: z.number().int().min(1).max(20),
});
type Scope = z.infer<typeof scope>;
type Options = Parameters<SubmissionPageGet['get']>[2];
const options = Object.freeze({ method: 'GET', redirect: 'error', cache: 'no-store' } as const);

export interface IsolatedFormReadPort {
    // Independently resolve deployment protection, account, isolated copy, revision,
    // window and read-only audience. Never infer these from a form URL or response.
    verifiedScope(): Scope | null;
    authenticatedGet(url: string, init: Options & { signal: AbortSignal }): ReturnType<SubmissionPageGet['get']>;
}

function check(ok: unknown): asserts ok {
    if (!ok) throw new Error('Isolated form read unavailable');
}

/** One bounded scan. Only the advertised next cursor is eligible. Neither the
 * transport nor a successfully read page constitutes submission admission. */
export function createIsolatedFormRead(
    approved: Scope, port: IsolatedFormReadPort, timeoutMs: number,
): SubmissionPageGet {
    try {
        check(exactObservation(approved, approved));
        const pin = scope.parse(approved);
        const { target, heldOriginal, limit, fromMs, throughMs } = pin;
        const { verifiedScope, authenticatedGet } = port;
        const current = () => port.verifiedScope === verifiedScope && port.authenticatedGet === authenticatedGet &&
            exactObservation(verifiedScope.call(port), pin) && exactObservation(approved, pin);
        check(current() && typeof authenticatedGet === 'function' && fromMs <= throughMs &&
            target.form.toLowerCase() !== heldOriginal.form.toLowerCase() && target.revision !== heldOriginal.revision &&
            Number.isSafeInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 2_147_483_647);
        const boundTarget = Object.freeze(target);
        const endpoint = 'https://api.hubapi.com/form-integrations/v1/submissions/forms/' + target.form;
        const seen = new Set<string>();
        let cursor: string | null = null;
        let remaining = pin.maxPages;
        let available = true;
        return Object.freeze({
            isolated: true as const, boundTarget,
            async get(requested: Readonly<Scope['target']>, href: string, init: Options) {
                check(available && remaining > 0);
                available = false;
                remaining--;
                const controller = new AbortController();
                const deadline = performance.now() + timeoutMs;
                let timer: ReturnType<typeof setTimeout> | undefined;
                try {
                    const url = new URL(endpoint);
                    url.searchParams.set('limit', String(limit));
                    if (cursor !== null) url.searchParams.set('after', cursor);
                    const valid = () => current() && exactObservation(requested, target) &&
                        exactObservation(init, options) && href === url.href && !controller.signal.aborted &&
                        performance.now() < deadline;
                    const timeout = new Promise<never>((_, reject) => {
                        timer = setTimeout(() => { controller.abort(); reject(new Error()); }, timeoutMs);
                    });
                    check(valid());
                    const result = await Promise.race([timeout, authenticatedGet.call(port, href,
                        Object.freeze({ ...options, signal: controller.signal }))]);
                    const { response } = result;
                    const matches = () => valid() && result.response === response && exactObservation(result.target, target) &&
                        response.status === 200 && response.redirected === false && response.url === href &&
                        /^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i.test(
                            response.headers.get('content-type')?.trim() ?? '');
                    check(matches());
                    const raw: unknown = await Promise.race([timeout, response.json()]);
                    check(matches() && exactObservation(raw, raw));
                    const page = z.strictObject({
                        results: z.array(z.object({ submittedAt: z.number().int().min(fromMs).max(throughMs) })).max(limit),
                        paging: z.strictObject({ next: z.strictObject({
                            after: z.string().regex(/^[A-Za-z0-9_+=.~-]{1,512}$/), link: z.string().optional(),
                        }) }).optional(),
                    }).parse(raw);
                    const body = structuredClone(raw);
                    check(exactObservation(raw, body) && matches());
                    const next = page.paging?.next.after;
                    if (next !== undefined) {
                        check(remaining > 0 && !seen.has(next));
                        seen.add(next);
                        cursor = next;
                        available = true;
                    }
                    return { target: boundTarget, response: {
                        url: response.url, status: response.status, redirected: response.redirected,
                        headers: new Headers({ 'content-type': response.headers.get('content-type')! }),
                        async json() {
                            try {
                                check(current() && exactObservation(requested, target));
                                return body;
                            } catch {
                                throw new Error('Isolated form read unavailable');
                            }
                        },
                    } };
                } catch {
                    controller.abort();
                    throw new Error('Isolated form read unavailable');
                } finally {
                    clearTimeout(timer);
                }
            },
        });
    } catch {
        throw new Error('Invalid isolated form scope');
    }
}
