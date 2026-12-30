import 'server-only';
import { z } from 'zod';
import { regionalOwner } from './agentForm';
import { exactObservation } from './intakeReadback';
import type { PendingReservations } from './pendingReservations';

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/);
const opaque = z.uuidv4().lowercase();
const decimal = z.string().regex(/^[1-9][0-9]{0,19}$/);
const property = z.string().regex(/^(?!hs_|hubspot_)[a-z][a-z0-9_]{0,99}$/);
const instant = z.number().int().positive();
// Reject calendar rollover and sub-millisecond truncation before comparing instants.
const utc = z.iso.datetime().refine(value =>
    !value.startsWith('0000-') && /T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value) && Number.isFinite(Date.parse(value)));
const binding = z.strictObject({
    target: z.strictObject({ environment: z.literal('dev-test'), account: id, form: id, revision: id }),
    uiDomain: z.enum(['app.hubspot.com', 'app-na2.hubspot.com']).optional(),
    objectType: z.string().regex(/^2-[1-9][0-9]{0,18}$/), schemaRevision: id,
    properties: z.strictObject({ request: property, status: property, reservedAt: property, record: property }),
}).refine(({ properties }) => new Set([...Object.values(properties), 'intake_row_key']).size === 5);
const owner = z.strictObject({
    requestId: opaque, objectId: decimal, ownerId: decimal, attempt: opaque, reservedAtMs: instant, version: id,
}).refine(value => value.requestId !== value.attempt);
const windowSchema = z.strictObject({
    target: binding.shape.target, version: id, fromMs: instant, throughMs: instant,
    maxPages: z.number().int().min(1).max(20),
});
const options = Object.freeze({ method: 'GET', redirect: 'error', cache: 'no-store' } as const);
type Binding = z.infer<typeof binding>;

// These are independent server attestations, not fields in a HubSpot response.
// Never log the URL, request identifiers or reservation contents.
export interface ReservationGet {
    readonly bound: Binding;
    readonly isolated: true;
    readonly restricted: true;
    readonly unique: true;
    get(url: string, init: typeof options): Promise<{
        binding: Binding;
        consistency: 'strong';
        version: string;
        response: Pick<Response, 'url' | 'status' | 'redirected' | 'headers' | 'json'>;
    }>;
}

function parse<S extends z.ZodType>(schema: S, raw: unknown): z.output<S> {
    if (!exactObservation(raw, raw)) throw new Error();
    const value = schema.parse(raw);
    if (!exactObservation(raw, value)) throw new Error();
    return value;
}

// Check scope and ownership before releasing private bytes to the scanner.
// Recovery still verifies the original answers, choice and current assignment.
function matchesRecord(record: string, pin: z.infer<typeof owner>, target: Binding['target']) {
    const { requestId, attempt } = pin;
    const { reviewed, retainedBinding } = JSON.parse(record);
    if (typeof reviewed !== 'string' || typeof retainedBinding !== 'string' ||
        record !== JSON.stringify({ requestId, attempt, reviewed, retainedBinding })) return false;
    const { choice, originalSelection } = JSON.parse(reviewed);
    if (!choice || typeof originalSelection !== 'string' || reviewed !== JSON.stringify({ choice, originalSelection })) return false;
    const selected = JSON.parse(originalSelection);
    const original = JSON.parse(retainedBinding);
    const region = regionalOwner.parse(selected.regionalOwner);
    return JSON.stringify(selected) === originalSelection && JSON.stringify(original) === retainedBinding &&
        selected.verified === true && selected.requestId === requestId && original.requestId === requestId &&
        exactObservation(selected.identity, target) && exactObservation(original.identity, target) &&
        region.account === target.account && region.ownerId === pin.ownerId && region.requestId === requestId && region.state === selected.state &&
        region.state === choice.state && exactObservation(original.regionalOwner, region);
}

/** One independently pinned reservation. Compose with trusted discovery and
 * readCurrentPending. Point reads cannot establish an atomic group snapshot. */
export function createHubSpotReservationProvider(
    config: Binding, ownership: z.infer<typeof owner>, transport: ReservationGet,
): Pick<PendingReservations, 'readPending'> {
    let schema: Binding;
    let pin: z.infer<typeof owner>;
    const current = () => exactObservation(config, schema) && exactObservation(ownership, pin) &&
        transport.isolated === true && transport.restricted === true && transport.unique === true &&
        exactObservation(transport.bound, schema);
    try {
        schema = parse(binding, config);
        pin = parse(owner, ownership);
        if (!current() || (Object.hasOwn(schema, 'uiDomain') && !schema.uiDomain)) throw new Error();
    } catch {
        throw new Error('Invalid reservation binding');
    }
    const names = schema.properties;
    const url = new URL('https://api.hubapi.com/crm/v3/objects/' + schema.objectType + '/' + pin.requestId);
    url.searchParams.set('idProperty', names.request);
    url.searchParams.set('properties', [names.request, names.status, names.reservedAt, names.record, 'intake_row_key'].join(','));
    const href = url.href;
    // Optional display metadata only. Compare literally, without resolving or following it.
    const uiDomain = schema.uiDomain ?? 'app.hubspot.com';
    const recordUrl = 'https://' + uiDomain + '/contacts/' + schema.target.account +
        '/record/' + schema.objectType + '/' + pin.objectId;
    return {
        async readPending(window, requestId) {
            try {
                const scope = parse(windowSchema, window);
                if (!current() || requestId !== pin.requestId || !exactObservation(scope.target, schema.target) ||
                    scope.version !== pin.version || pin.reservedAtMs < scope.fromMs || pin.reservedAtMs > scope.throughMs) {
                    throw new Error();
                }
                const result = await transport.get(href, options);
                const { response } = result;
                const valid = () => current() && exactObservation(window, scope) && result.consistency === 'strong' &&
                    result.version === pin.version && exactObservation(result.binding, schema) &&
                    response.url === href && response.status === 200 && response.redirected === false &&
                    /^application\/json(?:\s*;\s*charset\s*=\s*(?:"utf-8"|utf-8))?$/i.test(response.headers.get('content-type') ?? '');
                if (!valid()) throw new Error();
                const body: unknown = await response.json();
                if (!valid() || !exactObservation(body, body)) throw new Error();
                const row = z.strictObject({
                    id: decimal, archived: z.literal(false), createdAt: utc, updatedAt: utc,
                    url: z.string().optional(),
                    properties: z.record(z.string(), z.string()),
                }).parse(body);
                const record = row.properties[names.record];
                if (!exactObservation(body, row) || row.id !== pin.objectId || !record ||
                    Date.parse(row.createdAt) > Date.parse(row.updatedAt) ||
                    (Object.hasOwn(row, 'url') && row.url !== recordUrl) ||
                    !exactObservation(row.properties, {
                        [names.request]: requestId, [names.status]: 'pending',
                        [names.reservedAt]: String(pin.reservedAtMs), [names.record]: record,
                        intake_row_key: 'r-' + requestId,
                        ...(Object.hasOwn(row.properties, 'hs_object_id') && { hs_object_id: pin.objectId }),
                        ...(Object.hasOwn(row.properties, 'hs_createdate') && { hs_createdate: row.createdAt }),
                        ...(Object.hasOwn(row.properties, 'hs_lastmodifieddate') && { hs_lastmodifieddate: row.updatedAt }),
                    }) || !matchesRecord(record, pin, schema.target)) throw new Error();
                return { scope, coverage: 'complete', status: 'pending', requestId,
                    reservedAtMs: pin.reservedAtMs, records: [record] };
            } catch {
                throw new Error('Reservation unavailable');
            }
        },
    };
}
