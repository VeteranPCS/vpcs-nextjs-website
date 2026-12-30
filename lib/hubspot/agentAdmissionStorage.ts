import 'server-only';
import type { AttemptCustody } from './durableClaim';
import type { SubmissionReservations } from './submissionHandoff';
import { z } from 'zod';
import { agentAdmissionReceipt } from './agentAdmissionReceipt';
import type { ReservationCreatePort } from './hubspotReservationCreate';
import type { DealReadGet } from './hubspotDealReadback';
import { exactObservation } from './intakeReadback';

const key = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/);
const schema = z.strictObject({
    target: z.strictObject({ environment: z.literal('dev-test'), account: key, form: key, revision: key }),
    objectType: z.string().regex(/^2-[1-9]\d{0,18}$/), schemaRevision: key,
    uiDomain: z.enum(['app.hubspot.com', 'app-na2.hubspot.com']),
    uniqueDealProperty: z.string().regex(/^(?!hs_|hubspot_|constructor$|dealname$|createdate$|closedate$|pipeline$|dealstage$|amount$|vpcs_agent_acceptance_status$|vpcs_destination_state$)[a-z][a-z0-9_]{0,127}$/),
});
const utc = z.iso.datetime().refine(s => !s.startsWith('0000-') &&
    /T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(s) && Number.isFinite(Date.parse(s)));
const row = z.strictObject({
    id: z.string().regex(/^[1-9]\d{0,19}$/), archived: z.literal(false), createdAt: utc, updatedAt: utc,
    url: z.string().optional(), properties: z.record(z.string(), z.string()),
});
type Binding = z.infer<typeof schema>;
type Reply = Awaited<ReturnType<ReservationCreatePort['post']>>;
type Admission = Parameters<typeof agentAdmissionReceipt>;

// Independently verified three-property profile. The port owns authentication,
// permissions, duplicate-key rejection and single-attempt transport semantics.
interface AdmissionReadPort extends Pick<ReservationCreatePort,
    'authenticated' | 'isolated' | 'restricted' | 'immutable' | 'unique' | 'uniqueAttempt'>,
    Pick<DealReadGet, 'boundTarget' | 'uniqueDealProperty'> {
    readonly bound: Binding;
    get(...args: Parameters<ReservationCreatePort['get']>): Promise<{
        binding: Binding; consistency: 'strong'; version: string; response: Reply;
    }>;
}

// Separate permanent journals. Admission custody must atomically exclude both
// request and attempt, independently of the remote reservation being created.
export interface AdmissionPort extends AdmissionReadPort, Pick<ReservationCreatePort, 'post'> {
    readonly dispatch: SubmissionReservations;
    readonly acknowledgments: AttemptCustody;
}
type RecoveryPort = AdmissionReadPort & {
    readonly dispatch: Pick<SubmissionReservations, 'readMarker'>;
    readonly acknowledgments: Pick<AttemptCustody, 'readMarker'>;
};

function storage(config: Binding, version: string, port: RecoveryPort, admission: Admission, writer?: AdmissionPort) {
    try {
        if (!exactObservation(config, config) || !key.safeParse(version).success) return 'hold';
        const pin = schema.parse(config);
        const { get, dispatch, acknowledgments } = port;
        const post = writer?.post;
        const acquire = writer?.dispatch.createOnce;
        const retain = writer?.acknowledgments.createOnce;
        const readDispatch = dispatch.readMarker;
        const readAck = acknowledgments.readMarker;
        if (dispatch === acknowledgments || typeof readDispatch !== 'function' || typeof readAck !== 'function' ||
            (writer && (!post || !acquire || !retain))) return 'hold';
        const receipt = agentAdmissionReceipt(...admission);
        if (receipt === 'hold' || !exactObservation(admission[0].draft.target, pin.target)) return 'hold';
        const properties = receipt;
        let intact = true;
        const valid = () => {
            intact &&= exactObservation(config, pin) && exactObservation(port.bound, pin) &&
                exactObservation(port.boundTarget, pin.target) && port.uniqueDealProperty === pin.uniqueDealProperty &&
                port.authenticated === true && port.isolated === true && port.restricted === true &&
                port.unique === true && port.uniqueAttempt === true && port.immutable === true &&
                port.get === get && port.dispatch === dispatch && port.acknowledgments === acknowledgments &&
                dispatch.readMarker === readDispatch && acknowledgments.readMarker === readAck &&
                writer?.post === post && writer?.dispatch.createOnce === acquire && writer?.acknowledgments.createOnce === retain &&
                exactObservation(agentAdmissionReceipt(...admission), properties);
            return intact;
        };
        if (!valid()) return 'hold';
        const url = 'https://api.hubapi.com/crm/v3/objects/' + pin.objectType;
        const lookup = new URL(url + '/' + properties.intake_row_key);
        lookup.searchParams.set('idProperty', 'intake_row_key');
        lookup.searchParams.set('properties', 'intake_row_key,attempt,payload');
        const options = { redirect: 'error', cache: 'no-store' } as const;

        async function verify(response: Reply, href: string, status: number) {
            const ok = () => valid() && response.status === status && response.url === href &&
                response.redirected === false && !response.headers.has('content-range') &&
                /^application\/json(?:;\s*charset=utf-8)?$/i.test(response.headers.get('content-type') ?? '');
            if (!ok()) return null;
            const body: unknown = await response.json();
            if (!ok() || !exactObservation(body, body)) return null;
            const parsed = row.parse(body);
            const { id, createdAt, updatedAt, properties: meta } = parsed;
            if (!exactObservation(body, parsed) || Date.parse(createdAt) > Date.parse(updatedAt) ||
                (Object.hasOwn(parsed, 'url') && parsed.url !==
                    'https://' + pin.uiDomain + '/contacts/' + pin.target.account + '/record/' + pin.objectType + '/' + id) ||
                !exactObservation(meta, {
                    ...properties,
                    ...(Object.hasOwn(meta, 'hs_object_id') && { hs_object_id: id }),
                    ...(Object.hasOwn(meta, 'hs_createdate') && { hs_createdate: createdAt }),
                    ...(Object.hasOwn(meta, 'hs_lastmodifieddate') && { hs_lastmodifieddate: updatedAt }),
                })) return null;
            return { id, createdAt, updatedAt };
        }

        const requestId = admission[0].approval.requestId;
        const marker = JSON.stringify({ pin, properties });
        const owned = async () => exactObservation(await readDispatch.call(dispatch, requestId),
            { coverage: 'complete', records: [marker] }) && valid();
        let acknowledged: string | undefined;
        async function compare() {
            try {
                if (!valid() || !await owned()) return 'hold' as const;
                const result = await get.call(port, lookup.href, Object.freeze({ ...options, method: 'GET' }));
                const current = () => valid() && result.consistency === 'strong' && result.version === version &&
                    exactObservation(result.binding, pin);
                if (!current()) return 'hold' as const;
                const found = await verify(result.response, lookup.href, 200);
                if (!found || !current()) return 'hold' as const;
                const expected = JSON.stringify({ marker, physical: found });
                const ack = await readAck.call(acknowledgments, requestId);
                if (!current() || (acknowledged && acknowledged !== expected)) return 'hold' as const;
                // A logical match without durable physical custody cannot feed native recovery.
                if (exactObservation(ack, { coverage: 'complete', records: [] })) return 'hold-unbound-match' as const;
                if (!exactObservation(ack, { coverage: 'complete', records: [expected] })) return 'hold' as const;
                return { coverage: 'complete', records: [properties] } as const;
            } catch {
                return 'hold' as const;
            }
        }

        let spent = false;
        return Object.freeze({
            async createOnce() {
                if (spent) return 'hold' as const;
                spent = true;
                let dispatched = false;
                try {
                    if (!valid() || !writer || !post || !acquire || !retain ||
                        await acquire.call(dispatch, requestId, properties.attempt, marker) !== marker ||
                        !valid() || !await owned()) return 'hold' as const;
                    dispatched = true;
                    if (!valid()) return 'hold' as const;
                    const reply = await post.call(writer, url, Object.freeze({
                        ...options, method: 'POST', headers: Object.freeze({ 'Content-Type': 'application/json' }),
                        body: JSON.stringify({ properties }),
                    }));
                    if (valid() && reply.url === url && reply.redirected === false && reply.status === 409)
                        return 'collision' as const;
                    const created = await verify(reply, url, 201);
                    if (!created || !valid()) return 'uncertain' as const;
                    acknowledged = JSON.stringify({ marker, physical: created });
                    if (await retain.call(acknowledgments, requestId, acknowledged) !== acknowledged || !valid())
                        return 'uncertain' as const;
                    return typeof (await compare()) === 'object' ? 'reserved' as const : 'uncertain' as const;
                } catch {
                    return dispatched ? 'uncertain' as const : 'hold' as const;
                }
            },
            reconcile() {
                spent = true;
                return compare();
            },
        });
    } catch {
        return 'hold';
    }
}

export function createAgentAdmissionStorage(config: Binding, version: string, port: AdmissionPort, ...admission: Admission) {
    return storage(config, version, port, admission, port);
}

// No create capability or POST dependency on the restart path. An exact row
// after an unacknowledged write is comparison evidence only, never a grant.
export function recoverAgentAdmissionStorage(config: Binding, version: string, port: RecoveryPort, ...admission: Admission) {
    const reader = storage(config, version, port, admission);
    return reader === 'hold' ? reader : Object.freeze({ reconcile: reader.reconcile });
}
