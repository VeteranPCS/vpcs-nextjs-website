import 'server-only';
import { z } from 'zod';
import type { DurableClaimTransport } from './durableClaim';
import { createHubSpotClaimLookup, type ClaimLookupGet } from './hubspotClaimLookup';
import type { ReservationCreatePort } from './hubspotReservationCreate';
import { exactObservation } from './intakeReadback';
import type { NativeSubmissionPin } from './nativeSubmission';

type Lookup = Parameters<DurableClaimTransport['create']>[0];
type Port = ClaimLookupGet & Pick<DurableClaimTransport['custody'], 'createOnce'> &
    Pick<ReservationCreatePort, 'post'>;

function requireMatch(ok: unknown): asserts ok {
    if (!ok) throw new Error('Claim insert uncertain');
}

// One instance per initial selected-agent invocation. The server supplies the
// independently retained native pin and the schema of the shared request object.
// Custody and strong reads belong to the port. Only durableClaim releases a proposal.
export function createHubSpotClaimTransport(
    lookup: Lookup, native: NativeSubmissionPin, reservation: ReservationCreatePort['approved'], port: Port,
): DurableClaimTransport {
    let acknowledgedId: string | undefined;
    const read = createHubSpotClaimLookup(lookup, {
        get authenticated() { return port.authenticated; },
        get isolated() { return port.isolated; },
        get boundIndex() { return port.boundIndex; },
        inspect: () => port.inspect(),
        readMarker: key => port.readMarker(key),
        async get(key, href, options) {
            requireMatch(current());
            const result = await get.call(port, key, href, options);
            const { response } = result;
            requireMatch(current());
            return { receipt: result.receipt, response: {
                get status() { return response.status; },
                get redirected() { return response.redirected; },
                get headers() { return response.headers; },
                get url() { return response.url; },
                async json() {
                    const body = await response.json();
                    requireMatch(current() && response === result.response && exactObservation(body, body) &&
                        (!acknowledgedId || body.id === acknowledgedId));
                    return body;
                },
            } };
        },
    });
    const input = { lookup, native, reservation };
    requireMatch(exactObservation(input, input));
    const snapshot = structuredClone(input);
    const { index, requestId } = snapshot.lookup;
    const { objectType, requestProperty, evidenceProperty } = index;
    const { target, properties, ownerProperty, attemptProperty, uiDomain } = snapshot.reservation;
    const reserved = [properties.request, properties.status, properties.reservedAt, properties.record,
        ownerProperty, attemptProperty];
    const { inspect, readMarker, createOnce, post, get } = port;
    const current = () => exactObservation(input, snapshot) && port.isolated === true &&
        port.authenticated === true && exactObservation(port.boundIndex, index) &&
        port.inspect === inspect && port.readMarker === readMarker && port.createOnce === createOnce &&
        port.post === post && port.get === get;
    requireMatch(current() && target.environment === 'dev-test' && target.account === index.account &&
        target.form && target.revision && exactObservation(native.target, target) && native.requestId === requestId &&
        reservation.objectType === objectType && reservation.schemaRevision === index.revision &&
        reserved.every(name => typeof name === 'string' && /^[a-z][a-z0-9_]{0,99}$/.test(name)) &&
        new Set([...reserved, requestProperty, evidenceProperty, 'intake_row_key']).size === 9 &&
        (!Object.hasOwn(reservation, 'uiDomain') || uiDomain === 'app.hubspot.com' || uiDomain === 'app-na2.hubspot.com'));
    const url = 'https://api.hubapi.com/crm/v3/objects/' + objectType;
    const attestation = { ...index, purpose: 'dedicated-request-claims', unique: true, writable: true, immutable: true };
    let metadata: Awaited<ReturnType<typeof inspect>> | undefined;
    let attempted = false;
    let winner: string | undefined;
    let marker: Awaited<ReturnType<typeof readMarker>> | undefined;
    let spent = false;
    const ready = () => current() && exactObservation(metadata, attestation);

    return {
        read,
        async inspect() {
            requireMatch(current());
            metadata = await inspect.call(port);
            requireMatch(ready());
            return metadata;
        },
        custody: {
            async createOnce(key, evidence) {
                if (attempted) return null;
                attempted = true;
                try {
                    requireMatch(ready() && key === requestId && typeof evidence === 'string');
                    const saved = JSON.parse(evidence);
                    const { holderId, retained } = saved.claim;
                    const { originalSelection, customerBinding, retainedBinding } = snapshot.native;
                    const plan = JSON.parse(retained);
                    requireMatch(z.uuidv4().safeParse(holderId).success &&
                        evidence === JSON.stringify(saved) && exactObservation(saved, {
                            index, native: snapshot.native, claim: { holderId, retained, originalSelection, customerBinding },
                        }) && plan.kind === 'plan' && plan.attempt === 1 && plan.referral.route === 'selected-agent' &&
                        plan.binding.requestId === key && exactObservation(plan.binding.identity, target) &&
                        JSON.stringify(plan.binding) === retainedBinding && JSON.stringify(plan) === retained);
                    const result = await createOnce.call(port, key, evidence);
                    if (ready() && result === evidence) winner = evidence;
                    return winner ?? null;
                } catch {
                    throw new Error('Claim custody uncertain');
                }
            },
            async readMarker(key) {
                requireMatch(current() && key === requestId);
                const original = winner;
                const observed = await readMarker.call(port, key);
                requireMatch(current());
                if (original) {
                    requireMatch(exactObservation(observed, { coverage: 'complete', records: [original] }));
                    marker = observed;
                }
                return observed;
            },
        },
        async create(key, evidence) {
            if (spent) return null;
            spent = true;
            try {
                const valid = () => ready() && exactObservation(key, snapshot.lookup) && !!winner &&
                    evidence === winner && exactObservation(marker, { coverage: 'complete', records: [evidence] });
                requireMatch(valid());
                const fields = {
                    [requestProperty]: requestId, [evidenceProperty]: evidence, intake_row_key: 'c-' + requestId,
                };
                const response = await post.call(port, url, Object.freeze({
                    method: 'POST', redirect: 'error', cache: 'no-store',
                    headers: Object.freeze({ 'Content-Type': 'application/json' }), body: JSON.stringify({ properties: fields }),
                }));
                requireMatch(valid() && response.url === url && response.redirected === false);
                if (response.status === 409) return null;
                const acknowledged = () => valid() && response.url === url && response.redirected === false &&
                    response.status === 201 && /^application\/json(?:;\s*charset=utf-8)?$/i.test(
                        response.headers.get('content-type') ?? '');
                requireMatch(acknowledged());
                const body = await response.json();
                requireMatch(acknowledged() && exactObservation(body, body));
                const row = z.strictObject({
                    id: z.string().regex(/^[1-9][0-9]{0,19}$/), archived: z.literal(false),
                    createdAt: z.iso.datetime(), updatedAt: z.iso.datetime(), properties: z.record(z.string(), z.string()),
                    url: z.string().optional(),
                }).parse(body);
                const domain = uiDomain ?? 'app.hubspot.com';
                requireMatch(exactObservation(body, row) && Date.parse(row.createdAt) <= Date.parse(row.updatedAt) &&
                    (!Object.hasOwn(row, 'url') || row.url ===
                        `https://${domain}/contacts/${index.account}/record/${objectType}/${row.id}`) &&
                    exactObservation(row.properties, {
                        ...fields,
                        ...(Object.hasOwn(row.properties, 'hs_object_id') && { hs_object_id: row.id }),
                        ...(Object.hasOwn(row.properties, 'hs_createdate') && { hs_createdate: row.createdAt }),
                        ...(Object.hasOwn(row.properties, 'hs_lastmodifieddate') && { hs_lastmodifieddate: row.updatedAt }),
                    }));
                acknowledgedId = row.id;
                return evidence;
            } catch {
                throw new Error('Claim insert uncertain');
            }
        },
    };
}
