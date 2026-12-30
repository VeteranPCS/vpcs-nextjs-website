import 'server-only';
import { z } from 'zod';
import { decideAgentAttempt, type AgentClaimEvidence } from './attemptDecision';
import type { claimSelectedAgent, SelectedAgentClaim } from './claimSelectedAgent';
import type { InitialReadPins } from './hubspotInitialReadback';
import { exactObservation, initialAgentLifecycle, type CustomerExpectation } from './intakeReadback';

type Proposal = Awaited<ReturnType<typeof claimSelectedAgent>>;
type Directory = NonNullable<Parameters<typeof decideAgentAttempt>[5]>;
type Pins = {
    uniqueDealProperty: string;
    lifecycle: InitialReadPins['lifecycle'];
    relationships: Omit<InitialReadPins['relationships'], 'dealId'>;
};
const key = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const id = z.string().regex(/^[1-9][0-9]{0,127}$/);
const target = z.strictObject({ environment: z.literal('dev-test'), account: key, form: key, revision: key });
const typeId = z.number().int().positive();
const contacts = z.strictObject({ default: typeId, customer: typeId, agent: typeId });
const area = z.strictObject({ category: z.enum(['HUBSPOT_DEFINED', 'USER_DEFINED']), typeId });
const pinsSchema = z.strictObject({
    uniqueDealProperty: z.string().regex(/^[a-z][a-z0-9_]{0,127}$/)
        .refine(name => !/^(hs_|hubspot_|dealname$|createdate$|closedate$|pipeline$|dealstage$|amount$|constructor$|vpcs_agent_acceptance_status$|vpcs_destination_state$)/.test(name)),
    lifecycle: z.strictObject({ target, service: z.literal('agent'), pipeline: key, stage: key }),
    relationships: z.strictObject({
        target, requestId: key, customerId: id, agentId: id, areaId: id,
        areaObjectType: z.string().regex(/^2-[1-9][0-9]{0,18}$/),
        forward: contacts, reverse: contacts, toArea: area, fromArea: area,
    }),
});

// Server inputs only. The issuer must supply the live invocation independently
// of the persisted winner. This pure builder cannot consume or renew a grant.
// The configured mapping and freshly verified unique property / role pins must agree.
export function buildSelectedAgentDealCreate(
    proposal: Proposal, invocationId: string, grant: AgentClaimEvidence, winner: SelectedAgentClaim,
    customer: CustomerExpectation, directory: Directory, configured: Pins, verified: Pins,
) {
    try {
        const input = { proposal, invocationId, grant, winner, customer, directory, configured, verified };
        if (!exactObservation(input, input) || !proposal || proposal === 'hold' ||
            grant.status !== 'initial-grant' || !exactObservation(verified, configured)) return 'hold';
        const { uniqueDealProperty, lifecycle, relationships } = pinsSchema.parse(configured);
        const { requestId, customerId, agentId, areaId, forward, reverse, toArea, fromArea } = relationships;
        const { originalSelection, retained, customerBinding } = proposal;
        const plan = JSON.parse(retained);
        if (JSON.stringify(plan) !== retained || !exactObservation(winner, {
            holderId: invocationId, originalSelection, retained, customerBinding,
        }) || directory.originalSelection !== originalSelection || grant.retained !== retained ||
            grant.customerBinding !== customerBinding || !exactObservation(lifecycle.target, relationships.target) ||
            !exactObservation(plan.binding.identity, lifecycle.target) || plan.binding.requestId !== requestId ||
            plan.request.context.state !== 'CO' || plan.referral.agent?.id !== agentId ||
            plan.referral.area?.id !== areaId || customer.contactId !== customerId ||
            decideAgentAttempt(plan, invocationId, grant, customer, undefined, directory) !== 'propose-first-write')
            return 'hold';

        const ownerId = id.parse(plan.binding.regionalOwner?.ownerId);
        if (!exactObservation(proposal, {
            kind: 'propose-first-write', originalSelection, retained, customerBinding,
            initialDeal: { ...initialAgentLifecycle, state: 'CO', ownerId },
        })) return 'hold';
        const association = (associationCategory: typeof toArea.category, associationTypeId: number) =>
            ({ associationCategory, associationTypeId });
        const roles = [
            association('HUBSPOT_DEFINED', forward.default), association('HUBSPOT_DEFINED', reverse.default),
            association('USER_DEFINED', forward.customer), association('USER_DEFINED', forward.agent),
            association('USER_DEFINED', reverse.customer), association('USER_DEFINED', reverse.agent),
            association(toArea.category, toArea.typeId), association(fromArea.category, fromArea.typeId),
        ];
        if (new Set(roles.map(t => t.associationCategory + '/' + t.associationTypeId)).size !== roles.length)
            return 'hold';
        const contact = (contactId: string, role: number) => ({
            to: { id: contactId },
            types: [association('HUBSPOT_DEFINED', forward.default), association('USER_DEFINED', role)],
        });
        return Object.freeze({
            method: 'POST', path: '/crm/v3/objects/deals', target: Object.freeze(lifecycle.target),
            body: JSON.stringify({
                properties: {
                    [uniqueDealProperty]: requestId, dealname: plan.referral.title, hubspot_owner_id: ownerId,
                    pipeline: lifecycle.pipeline, dealstage: lifecycle.stage,
                    vpcs_agent_acceptance_status: 'pending', vpcs_destination_state: 'co',
                },
                associations: [
                    contact(customerId, forward.customer), contact(agentId, forward.agent),
                    { to: { id: areaId }, types: [association(toArea.category, toArea.typeId)] },
                ],
            }),
        } as const);
    } catch {
        return 'hold';
    }
}
