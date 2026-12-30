import 'server-only';
import { z } from 'zod';
import type { NativeFormDispatch } from './devTestReferralRoutes';
import { exactObservation } from './intakeReadback';
import { createIsolatedFormRead, type IsolatedFormReadPort } from './isolatedFormRead';

type Scope = Parameters<typeof createIsolatedFormRead>[0];
type Published = NonNullable<ReturnType<NativeFormDispatch['inspectPublished']>>;
type Start = Awaited<ReturnType<NativeFormDispatch['readStart']>>['records'][number];
type Binding = {
    requestId: string; attempt: string; published: Published; updatedAt: string;
    audience: 'forms-definition:GET';
};
type RawResponse = Pick<Response, 'url' | 'status' | 'redirected' | 'headers' | 'text'>;
type RawGet = (...args: Parameters<IsolatedFormReadPort['authenticatedGet']>) =>
    Promise<{ target: Scope['target']; response: RawResponse }>;
export interface NativeTransportPorts {
    // The independent authority binds the published definition timestamp to its
    // revision, the request and the restricted journal. GET alone cannot do this.
    verifiedBinding(): Binding | null;
    definitionGet: RawGet;
    originals: Pick<IsolatedFormReadPort, 'verifiedScope'> & { authenticatedGet: RawGet };
    custody: NativeFormDispatch['custody'];
    nowMs(): number;
    anonymousFetch(url: string, init: Parameters<NativeFormDispatch['post']>[1]): Promise<RawResponse>;
    recordStart(start: Readonly<Start>): Promise<void>;
    readStart: NativeFormDispatch['readStart'];
}

const fields = ['firstname', 'lastname', 'email', 'mobilephone', 'vpcs_current_base',
    'vpcs_destination_state', 'vpcs_destination_base', 'vpcs_customer_intake_bucket',
    'vpcs_how_heard', 'vpcs_how_heard_details', 'vpcs_additional_comments', 'synthetic_join'];
const definition = z.object({
    id: z.string(), updatedAt: z.string(), archived: z.literal(false),
    fieldGroups: z.array(z.object({ fields: z.array(z.object({ name: z.string(), objectTypeId: z.literal('0-1'), hidden: z.boolean() })) })),
});
function check(ok: unknown): asserts ok {
    if (!ok) throw new Error('Native form transport unavailable');
}

// Validate JSON syntax, then check every object in the original text before
// using the decoded value. Escaped spellings of the same key must also collide.
async function decode(response: RawResponse, paged = false) {
    check(!response.headers.has('content-range'));
    const text = await response.text();
    check(typeof text === 'string' && !response.headers.has('content-range'));
    const result: unknown = JSON.parse(text);
    const stack: Set<string>[] = [];
    for (const [token, key] of text.matchAll(/[{}]|("(?:[^"\\]|\\.)*")\s*(:)?/g)) {
        if (token === '{') stack.push(new Set());
        else if (token === '}') stack.pop();
        else if (key && token.endsWith(':')) {
            const names = stack[stack.length - 1];
            const name: string = JSON.parse(key);
            check(names && !names.has(name));
            names.add(name);
        }
    }
    check(result && typeof result === 'object' && !Array.isArray(result));
    for (const flag of ['partial', 'partialResults', 'hasMore', 'truncated'] as const) {
        if (Object.hasOwn(result, flag)) check(Reflect.get(result, flag) === false);
    }
    check((paged || !Object.hasOwn(result, 'paging')) &&
        (!Object.hasOwn(result, 'complete') || Reflect.get(result, 'complete') === true));
    return result;
}

// One request per instance. Recovery may read existing evidence, never acquire
// local send authority by merely observing a marker.
export async function createNativeFormTransport(scope: Scope, approved: Binding, ports: NativeTransportPorts, timeoutMs: number) {
    try {
        check(exactObservation(approved, approved) && Number.isSafeInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 30000);
        const pin = structuredClone(approved);
        const { requestId, attempt, published, updatedAt } = pin;
        const { deployment, protection, purpose, target, heldOriginal } = structuredClone(scope);
        const { verifiedBinding, definitionGet, originals, custody, nowMs, anonymousFetch, recordStart, readStart } = ports;
        const { createOnce, readMarker } = custody;
        const { verifiedScope, authenticatedGet } = originals;
        const savedScope = structuredClone(scope);

        const current = () => ports.verifiedBinding === verifiedBinding && ports.definitionGet === definitionGet &&
            ports.originals === originals && originals.verifiedScope === verifiedScope && originals.authenticatedGet === authenticatedGet &&
            ports.custody === custody && custody.createOnce === createOnce && custody.readMarker === readMarker &&
            ports.nowMs === nowMs && ports.anonymousFetch === anonymousFetch && ports.recordStart === recordStart &&
            ports.readStart === readStart && exactObservation(approved, pin) && exactObservation(ports.verifiedBinding(), pin) &&
            exactObservation(scope, savedScope) && exactObservation(originals.verifiedScope(), savedScope);
        check(current() && pin.audience === 'forms-definition:GET' &&
            exactObservation(published, { deployment, protection, purpose, target, heldOriginal, status: 'published' }) &&
            /^[1-9]\d{0,19}$/.test(target.account) && z.uuidv4().safeParse(requestId).success &&
            z.uuidv4().safeParse(attempt).success && requestId !== attempt &&
            new Date(updatedAt).toISOString() === updatedAt &&
            [readStart, recordStart, anonymousFetch, nowMs].every(fn => typeof fn === 'function'));
        const pages = createIsolatedFormRead(scope, {
            verifiedScope: () => current() ? savedScope : null,
            async authenticatedGet(url, options) {
                const { target: observed, response } = await originals.authenticatedGet(url, options);
                const { status, headers, redirected, url: href } = response;
                return { target: observed, response: { status, headers, redirected, url: href,
                    json: () => decode(response, true) } };
            },
        }, timeoutMs);
        const href = 'https://api.hubapi.com/marketing/v3/forms/' + target.form;
        const deadline = performance.now() + timeoutMs;
        const controller = new AbortController();
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            const timeout = new Promise<never>((_, reject) => {
                timer = setTimeout(() => { controller.abort(); reject(new Error()); }, timeoutMs);
            });
            const result = await Promise.race([timeout, ports.definitionGet(href, Object.freeze({
                method: 'GET', redirect: 'error', cache: 'no-store', signal: controller.signal,
            }))]);
            const r = result.response;
            const valid = () => current() && performance.now() < deadline && exactObservation(result.target, target) && r.url === href &&
                r.status === 200 && r.redirected === false && !r.headers.has('content-range') &&
                /^application\/json(?:;\s*charset=utf-8)?$/i.test(r.headers.get('content-type') ?? '');
            check(valid());
            const raw: unknown = await Promise.race([timeout, decode(r)]);
            check(valid() && exactObservation(raw, raw));
            const form = definition.parse(raw);
            const controls = form.fieldGroups.flatMap(group => group.fields);
            const names = controls.map(field => field.name);
            check(controls.every(field => field.hidden ===
                (field.name === 'synthetic_join' || field.name === 'vpcs_customer_intake_bucket')));
            check(form.id === target.form && form.updatedAt === updatedAt && names.length === fields.length &&
                fields.every(name => names.includes(name)) && valid());
        } finally {
            clearTimeout(timer);
            controller.abort();
        }
        let spent = false;
        let granted: string | undefined;
        let observed: Awaited<ReturnType<typeof readMarker>> | undefined;
        const native: NativeFormDispatch = {
            timeoutMs, nowMs: () => ports.nowMs(),
            inspectPublished: () => current() ? structuredClone(published) : null,
            custody: {
                async createOnce(id, ref, marker) {
                    check(current() && !spent && id === requestId && ref === attempt);
                    spent = true;
                    const result = await custody.createOnce(id, ref, marker);
                    if (!current() || result !== marker) return null;
                    granted = marker;
                    return marker;
                },
                async readMarker(id) {
                    check(current() && id === requestId);
                    const result = await custody.readMarker(id);
                    check(current());
                    observed = result;
                    return result;
                },
            },
            async readStart(id) {
                check(current() && id === requestId);
                const evidence = await ports.readStart(id);
                check(current() && exactObservation(evidence, evidence));
                const start = evidence.records[0];
                check(start && typeof start.marker === 'string' && Number.isSafeInteger(start.startedAtMs) &&
                    exactObservation(observed, { coverage: 'complete', records: [start.marker] }) &&
                    exactObservation(evidence, { coverage: 'complete', records: [
                        { requestId, marker: start.marker, startedAtMs: start.startedAtMs },
                    ] }));
                return evidence;
            },
            async post(url, init, local) {
                const marker = granted;
                granted = undefined;
                try {
                    check(marker && current() && exactObservation(local, { requestId, marker }) &&
                        exactObservation(observed, { coverage: 'complete', records: [marker] }) &&
                        url === 'https://api.hsforms.com/submissions/v3/integration/submit/' + target.account + '/' + target.form);
                    const { approved: owner, record, body, dispatchFromMs } = JSON.parse(marker);
                    const { reservation, entries, blanks } = JSON.parse(record);
                    check(marker === JSON.stringify({ approved: owner, record, body, dispatchFromMs }) &&
                        exactObservation(owner, published) && exactObservation(reservation.target, target) &&
                        reservation.source === 'independent-server' && reservation.status === 'reserved' &&
                        reservation.requestId === requestId && reservation.field === 'synthetic_join' &&
                        /^[a-f0-9]{32}$/.test(reservation.reference) && typeof body === 'string' && body === init.body);
                    const answers = new Map<string, string>(entries);
                    check(answers.size === entries.length && !answers.has('synthetic_join'));
                    for (const [key, mode] of Object.entries(blanks)) {
                        if (mode === 'empty' && !answers.has(key)) answers.set(key, '');
                    }
                    answers.set('synthetic_join', reservation.reference);
                    check(answers.get('vpcs_destination_state') === 'co' && answers.get('vpcs_customer_intake_bucket') === 'chose_an_agent' &&
                        ['firstname', 'lastname', 'email'].every(name => answers.get(name)?.trim()) &&
                        Array.from(answers).every(([name, value]) => fields.includes(name) && typeof value === 'string') &&
                        body === JSON.stringify({ fields: Array.from(answers, ([name, value]) => ({ name, value, objectTypeId: '0-1' })) }));
                    const { signal } = init;
                    const options = Object.freeze({ method: 'POST', credentials: 'omit', redirect: 'error', cache: 'no-store',
                        referrerPolicy: 'no-referrer', headers: Object.freeze({ 'Content-Type': 'application/json' }), body, signal } as const);
                    check(current() && signal instanceof AbortSignal && !signal.aborted);
                    const startedAtMs = ports.nowMs();
                    check([reservation.reservedAtMs, reservation.expiresAtMs, dispatchFromMs, startedAtMs].every(Number.isSafeInteger) &&
                        reservation.reservedAtMs <= dispatchFromMs && dispatchFromMs <= startedAtMs && startedAtMs < reservation.expiresAtMs);
                    // No await between clock, invocation and recording. A thrown
                    // fetch or missing independent observation cannot prove dispatch.
                    const sent = ports.anonymousFetch(url, options);
                    const start = Object.freeze({ requestId, marker, startedAtMs });
                    let recorded: Promise<void>;
                    try {
                        recorded = ports.recordStart(start);
                    } catch {
                        void sent.catch(() => {});
                        throw new Error();
                    }
                    const [response] = await Promise.all([sent, recorded]);
                    check(current() && !signal.aborted && response.status === 200 && response.url === url && !response.redirected);
                    const proof = await native.readStart(requestId);
                    check(exactObservation(proof.records, [start]) && !signal.aborted);
                    const { status, url: href, redirected, headers } = response;
                    const result = await decode(response);
                    check(current() && !signal.aborted);
                    return { status, url: href, redirected, headers, json: async () => result };
                } catch {
                    throw new Error('Native form transport unavailable');
                }
            },
        };
        return { native, pages };
    } catch {
        throw new Error('Native form transport unavailable');
    }
}
