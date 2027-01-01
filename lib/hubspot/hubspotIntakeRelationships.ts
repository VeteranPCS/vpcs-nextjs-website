import 'server-only';
import { z } from 'zod';
import { exactObservation } from './intakeReadback';

const id = z.string().regex(/^[1-9][0-9]{0,127}$/);
const key = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const typeId = z.number().int().positive();
const category = z.enum(['HUBSPOT_DEFINED', 'USER_DEFINED']);
const areaType = z.strictObject({ category, typeId });
const contactTypes = z.strictObject({ default: typeId, customer: typeId, agent: typeId });
const configSchema = z.strictObject({
    target: z.strictObject({ environment: z.literal('dev-test'), account: key, form: key, revision: key }),
    requestId: key, dealId: id, customerId: id, agentId: id, areaId: id,
    areaObjectType: z.string().regex(/^2-[1-9][0-9]{0,18}$/),
    forward: contactTypes, reverse: contactTypes, toArea: areaType, fromArea: areaType,
});
const association = z.strictObject({ category, typeId, label: z.string().trim().min(1).nullable() });
// Single-record association responses can include two explicit null hints.
// The requested endpoints and pinned type IDs establish direction in both formats.
const descriptor = z.union([
    association,
    association.extend({ fromObjectTypeId: z.null(), toObjectTypeId: z.null() }),
]);
const page = z.strictObject({
    results: z.array(z.strictObject({
        toObjectId: z.union([id, z.number().int().positive()]),
        associationTypes: z.array(descriptor).min(1),
    })).max(500),
    paging: z.strictObject({ next: z.strictObject({
        after: z.string().regex(/^[A-Za-z0-9_+=.~-]{1,512}$/), link: z.string().optional(),
    }) }).optional(),
});
const options = Object.freeze({ method: 'GET', redirect: 'error', cache: 'no-store' } as const);
export type IntakeRelationshipPins = z.infer<typeof configSchema>;
type Target = IntakeRelationshipPins['target'];
type Types = z.infer<typeof association>[];

// Trusted server inputs only. The transport must independently attest visibility
// and isolation, reject duplicate JSON keys and preserve exact record identifiers.
export interface IntakeRelationshipGet {
    readonly isolated: true;
    readonly boundTarget: Target;
    get(target: Target, url: string, init: typeof options): Promise<{
        target: Target;
        visibility: 'complete';
        response: Pick<Response, 'status' | 'url' | 'redirected' | 'headers' | 'json'>;
    }>;
}

function contact(types: Types | undefined, standard: number, role: number) {
    return types?.length === 2 && types.some(t => t.category === 'HUBSPOT_DEFINED' &&
        t.typeId === standard && t.label === null) && types.some(t => t.category === 'USER_DEFINED' &&
        t.typeId === role && t.label !== null);
}

function area(types: Types | undefined, pin: z.infer<typeof areaType>) {
    return exactObservation(types, [{ ...pin, label: null }]);
}

/** Association evidence only. Scalar Deal, Customer and current assignment
 * evidence remain independent. Never export other Deals on a shared endpoint. */
export async function readHubSpotIntakeRelationships(config: IntakeRelationshipPins, transport: IntakeRelationshipGet) {
    const held = { status: 'held' } as const;
    try {
        if (!exactObservation(config, config)) return held;
        const pins = configSchema.parse(config);
        const { target, requestId, dealId, customerId, agentId, areaId, areaObjectType, forward, reverse, toArea, fromArea } = pins;
        Object.freeze(target);
        const codes = [forward.customer, forward.agent, reverse.customer, reverse.agent];
        if (customerId === agentId || new Set(codes).size !== codes.length ||
            forward.default === reverse.default || exactObservation(toArea, fromArea)) return held;
        const get = transport.get;
        const current = () => transport.isolated === true && transport.get === get &&
            exactObservation(transport.boundTarget, target) && exactObservation(config, pins);

        let hasDirectionFields: boolean | undefined;
        async function list(from: string, sourceId: string, to: string) {
            const rows = new Map<string, Types>();
            const cursors = new Set<string>();
            const url = new URL('https://api.hubapi.com/crm/v4/objects/' + from + '/' + sourceId + '/associations/' + to);
            url.searchParams.set('limit', '500');
            for (let i = 0; i < 20; i++) {
                if (!current()) throw new Error();
                const result = await get.call(transport, target, url.href, options);
                const { response } = result;
                const valid = () => current() && result.visibility === 'complete' && exactObservation(result.target, target) &&
                    response.status === 200 && response.redirected === false && response.url === url.href &&
                    /^application\/json(?:\s*;\s*charset\s*=\s*(?:"utf-8"|utf-8))?$/i.test(response.headers.get('content-type') ?? '');
                if (!valid()) throw new Error();
                const raw: unknown = await response.json();
                if (!valid() || !exactObservation(raw, raw)) throw new Error();
                const body = page.parse(raw);
                if (!exactObservation(raw, body)) throw new Error();
                for (const row of body.results) {
                    const other = String(row.toObjectId);
                    if (rows.has(other)) throw new Error();
                    // Project only after validating the entire unmodified page.
                    const types = row.associationTypes.map(type => {
                        const detailed = 'fromObjectTypeId' in type;
                        hasDirectionFields ??= detailed;
                        if (detailed !== hasDirectionFields) throw new Error();
                        return { category: type.category, typeId: type.typeId, label: type.label };
                    });
                    rows.set(other, types);
                }
                if (!Object.hasOwn(body, 'paging')) return rows;
                const after = body.paging?.next.after;
                if (!after || cursors.has(after)) throw new Error();
                cursors.add(after);
                url.searchParams.set('after', after);
            }
            throw new Error();
        }

        const contacts = await list('deals', dealId, 'contacts');
        if (contacts.size !== 2 || !contact(contacts.get(customerId), forward.default, forward.customer) ||
            !contact(contacts.get(agentId), forward.default, forward.agent)) return held;
        const areas = await list('deals', dealId, areaObjectType);
        if (areas.size !== 1 || !area(areas.get(areaId), toArea)) return held;
        if (!contact((await list('contacts', customerId, 'deals')).get(dealId), reverse.default, reverse.customer) ||
            !contact((await list('contacts', agentId, 'deals')).get(dealId), reverse.default, reverse.agent) ||
            !area((await list(areaObjectType, areaId, 'deals')).get(dealId), fromArea) || !current()) return held;

        const deal = ['deal', dealId] as const;
        const links = ([
            ['contact', customerId, 'customer', 'customer-referral'],
            ['contact', agentId, 'assigned-agent', 'assigned-referral'],
            ['area', areaId, 'transaction-area', 'transaction-referral'],
        ] as const).flatMap(([kind, other, role, inverse]) => [
            { requestId, from: deal, role, to: [kind, other] },
            { requestId, from: [kind, other], role: inverse, to: deal },
        ]);
        return { status: 'partial', target, requestId,
            coverage: { forward: 'complete', reverse: 'complete' }, links } as const;
    } catch {
        return held;
    }
}
