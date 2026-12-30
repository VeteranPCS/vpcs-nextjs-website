import 'server-only';
import { z } from 'zod';
import type { AttemptCustody, ClaimIndex, DurableClaimTransport } from './durableClaim';
import type { ClaimLookupGet } from './hubspotClaimLookup';
import type { ReservationCreatePort } from './hubspotReservationCreate';
import { exactObservation } from './intakeReadback';

type Lookup = Parameters<DurableClaimTransport['read']>[0];
type ResponseData = Awaited<ReturnType<ClaimLookupGet['get']>>;
type Port = Pick<ClaimLookupGet, 'authenticated' | 'isolated' | 'boundIndex' | 'inspect'> &
    Pick<ReservationCreatePort, 'post'> & {
        // A 404 cannot establish absence. Only an independently established,
        // complete lookup for this exact permanent index may accompany a miss.
        get(...args: Parameters<ClaimLookupGet['get']>): Promise<ResponseData & {
            absence?: Awaited<ReturnType<DurableClaimTransport['read']>>;
        }>;
    };

const name = z.string().regex(/^(?!hs_|hubspot_|createdate$|lastmodifieddate$|constructor$)[a-z][a-z0-9_]{0,99}$/);
const key = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/);
const schema = z.strictObject({
    environment: z.literal('dev-test'), account: key, objectType: z.string().regex(/^2-[1-9][0-9]{0,18}$/),
    revision: key, requestProperty: name, evidenceProperty: name,
});
const rowSchema = z.strictObject({
    id: z.string().regex(/^[1-9][0-9]{0,19}$/), archived: z.literal(false), createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(), properties: z.record(z.string(), z.string()), url: z.string().optional(),
});

function check(ok: unknown): asserts ok {
    if (!ok) throw new Error('Attempt custody unavailable');
}

// One instance per invocation. The evidence embeds the claim index, while
// marker GET and POST use separate, permanently unique custody properties.
export function createHubSpotAttemptCustody(
    claim: Lookup, markerIndex: ClaimIndex, reservation: ReservationCreatePort['approved'], port: Port,
): AttemptCustody {
    const input = { claim, markerIndex, reservation };
    check(exactObservation(input, input));
    const snapshot = structuredClone(input);
    const { requestId, index } = snapshot.claim;
    const { target, properties, attemptProperty, ownerProperty, uiDomain } = snapshot.reservation;
    const marker = snapshot.markerIndex;
    const { requestProperty, evidenceProperty, objectType, account, revision } = marker;
    const { inspect, post, get } = port;
    const current = () => exactObservation(input, snapshot) && port.authenticated === true &&
        port.isolated === true && exactObservation(port.boundIndex, marker) &&
        port.inspect === inspect && port.post === post && port.get === get;
    const names = ['intake_row_key', properties.request, properties.status, properties.record, properties.reservedAt,
        attemptProperty, ownerProperty, requestProperty, evidenceProperty, index.requestProperty, index.evidenceProperty];
    check(current() && schema.safeParse(marker).success && schema.safeParse(index).success &&
        key.safeParse(requestId).success && index.account === account && index.objectType === objectType &&
        index.revision === revision && reservation.objectType === objectType && reservation.schemaRevision === revision &&
        target.environment === 'dev-test' && target.account === account && key.safeParse(target.form).success &&
        key.safeParse(target.revision).success && names.every(n => name.safeParse(n).success) &&
        new Set(names).size === names.length && (!Object.hasOwn(reservation, 'uiDomain') ||
            uiDomain === 'app.hubspot.com' || uiDomain === 'app-na2.hubspot.com'));
    const pin = Object.freeze({ requestId, index: Object.freeze(marker) });
    const metadata = { ...marker, purpose: 'dedicated-request-claims', unique: true, writable: true, immutable: true };
    const endpoint = 'https://api.hubapi.com/crm/v3/objects/' + objectType;
    const url = new URL(endpoint + '/' + requestId);
    url.searchParams.set('idProperty', requestProperty);
    url.searchParams.set('properties', [requestProperty, evidenceProperty, 'intake_row_key'].join(','));
    let empty = false;
    let spent = false;
    let retained: { id: string; evidence: string } | undefined;

    function validate(evidence: string) {
        const saved = JSON.parse(evidence);
        const { native, claim: winner } = saved;
        check(typeof evidence === 'string' && JSON.stringify(saved) === evidence &&
            exactObservation(saved, { index, native, claim: winner }) && native.requestId === requestId &&
            exactObservation(native.target, target) && z.uuidv4().safeParse(winner.holderId).success &&
            typeof winner.retained === 'string' && typeof native.originalSelection === 'string' &&
            native.originalSelection === winner.originalSelection && typeof native.customerBinding === 'string' &&
            native.customerBinding === winner.customerBinding);
    }

    async function parse(response: ResponseData['response'], valid: () => boolean) {
        check(valid() && /^application\/json(?:;\s*charset=utf-8)?$/i.test(response.headers.get('content-type') ?? ''));
        const raw: unknown = await response.json();
        check(valid() && exactObservation(raw, raw));
        const row = rowSchema.parse(raw);
        const values = row.properties;
        const evidence = values[evidenceProperty];
        check(evidence && exactObservation(raw, row) && Date.parse(row.createdAt) <= Date.parse(row.updatedAt) &&
            (!Object.hasOwn(row, 'url') || row.url ===
                `https://${uiDomain ?? 'app.hubspot.com'}/contacts/${account}/record/${objectType}/${row.id}`) &&
            exactObservation(values, {
                [requestProperty]: requestId, [evidenceProperty]: evidence, intake_row_key: 'm-' + requestId,
                ...(Object.hasOwn(values, 'hs_object_id') && { hs_object_id: row.id }),
                ...(Object.hasOwn(values, 'hs_createdate') && { hs_createdate: row.createdAt }),
                ...(Object.hasOwn(values, 'hs_lastmodifieddate') && { hs_lastmodifieddate: row.updatedAt }),
            }));
        validate(evidence);
        return { id: row.id, evidence };
    }

    return {
        async readMarker(key) {
            empty = false;
            try {
                check(current() && key === requestId);
                const observed = await inspect.call(port);
                const ready = () => current() && exactObservation(observed, metadata);
                check(ready());
                const result = await get.call(port, pin, url.href,
                    Object.freeze({ method: 'GET', redirect: 'error', cache: 'no-store' }));
                const { response } = result;
                const valid = () => ready() && result.response === response && response.url === url.href &&
                    response.redirected === false && exactObservation(result.receipt, {
                        ...pin, coverage: 'complete', consistency: 'strong',
                    });
                check(valid());
                if (response.status === 404) {
                    check(!spent && !retained && exactObservation(result.absence, {
                        ...pin, coverage: 'complete', records: [],
                    }));
                    empty = true;
                    return { coverage: 'complete', records: [] };
                }
                const positive = () => valid() && response.status === 200 && !('absence' in result);
                const found = await parse(response, positive);
                check(positive() && (!retained || exactObservation(found, retained)));
                retained = found;
                return { coverage: 'complete', records: [found.evidence] };
            } catch {
                throw new Error('Attempt custody unavailable');
            }
        },
        async createOnce(key, evidence) {
            if (spent || retained || !empty) return null;
            spent = true;
            try {
                check(current() && key === requestId);
                validate(evidence);
                const observed = await inspect.call(port);
                const ready = () => current() && !retained && empty && exactObservation(observed, metadata);
                check(ready());
                const response = await post.call(port, endpoint, Object.freeze({
                    method: 'POST', cache: 'no-store', redirect: 'error',
                    headers: Object.freeze({ 'Content-Type': 'application/json' }),
                    body: JSON.stringify({ properties: {
                        [requestProperty]: requestId, [evidenceProperty]: evidence, intake_row_key: 'm-' + requestId,
                    } }),
                }));
                const valid = () => ready() && response.url === endpoint && response.redirected === false;
                check(valid());
                if (response.status === 409) return null;
                const created = () => valid() && response.status === 201;
                const row = await parse(response, created);
                check(created() && row.evidence === evidence);
                retained = row;
                return evidence;
            } catch {
                throw new Error('Attempt custody unavailable');
            }
        },
    };
}
