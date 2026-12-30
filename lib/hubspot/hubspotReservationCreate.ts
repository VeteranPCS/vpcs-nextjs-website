import 'server-only';
import { z } from 'zod';
import { regionalOwner } from './agentForm';
import type { ReservationGet } from './hubspotReservationProvider';
import { exactObservation } from './intakeReadback';
import type { SubmissionReservations } from './submissionHandoff';

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/);
const property = z.string().regex(/^(?!hs_|hubspot_|constructor$|createdate$|lastmodifieddate$)[a-z][a-z0-9_]{0,99}$/);
const decimal = z.string().regex(/^[1-9][0-9]{0,19}$/);
const uuid = z.uuidv4().lowercase();
const configSchema = z.strictObject({
    target: z.strictObject({ environment: z.literal('dev-test'), account: id, form: id, revision: id }),
    uiDomain: z.enum(['app.hubspot.com', 'app-na2.hubspot.com']).optional(),
    objectType: z.string().regex(/^2-[1-9][0-9]{0,18}$/), schemaRevision: id,
    properties: z.strictObject({ request: property, status: property, reservedAt: property, record: property }),
    attemptProperty: property, ownerProperty: property,
});
const pinSchema = z.strictObject({
    requestId: uuid, attempt: uuid, ownerId: decimal, reservedAtMs: z.number().int().positive(),
    version: id, reviewed: z.string().min(1), retainedBinding: z.string().min(1),
});
const utc = z.iso.datetime().refine(value => !value.startsWith('0000-') &&
    /T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value) && Number.isFinite(Date.parse(value)));
const rowSchema = z.strictObject({
    id: decimal, archived: z.literal(false), createdAt: utc, updatedAt: utc,
    url: z.string().optional(), properties: z.record(z.string(), z.string()),
});
type Config = z.infer<typeof configSchema>;
type Pin = z.infer<typeof pinSchema>;
type Reply = Awaited<ReturnType<ReservationGet['get']>>['response'];

// Independently authenticated server ports only. No automatic retries or redirects.
// Both unique constraints must apply atomically and the stored evidence must be immutable.
export interface ReservationCreatePort extends ReservationGet {
    readonly approved: Config;
    readonly authenticated: true;
    readonly uniqueAttempt: true;
    readonly immutable: true;
    post(url: string, init: Readonly<{
        method: 'POST'; redirect: 'error'; cache: 'no-store';
        headers: Readonly<{ 'Content-Type': 'application/json' }>; body: string;
    }>): Promise<Reply>;
}

function requireProof(ok: unknown): asserts ok {
    if (!ok) throw new Error('Reservation unavailable');
}

// Scope one store instance to one independently admitted, reviewed plan. A lost
// response consumes this invocation. Recovery must use independent lookup evidence.
export function createHubSpotReservationStore(
    config: Config, original: Pin, port: ReservationCreatePort,
): SubmissionReservations {
    try {
        requireProof(exactObservation(config, config) && exactObservation(original, original));
        const schema = configSchema.parse(config);
        const pin = pinSchema.parse(original);
        const { attemptProperty, ownerProperty, ...binding } = schema;
        const { target, properties: names } = binding;
        const { requestId, attempt, ownerId, reservedAtMs, version, reviewed, retainedBinding } = pin;
        const { post, get } = port;
        const valid = () => exactObservation(config, schema) && exactObservation(original, pin) &&
            port.authenticated === true && port.isolated === true && port.restricted === true &&
            port.unique === true && port.uniqueAttempt === true && port.immutable === true &&
            exactObservation(port.approved, schema) && exactObservation(port.bound, binding) &&
            port.post === post && port.get === get;
        requireProof(valid() && requestId !== attempt && (!Object.hasOwn(binding, 'uiDomain') || binding.uiDomain) &&
            new Set([...Object.values(names), attemptProperty, ownerProperty, 'intake_row_key']).size === 7);
        const { choice, originalSelection } = JSON.parse(reviewed);
        const selection = JSON.parse(originalSelection);
        const saved = JSON.parse(retainedBinding);
        const owner = regionalOwner.parse(selection.regionalOwner);
        requireProof(JSON.stringify({ choice, originalSelection }) === reviewed &&
            JSON.stringify(selection) === originalSelection && JSON.stringify(saved) === retainedBinding &&
            selection.verified === true && selection.transaction && selection.state === 'CO' && choice.state === 'CO' &&
            selection.requestId === requestId && saved.requestId === requestId && owner.requestId === requestId &&
            owner.account === target.account && owner.ownerId === ownerId && owner.state === 'CO' &&
            exactObservation(saved.regionalOwner, owner) && exactObservation(selection.identity, target) &&
            exactObservation(saved.identity, target) && saved.fields.vpcs_destination_state === 'co' &&
            saved.fields.vpcs_customer_intake_bucket === 'chose_an_agent');
        const record = JSON.stringify({ requestId, attempt, reviewed, retainedBinding });
        const properties = {
            [names.request]: requestId, [attemptProperty]: attempt, [names.status]: 'pending',
            [ownerProperty]: ownerId, [names.reservedAt]: String(reservedAtMs), [names.record]: record,
            intake_row_key: 'r-' + requestId,
        };
        const url = 'https://api.hubapi.com/crm/v3/objects/' + binding.objectType;
        const lookup = new URL(url + '/' + requestId);
        lookup.searchParams.set('idProperty', names.request);
        lookup.searchParams.set('properties', Object.keys(properties).join(','));

        async function verify(response: Reply, href: string, status: number) {
            const matches = () => valid() && response.status === status && response.url === href &&
                response.redirected === false && /^application\/json(?:;\s*charset=utf-8)?$/i.test(
                    response.headers.get('content-type') ?? '');
            requireProof(matches());
            const body: unknown = await response.json();
            requireProof(matches() && exactObservation(body, body));
            const row = rowSchema.parse(body);
            const domain = binding.uiDomain ?? 'app.hubspot.com';
            const meta = row.properties;
            requireProof(exactObservation(body, row) && Date.parse(row.createdAt) <= Date.parse(row.updatedAt) &&
                (!Object.hasOwn(row, 'url') || row.url ===
                    `https://${domain}/contacts/${target.account}/record/${binding.objectType}/${row.id}`) &&
                exactObservation(meta, {
                    ...properties,
                    ...(Object.hasOwn(meta, 'hs_object_id') && { hs_object_id: row.id }),
                    ...(Object.hasOwn(meta, 'hs_createdate') && { hs_createdate: row.createdAt }),
                    ...(Object.hasOwn(meta, 'hs_lastmodifieddate') && { hs_lastmodifieddate: row.updatedAt }),
                }));
            return row;
        }

        let spent = false;
        let winner: z.infer<typeof rowSchema> | undefined;
        return {
            async createOnce(key, ref, value) {
                if (spent) return null;
                spent = true;
                try {
                    if (!valid() || key !== requestId || ref !== attempt || value !== record) return null;
                    const response = await post.call(port, url, Object.freeze({
                        method: 'POST', redirect: 'error', cache: 'no-store',
                        headers: Object.freeze({ 'Content-Type': 'application/json' }), body: JSON.stringify({ properties }),
                    }));
                    const created = await verify(response, url, 201);
                    if (!valid()) return null;
                    winner = created;
                    return record;
                } catch {
                    return null;
                }
            },
            async readMarker(key) {
                try {
                    requireProof(valid() && key === requestId && winner);
                    const result = await get.call(port, lookup.href,
                        Object.freeze({ method: 'GET', redirect: 'error', cache: 'no-store' }));
                    const consistent = () => result.consistency === 'strong' && result.version === version &&
                        exactObservation(result.binding, binding);
                    requireProof(consistent());
                    const row = await verify(result.response, lookup.href, 200);
                    requireProof(valid() && consistent() && row.id === winner.id &&
                        row.createdAt === winner.createdAt && row.updatedAt === winner.updatedAt);
                    return { coverage: 'complete', records: [record] };
                } catch {
                    throw new Error('Reservation unavailable');
                }
            },
        };
    } catch {
        throw new Error('Invalid reservation binding');
    }
}
