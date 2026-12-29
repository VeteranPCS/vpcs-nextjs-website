import 'server-only';
import { z } from 'zod';
import { exactObservation } from './intakeReadback';

const key = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const id = z.string().regex(/^[1-9][0-9]{0,127}$/);
const targetSchema = z.strictObject({
    environment: z.literal('dev-test'), account: key, form: key, revision: key,
});
const requestSchema = z.strictObject({
    requestId: key, dealId: id, title: z.string().refine(s => !!s && s.trim() === s), owner: id,
});
const configSchema = z.strictObject({
    target: targetSchema,
    requestProperty: z.string().regex(/^[a-z][a-z0-9_]{0,127}$/)
        .refine(name => !/^(hs_|hubspot_|dealname$|createdate$|closedate$|pipeline$|dealstage$|amount$)/.test(name)),
    expected: requestSchema,
});
type Target = Readonly<z.infer<typeof targetSchema>>;
type Deal = Readonly<z.infer<typeof requestSchema>>;
export type DealReadConfig = Readonly<{ target: Target; requestProperty: string; expected: Deal }>;
const options = Object.freeze({ method: 'GET', redirect: 'error', cache: 'no-store' } as const);
const json = /^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i;

/** Trusted server reader independently verifies account isolation and unique Deal
 * property provisioning. Its JSON decoder must reject duplicate keys. No retries. */
export interface DealReadGet {
    readonly isolated: true;
    readonly boundTarget: Target;
    readonly uniqueDealProperty: string;
    get(target: Target, url: string, init: typeof options): Promise<{
        target: Target;
        response: Pick<Response, 'status' | 'url' | 'redirected' | 'headers' | 'json'>;
    }>;
}

export type DealReadResult =
    | { status: 'held' }
    | { status: 'partial'; target: Target; deal: Deal };

/** A single active Deal projection. No Customer, assignment, service, lifecycle
 * or association proof. A miss is never evidence of permission to create. */
export async function readHubSpotDeal(config: DealReadConfig, transport: DealReadGet): Promise<DealReadResult> {
    const held = { status: 'held' } as const;
    try {
        if (!exactObservation(config, config)) return held;
        const pin = configSchema.parse(config);
        const target = Object.freeze(pin.target);
        const expected = Object.freeze(pin.expected);
        const property = pin.requestProperty;
        Object.freeze(pin);
        const get = transport.get;
        const current = () => transport.isolated === true && transport.get === get &&
            transport.uniqueDealProperty === property && exactObservation(transport.boundTarget, target) &&
            exactObservation(config, pin);
        if (!current()) return held;
        const url = new URL('https://api.hubapi.com/crm/v3/objects/deals/' + encodeURIComponent(expected.requestId));
        url.searchParams.set('idProperty', property);
        url.searchParams.set('properties', [property, 'dealname', 'hubspot_owner_id'].join(','));
        const result = await get.call(transport, target, url.href, options);
        const response = result.response;
        const valid = () => current() && exactObservation(result.target, target) &&
            response.status === 200 && response.redirected === false && response.url === url.href &&
            json.test(response.headers.get('content-type')?.trim() ?? '');
        if (!valid()) return held;
        const body: unknown = await response.json();
        if (!valid() || !exactObservation(body, body)) return held;

        // HubSpot can include system metadata in addition to the requested properties.
        const record = z.strictObject({
            id, archived: z.literal(false), createdAt: z.string().datetime().optional(),
            updatedAt: z.string().datetime().optional(), url: z.string().optional(),
            properties: z.record(z.string(), z.string().nullable()),
        }).parse(body);
        const fields = record.properties;
        if (Object.hasOwn(fields, 'hs_object_id') && fields.hs_object_id !== record.id) return held;
        const deal = requestSchema.parse({
            dealId: record.id, requestId: fields[property], title: fields.dealname, owner: fields.hubspot_owner_id,
        });
        if (!exactObservation(deal, expected) || !valid()) return held;
        return { status: 'partial', target, deal: Object.freeze(deal) };
    } catch {
        // Never echo provider messages, request values or record data on failure.
        return held;
    }
}
