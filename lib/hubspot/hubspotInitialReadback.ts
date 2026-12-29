import 'server-only';
import { z } from 'zod';
import { readHubSpotDeal, type DealReadConfig, type DealReadGet } from './hubspotDealReadback';
import {
    readHubSpotIntakeRelationships, type IntakeRelationshipGet, type IntakeRelationshipPins,
} from './hubspotIntakeRelationships';
import { exactObservation, initialAgentLifecycle, verifyInitialAgentReadback } from './intakeReadback';

const key = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const mapping = z.strictObject({
    target: z.strictObject({ environment: z.literal('dev-test'), account: key, form: key, revision: key }),
    service: z.literal('agent'), pipeline: key, stage: key,
});
const record = z.strictObject({
    id: z.string(), archived: z.literal(false), properties: z.record(z.string(), z.string().nullable()),
    createdAt: z.iso.datetime().optional(), updatedAt: z.iso.datetime().optional(), url: z.string().optional(),
});
const options = Object.freeze({ method: 'GET', redirect: 'error', cache: 'no-store' } as const);
const acceptance = 'vpcs_agent_acceptance_status';
const destination = 'vpcs_destination_state';
type Initial = Parameters<typeof verifyInitialAgentReadback>;

export type InitialReadPins = {
    deal: DealReadConfig;
    relationships: IntakeRelationshipPins;
    lifecycle: z.input<typeof mapping>;
};

// The independent reader supplies complete request-scoped collections and a
// current assignment. Neither a point GET nor the planned roles prove these.
export type InitialReadEvidence = {
    source: 'independent-readback';
    target: DealReadConfig['target'];
    requestId: string;
    coverage: { customers: 'complete'; deals: 'complete' };
    customers: readonly [{ stableKey: string; contactId: string }];
    deals: readonly [{ dealId: string; service: 'agent' }];
    assignment: { revision: string; agentId: string; status: 'eligible' };
};

export async function readHubSpotInitialObservation(
    plan: Initial[0], expected: Initial[1], pins: InitialReadPins, evidence: InitialReadEvidence,
    deals: DealReadGet, associations: IntakeRelationshipGet,
) {
    try {
        const supplied = { plan, expected, pins, evidence };
        if (!exactObservation(supplied, supplied) || !expected?.original || plan?.kind !== 'plan') return 'unverified';
        const snapshot = structuredClone(supplied);
        const { deal, relationships, lifecycle } = snapshot.pins;
        const { requestProperty, expected: scalar } = deal;
        const { target, pipeline, stage, service } = mapping.parse(lifecycle);
        const { requestId, dealId, title, owner } = scalar;
        const { original, customerKey, contactId } = expected;
        if (!exactObservation(lifecycle, { target, pipeline, stage, service }) ||
            !exactObservation(target, original.target) || !exactObservation(deal.target, target) ||
            !exactObservation(relationships.target, target) || requestProperty === acceptance || requestProperty === destination ||
            requestId !== expected.requestId || dealId !== expected.dealId || title !== original.title ||
            owner !== expected.ownerByRegion[original.region] || original.state !== 'CO' ||
            relationships.requestId !== requestId || relationships.dealId !== dealId ||
            relationships.customerId !== contactId || relationships.agentId !== original.agentId ||
            relationships.areaId !== original.areaId || !exactObservation(evidence, {
                source: 'independent-readback', target, requestId, coverage: { customers: 'complete', deals: 'complete' },
                customers: [{ stableKey: customerKey, contactId }], deals: [{ dealId, service }],
                assignment: { revision: original.assignmentRevision, agentId: original.agentId, status: 'eligible' },
            })) return 'unverified';

        const get = deals.get;
        const associationGet = associations.get;
        const current = () => exactObservation(supplied, snapshot) && deals.isolated === true &&
            associations.isolated === true && associations.get === associationGet && deals.get === get &&
            deals.uniqueDealProperty === requestProperty && exactObservation(deals.boundTarget, target) &&
            exactObservation(associations.boundTarget, target);
        if (!current()) return 'unverified';
        const scalarRead = await readHubSpotDeal(deal, deals);
        if (!current() || scalarRead.status !== 'partial') return 'unverified';
        const edges = await readHubSpotIntakeRelationships(relationships, associations);
        if (!current() || edges.status !== 'partial') return 'unverified';

        // Cross-check the same Deal by record ID, independently of the unique-key GET.
        const url = new URL('https://api.hubapi.com/crm/v3/objects/deals/' + dealId);
        url.searchParams.set('properties', [requestProperty, 'dealname', 'hubspot_owner_id', 'pipeline', 'dealstage',
            acceptance, destination].join(','));
        const result = await get.call(deals, Object.freeze(target), url.href, options);
        const { response } = result;
        const valid = () => current() && exactObservation(result.target, target) && response.url === url.href &&
            response.status === 200 && response.redirected === false &&
            /^application\/json(?:\s*;\s*charset\s*=\s*(?:"utf-8"|utf-8))?$/i.test(response.headers.get('content-type') ?? '');
        if (!valid()) return 'unverified';
        const raw: unknown = await response.json();
        if (!valid() || !exactObservation(raw, raw)) return 'unverified';
        const row = record.parse(raw);
        const fields = row.properties;
        if (!exactObservation(raw, row) || row.id !== dealId ||
            Object.hasOwn(fields, 'hs_object_id') && fields.hs_object_id !== dealId ||
            fields[requestProperty] !== requestId || fields.dealname !== title || fields.hubspot_owner_id !== owner ||
            fields.pipeline !== pipeline || fields.dealstage !== stage ||
            fields[acceptance] !== 'pending' || fields[destination] !== 'co') return 'unverified';

        const proof = snapshot.evidence;
        const observed = {
            source: proof.source, target: proof.target, requestId: proof.requestId,
            assignmentRevision: proof.assignment.revision,
            coverage: { ...proof.coverage, ...edges.coverage }, customers: proof.customers, links: edges.links,
            deals: [{ ...scalarRead.deal, service: proof.deals[0].service, ...initialAgentLifecycle, state: 'CO' }],
        };
        return verifyInitialAgentReadback(snapshot.plan, snapshot.expected, observed) === 'verified'
            ? observed : 'unverified';
    } catch {
        return 'unverified';
    }
}

export async function readHubSpotInitialReadback(
    ...input: Parameters<typeof readHubSpotInitialObservation>
): Promise<'verified' | 'unverified'> {
    return await readHubSpotInitialObservation(...input) === 'unverified' ? 'unverified' : 'verified';
}
