import 'server-only';
import { z } from 'zod';
import { exactObservation } from './intakeReadback';
import { initialReferralClaim } from './initialReferralClaim';
import {
    referralRequestReader, referralRequestStore, type ReferralFixture, type ReferralReader, type ReferralWriter,
} from './referralRequestStore';

const key = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/);
const decimal = z.string().regex(/^[1-9]\d{0,19}$/);
const schema = z.strictObject({
    deployment: z.literal('hubspot-dev-test'), protection: z.literal('protected'), purpose: z.literal('synthetic-only'),
    binding: z.string().min(1), objectType: z.string().regex(/^2-[1-9]\d{0,18}$/), schemaRevision: key,
    uiDomain: z.enum(['app.hubspot.com', 'app-na2.hubspot.com']),
    target: z.strictObject({ environment: z.literal('dev-test'), account: decimal, form: z.guid(), revision: key }),
    unique: z.tuple([z.literal('intake_row_key'), z.literal('attempt')]), immutable: z.literal(true),
});
const utc = z.iso.datetime().refine(value => !value.startsWith('0000-') &&
    /T\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(value) && Number.isFinite(Date.parse(value)));
const row = z.strictObject({
    id: decimal, archived: z.literal(false), createdAt: utc, updatedAt: utc,
    properties: z.record(z.string(), z.string()), url: z.string().optional(),
});
type Scope = z.infer<typeof schema>;
type Role = Parameters<ReferralWriter['insert']>[2];
type Reply = Pick<Response, 'status' | 'redirected' | 'url' | 'headers' | 'json'>;
type Options = Readonly<{ signal: AbortSignal; redirect: 'error'; cache: 'no-store'; credentials: 'omit' }>;
type Ownership = { actor: string; role: Role; key: string; attempt: string };

export interface ReferralObjectReader extends Pick<ReferralReader, 'current' | 'proof'> {
    // Independently verify account, restricted schema and immutable retention.
    inspect(): Scope | null;
    // Bounded, duplicate-key rejecting decoder. Strong coverage is independent
    // per-read evidence for this exact primary key, never derived from HTTP status.
    get(url: string, options: Options & { method: 'GET' }): Promise<{
        scope: Scope; response: Reply; observation: {
            key: string; consistency: 'strong'; coverage: 'complete'; outcome: 'present' | 'absent';
        } | null;
    }>;
}
// granted checks continuing actor authorization, never whether an insert is unspent.
export interface ReferralObjectWriter extends Pick<ReferralWriter, 'granted'> {
    // Consume the exact live actor grant at dispatch and conditionally insert
    // over BOTH unique values. No retries. A plain POST alone cannot attest this.
    postOnce(pin: ReferralFixture, ownership: Readonly<Ownership>, url: string, options: Options & {
        method: 'POST'; headers: Readonly<{ 'Content-Type': 'application/json' }>; body: string;
    }): Promise<{ scope: Scope; response: Reply; consumed: Ownership | null }>;
}

function check(ok: unknown): asserts ok {
    if (!ok) throw new Error('Referral transport held');
}

function bind(config: Scope, fixture: ReferralFixture, reader: ReferralObjectReader, timeoutMs: number) {
    check(exactObservation(config, config) && exactObservation(fixture, fixture) &&
        Number.isSafeInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 30000);
    const scope = schema.parse(config);
    const pin = structuredClone(fixture);
    const { binding, requestId, attempt } = pin;
    const { inspect, get, current, proof } = reader;
    const root = 'https://api.hubapi.com/crm/v3/objects/' + scope.objectType;
    const valid = (candidate: ReferralFixture) => reader.inspect === inspect && reader.current === current &&
        reader.get === get && reader.proof === proof && exactObservation(config, scope) &&
        exactObservation(candidate, pin) && exactObservation(fixture, pin) &&
        exactObservation(reader.inspect(), scope) && reader.current(structuredClone(pin)) === true;
    check(valid(pin) && scope.binding === binding && exactObservation(JSON.parse(pin.publication).target, scope.target));
    const seen = new Map<string, unknown>();
    async function bounded<T>(call: (options: Options, live: () => boolean) => Promise<T>) {
        const controller = new AbortController();
        const deadline = performance.now() + timeoutMs;
        const live = () => valid(pin) && !controller.signal.aborted && performance.now() < deadline;
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            const timeout = new Promise<never>((_, reject) => {
                timer = setTimeout(() => { controller.abort(); reject(new Error()); }, timeoutMs);
            });
            check(live());
            const result = await Promise.race([timeout, call({
                redirect: 'error', cache: 'no-store', credentials: 'omit', signal: controller.signal,
            }, live)]);
            check(live());
            return result;
        } catch {
            throw new Error('Referral transport held');
        } finally {
            clearTimeout(timer);
            controller.abort();
        }
    }
    async function physical(response: Reply, href: string, status: number, primary: string, active: () => boolean) {
        const matches = () => active() && response.status === status && response.url === href &&
            response.redirected === false && !response.headers.has('content-range');
        check(matches());
        if (status === 404) {
            check(!seen.has(primary));
            return null;
        }
        check(/^application\/json(?:;\s*charset=utf-8)?$/i.test(response.headers.get('content-type') ?? ''));
        const raw: unknown = await response.json();
        check(matches() && exactObservation(raw, raw));
        const parsed = row.parse(raw);
        const { id, properties: meta, createdAt, updatedAt } = parsed;
        const expectedAttempt = primary.startsWith('r-') ? attempt : primary.slice(0, 2) + attempt;
        const properties = { intake_row_key: primary, attempt: expectedAttempt, payload: meta.payload };
        check(exactObservation(raw, parsed) && Date.parse(createdAt) <= Date.parse(updatedAt) &&
            (!Object.hasOwn(parsed, 'url') || parsed.url === 'https://' + scope.uiDomain + '/contacts/' +
                scope.target.account + '/record/' + scope.objectType + '/' + id) &&
            properties.payload && exactObservation(meta, {
                ...properties, ...(Object.hasOwn(meta, 'hs_object_id') && { hs_object_id: id }),
                ...(Object.hasOwn(meta, 'hs_createdate') && { hs_createdate: createdAt }),
                ...(Object.hasOwn(meta, 'hs_lastmodifieddate') && { hs_lastmodifieddate: updatedAt }),
            }));
        const retained = { id, createdAt, updatedAt, properties };
        check(!seen.has(primary) || exactObservation(seen.get(primary), retained));
        seen.set(primary, retained);
        return { id, properties: { ...properties, payload: properties.payload } };
    }

    const read: ReferralReader = {
        current: valid,
        ...(proof && { proof: () => proof.call(reader) }),
        async read(primary) {
            check(['r-', 'm-', 'c-'].some(prefix => primary === prefix + requestId));
            const url = new URL(root + '/' + primary);
            url.searchParams.set('idProperty', 'intake_row_key');
            url.searchParams.set('properties', 'intake_row_key,attempt,payload');
            const href = url.href;
            return bounded(async (options, live) => {
                const result = await reader.get(href, Object.freeze({ ...options, method: 'GET' }));
                const { response } = result;
                const outcome = result.observation?.outcome;
                check(outcome === 'absent' || outcome === 'present');
                const active = () => live() && exactObservation(result.scope, scope) && result.response === response &&
                    exactObservation(result.observation, { key: primary, consistency: 'strong', coverage: 'complete', outcome });
                const found = await physical(response, href, outcome === 'absent' ? 404 : 200, primary, active);
                return { binding, consistency: 'strong' as const, records: found ? [found] : [] };
            });
        },
    };
    function writer(actor: string, port: ReferralObjectWriter): ReferralWriter {
        const { granted, postOnce } = port;
        const authorized: ReferralWriter['granted'] = (candidate, who, role) => valid(candidate) &&
            actor === who && port.granted === granted && port.postOnce === postOnce &&
            port.granted(structuredClone(pin), actor, role) === true;
        return { ...read, granted: authorized, async insert(candidate, who, role, properties) {
            check(authorized(candidate, who, role));
            const primary = role + '-' + requestId;
            const ownership = Object.freeze({ actor, role, key: primary, attempt: properties.attempt });
            return bounded(async (options, live) => {
                check(authorized(candidate, who, role));
                const result = await port.postOnce(structuredClone(pin), ownership, root, Object.freeze({
                    ...options, method: 'POST', headers: Object.freeze({ 'Content-Type': 'application/json' }),
                    body: JSON.stringify({ properties }),
                }));
                const { response } = result;
                const active = () => live() && authorized(candidate, who, role) && exactObservation(result.scope, scope) &&
                    result.response === response && exactObservation(result.consumed, ownership);
                const inserted = await physical(response, root, 201, primary, active);
                check(inserted && exactObservation(inserted.properties, properties));
                return { binding, actor, role, inserted };
            });
        } };
    }
    return { read, writer };
}

// Keep raw insert private. Only the reviewed store can encode and order the three rows.
export function createHubSpotReferralRequestStore(config: Scope, fixture: ReferralFixture, actor: string,
    reader: ReferralObjectReader, writer: ReferralObjectWriter, timeoutMs: number) {
    try {
        return referralRequestStore(fixture, actor, bind(config, fixture, reader, timeoutMs).writer(actor, writer));
    } catch {
        throw new Error('Referral transport held');
    }
}

export function createHubSpotReferralRequestReader(config: Scope, fixture: ReferralFixture,
    reader: ReferralObjectReader, timeoutMs: number) {
    try {
        return referralRequestReader(fixture, bind(config, fixture, reader, timeoutMs).read);
    } catch {
        throw new Error('Referral transport held');
    }
}

// Keep the claim and its Deal continuation together for one initial resolution.
// Close on exit. A recovered row can never reconstruct this invocation.
export function createHubSpotInitialReferralClaim(config: Scope, fixture: ReferralFixture, actor: string,
    reader: ReferralObjectReader, writer: ReferralObjectWriter, timeoutMs: number) {
    try {
        const port = bind(config, fixture, reader, timeoutMs).writer(actor, writer);
        return initialReferralClaim(fixture, actor, {
            ...port,
            current: candidate => port.granted(candidate, actor, 'c'),
        });
    } catch {
        throw new Error('Referral transport held');
    }
}
