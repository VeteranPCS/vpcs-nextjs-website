import 'server-only';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { NativeTransportPorts } from './nativeFormTransport';
import { exactObservation } from './intakeReadback';
import { createHubSpotReferralRequestReader, type ReferralObjectReader, type ReferralObjectWriter } from './hubspotReferralRequestTransport';
import type { ReservationFixture } from './referralRequestStore';

type Start = Parameters<NativeTransportPorts['recordStart']>[0];
type Scope = NonNullable<ReturnType<ReferralObjectReader['inspect']>>;
type Post = ReferralObjectWriter['postOnce'];
type Ownership = Readonly<{ actor: string; role: 's'; key: string; attempt: string }>;
export type StartReader = ReferralObjectReader & {
    // Independently retained, verified immutable m-row value for this exact pin.
    // Available synchronously after custody.readMarker; never derived from s.
    marker(pin: ReservationFixture): string | null;
    nowMs(): number;
};
export interface StartWriter {
    // Only the original live native invocation. Atomically spend this grant
    // at insert over BOTH unique keys. No retries, backfill or replay.
    granted(pin: ReservationFixture, actor: string, start: Start): boolean;
    postOnce(pin: ReservationFixture, ownership: Ownership, url: string, options: Parameters<Post>[3]):
        Promise<Omit<Awaited<ReturnType<Post>>, 'consumed'> & { consumed: Ownership | null }>;
}

function check(value: unknown): asserts value {
    if (!value) throw Error('Start receipt held');
}
const utc = z.iso.datetime().refine(s => !s.startsWith('0000-') &&
    /T\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(s) && Number.isFinite(Date.parse(s)));
const physical = z.strictObject({
    id: z.string().regex(/^[1-9]\d{0,19}$/), archived: z.literal(false), createdAt: utc, updatedAt: utc,
    properties: z.record(z.string(), z.string()), url: z.string().optional(),
});

/** One instance per protected resolution. Omit writer on every recovery.
 * No authority to dispatch, update an existing row, or create a Deal. */
export function nativeStartReceipt(config: Scope, input: ReservationFixture, reader: StartReader,
    timeoutMs: number, initial?: { actor: string; writer: StartWriter }):
    Pick<NativeTransportPorts, 'recordStart' | 'readStart'> {
    check(exactObservation(input, input) && !Object.hasOwn(input, 'claim'));
    const original = createHubSpotReferralRequestReader(config, input, reader, timeoutMs);
    const scope = structuredClone(config);
    const pin = structuredClone(input);
    const { requestId, attempt, record } = pin;
    const { reservation } = JSON.parse(record);
    const { current, inspect, get, marker, nowMs } = reader;
    const actor = initial?.actor;
    const writer = initial?.writer;
    const post = writer?.postOnce;
    const granted = writer?.granted;
    const key = 's-' + requestId;
    const token = 's-' + attempt;
    const root = 'https://api.hubapi.com/crm/v3/objects/' + scope.objectType;
    const href = root + '/' + key + '?idProperty=intake_row_key&properties=intake_row_key%2Cattempt%2Cpayload';
    let spent = false;
    let held = false;
    let retained: unknown;
    let pinnedMarker: string | undefined;
    const valid = () => !held && reader.inspect === inspect && reader.get === get &&
        reader.current === current && reader.marker === marker && reader.nowMs === nowMs &&
        exactObservation(input, pin) && exactObservation(config, scope) &&
        exactObservation(reader.inspect(), scope) && reader.current(structuredClone(pin)) === true;
    function expected(startedAtMs: number, initialWrite = false) {
        check(valid());
        const value = reader.marker(structuredClone(pin));
        check(typeof value === 'string' && (pinnedMarker === undefined || pinnedMarker === value));
        const { approved, record: saved, body, dispatchFromMs } = JSON.parse(value);
        const now = reader.nowMs();
        check(typeof saved === 'string' && saved === record && JSON.stringify(approved) === pin.publication && typeof body === 'string' &&
            value === JSON.stringify({ approved, record, body, dispatchFromMs }) &&
            [dispatchFromMs, startedAtMs, now].every(Number.isSafeInteger) &&
            reservation.reservedAtMs <= dispatchFromMs && dispatchFromMs <= startedAtMs &&
            startedAtMs < reservation.expiresAtMs && startedAtMs <= now && (!initialWrite || now < reservation.expiresAtMs));
        pinnedMarker = value;
        const bindingSha256 = createHash('sha256').update(JSON.stringify([requestId, attempt, value, startedAtMs])).digest('hex');
        const payload = JSON.stringify({ requestId, startedAtMs, bindingSha256 });
        const properties = { intake_row_key: key, attempt: token, payload };
        check(Buffer.byteLength(payload) <= pin.payloadBytes &&
            Buffer.byteLength(JSON.stringify({ properties })) <= pin.bodyBytes);
        return { start: Object.freeze({ requestId, marker: value, startedAtMs }), properties };
    }
    async function bounded<T>(work: (signal: AbortSignal, live: () => boolean) => Promise<T>) {
        const controller = new AbortController();
        const end = performance.now() + timeoutMs;
        const live = () => valid() && !controller.signal.aborted && performance.now() < end;
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            const timeout = new Promise<never>((_, reject) => {
                timer = setTimeout(() => { controller.abort(); reject(Error()); }, timeoutMs);
            });
            check(live());
            const result = await Promise.race([timeout, work(controller.signal, live)]);
            check(live());
            return result;
        } catch {
            held = true;
            throw Error('Start receipt held');
        } finally {
            clearTimeout(timer);
            controller.abort();
        }
    }
    async function decode(response: Awaited<ReturnType<StartReader['get']>>['response'],
        url: string, status: number, live: () => boolean) {
        const ok = () => live() && response.url === url && response.status === status &&
            response.redirected === false && !response.headers.has('content-range') &&
            /^application\/json(?:;\s*charset=utf-8)?$/i.test(response.headers.get('content-type') ?? '');
        check(ok());
        const raw: unknown = await response.json();
        check(ok() && exactObservation(raw, raw));
        const row = physical.parse(raw);
        const { id, createdAt, updatedAt, properties: meta } = row;
        check(exactObservation(raw, row) && Date.parse(createdAt) <= Date.parse(updatedAt) &&
            (!Object.hasOwn(row, 'url') || row.url === 'https://' + scope.uiDomain + '/contacts/' +
                scope.target.account + '/record/' + scope.objectType + '/' + id) && meta.payload);
        const { start, properties } = expected(JSON.parse(meta.payload).startedAtMs);
        check(exactObservation(meta, { ...properties,
            ...(Object.hasOwn(meta, 'hs_object_id') && { hs_object_id: id }),
            ...(Object.hasOwn(meta, 'hs_createdate') && { hs_createdate: createdAt }),
            ...(Object.hasOwn(meta, 'hs_lastmodifieddate') && { hs_lastmodifieddate: updatedAt }),
        }));
        const image = { id, createdAt, updatedAt, properties };
        check(!retained || exactObservation(retained, image));
        retained = image;
        return start;
    }
    const options = { credentials: 'omit', cache: 'no-store', redirect: 'error' } as const;
    async function observe(signal: AbortSignal, live: () => boolean) {
        const m = await original.custody.readMarker(requestId);
        check(live());
        const result = await reader.get(href, Object.freeze({ ...options, signal, method: 'GET' }));
        const { response } = result;
        const start = await decode(response, href, 200, () => live() && response === result.response &&
            exactObservation(result.scope, scope) && exactObservation(result.observation,
                { key, consistency: 'strong', coverage: 'complete', outcome: 'present' }));
        check(exactObservation(m, { coverage: 'complete', records: [start.marker] }));
        return { coverage: 'complete' as const, records: [start] };
    }
    return Object.freeze({
        async recordStart(start: Start) {
            check(!spent && initial && writer && typeof actor === 'string' && actor.trim() && post && granted);
            spent = true;
            return bounded(async (signal, live) => {
                check(exactObservation(start, start));
                const value = expected(start.startedAtMs, true);
                const ownership = Object.freeze({ actor, role: 's' as const, key, attempt: token });
                const same = () => live() && initial.writer === writer && initial.actor === actor &&
                    writer.postOnce === post && writer.granted === granted && exactObservation(start, value.start) &&
                    reader.marker(structuredClone(pin)) === value.start.marker;
                check(same() && writer.granted(structuredClone(pin), actor, value.start) === true && same());
                // No await between receiving the invocation and starting the conditional insert.
                const result = await writer.postOnce(structuredClone(pin), ownership, root, Object.freeze({
                    ...options, method: 'POST', signal, headers: Object.freeze({ 'Content-Type': 'application/json' }),
                    body: JSON.stringify({ properties: value.properties }),
                }));
                const { response } = result;
                const saved = await decode(response, root, 201, () => same() && response === result.response &&
                    exactObservation(result.scope, scope) && exactObservation(result.consumed, ownership));
                check(exactObservation(saved, value.start));
                const proof = await observe(signal, live);
                check(same() && exactObservation(proof.records, [value.start]));
            });
        },
        async readStart(id: string) {
            check(id === requestId);
            return bounded(observe);
        },
    });
}
