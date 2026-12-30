import 'server-only';
import { z } from 'zod';
import type { DurableClaimTransport } from './durableClaim';
import { exactObservation } from './intakeReadback';

type Read = DurableClaimTransport['read'];
type Lookup = Parameters<Read>[0];
const key = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/);
const property = z.string().regex(/^[a-z][a-z0-9_]{0,127}$/)
    .refine(name => !/^(hs_|hubspot_|createdate$|lastmodifieddate$|constructor$|intake_row_key$)/.test(name));
const scope = z.strictObject({
    requestId: key,
    index: z.strictObject({
        environment: z.literal('dev-test'), account: key, objectType: z.string().regex(/^2-[1-9][0-9]*$/),
        requestProperty: property, evidenceProperty: property, revision: key,
    }).refine(i => i.requestProperty !== i.evidenceProperty),
});
const text = z.string().refine(value => value.trim().length > 0);
const markerSchema = z.strictObject({
    index: scope.shape.index,
    native: z.strictObject({
        requestId: key, submissionKey: text, originalSelection: text, customerBinding: text,
        retainedBinding: text, retainedAcceptance: text.optional(),
        target: z.strictObject({ environment: z.literal('dev-test'), account: key, form: text, revision: text }),
    }),
    claim: z.strictObject({ holderId: key, originalSelection: text, retained: text, customerBinding: text }),
});
const options = Object.freeze({ method: 'GET', redirect: 'error', cache: 'no-store' } as const);

// Trusted server boundary. Authenticate and independently bind the actual account,
// bound the single GET, reject duplicate JSON keys and attest consistency per read.
export interface ClaimLookupGet {
    readonly authenticated: true;
    readonly isolated: true;
    readonly boundIndex: Lookup['index'];
    inspect: DurableClaimTransport['inspect'];
    readMarker: DurableClaimTransport['custody']['readMarker'];
    get(pin: Lookup, url: string, init: typeof options): Promise<{
        receipt: Lookup & { coverage: 'complete'; consistency: 'strong' };
        response: Pick<Response, 'status' | 'url' | 'redirected' | 'headers' | 'json'>;
    }>;
}

function requireMatch(ok: unknown): asserts ok {
    if (!ok) throw new Error('Claim lookup uncertain');
}

// Pin one approved request before returning the read-only transport member.
// A miss cannot establish absence. Independent reconciliation validates the plan.
export function createHubSpotClaimLookup(config: Lookup, reader: ClaimLookupGet): Read {
    requireMatch(exactObservation(config, config));
    const parsed = scope.safeParse(config);
    requireMatch(parsed.success);
    const index = Object.freeze(parsed.data.index);
    const { requestId } = parsed.data;
    const pin = Object.freeze({ index, requestId });
    const { inspect, readMarker, get } = reader;
    const url = new URL('https://api.hubapi.com/crm/v3/objects/' + index.objectType + '/' + requestId);
    url.searchParams.set('idProperty', index.requestProperty);
    url.searchParams.set('properties', [index.requestProperty, index.evidenceProperty, 'intake_row_key'].join(','));

    return async lookup => {
        try {
            const current = () => exactObservation(config, pin) && exactObservation(lookup, pin) &&
                reader.authenticated === true && reader.isolated === true && exactObservation(reader.boundIndex, index) &&
                reader.inspect === inspect && reader.readMarker === readMarker && reader.get === get;
            requireMatch(current());
            const metadata = await inspect.call(reader);
            const capable = () => current() && exactObservation(metadata, {
                ...index, purpose: 'dedicated-request-claims', unique: true, writable: true, immutable: true,
            });
            requireMatch(capable());
            const marker = await readMarker.call(reader, requestId);
            requireMatch(capable() && exactObservation(marker, marker));
            const evidence = marker.records[0];
            const consistent = () => capable() && exactObservation(marker, { coverage: 'complete', records: [evidence] });
            requireMatch(consistent() && typeof evidence === 'string');
            const saved = JSON.parse(evidence);
            requireMatch(markerSchema.safeParse(saved).success);
            const { native, claim } = saved;
            requireMatch(JSON.stringify(saved) === evidence && exactObservation(saved, { index, native, claim }) &&
                native.requestId === requestId && native.target.environment === index.environment &&
                native.target.account === index.account && native.originalSelection === claim.originalSelection &&
                native.customerBinding === claim.customerBinding &&
                consistent());

            const result = await get.call(reader, pin, url.href, options);
            const response = result.response;
            const valid = () => consistent() && result.response === response &&
                exactObservation(result.receipt, { ...pin, coverage: 'complete', consistency: 'strong' }) &&
                response.status === 200 && response.redirected === false && response.url === url.href &&
                /^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i.test(
                    response.headers.get('content-type')?.trim() ?? '');
            requireMatch(valid());
            const body = await response.json();
            requireMatch(valid() && exactObservation(body, body) && body.archived === false &&
                typeof body.id === 'string' && /^[1-9][0-9]*$/.test(body.id) &&
                Object.keys(body).every(k => ['archived', 'id', 'properties', 'createdAt', 'updatedAt', 'url'].includes(k)) &&
                exactObservation(body.properties, {
                    [index.requestProperty]: requestId, [index.evidenceProperty]: evidence, intake_row_key: 'c-' + requestId,
                    ...('hs_object_id' in body.properties && { hs_object_id: body.id }),
                    ...Object.fromEntries(['hs_createdate', 'hs_lastmodifieddate']
                        .filter(k => typeof body.properties[k] === 'string').map(k => [k, body.properties[k]])),
                }));
            return Object.freeze({ ...pin, coverage: 'complete' as const, records: Object.freeze([evidence]) });
        } catch {
            throw new Error('Claim lookup uncertain');
        }
    };
}
