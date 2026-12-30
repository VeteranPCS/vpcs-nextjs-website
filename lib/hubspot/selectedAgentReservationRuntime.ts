import 'server-only';
import { createAgentReservationPost, type AgentReservationRuntime } from './agentReservationEndpoint';
import { createHubSpotReservationStore, type ReservationCreatePort } from './hubspotReservationCreate';
import { exactObservation } from './intakeReadback';

type StoreArgs = Parameters<typeof createHubSpotReservationStore>;
type Scope = Readonly<{ origin: string; config: StoreArgs[0]; pin: StoreArgs[1] }>;
type Approval = Readonly<{
    hostedGate: AgentReservationRuntime['hostedGate'];
    origin: string;
    config: StoreArgs[0];
    requestId: string;
    attempt: string;
}>;

// One server-retained review per instance. The independent gate binds the protected
// origin and schema to this attempt. Admission still owns session, challenge and
// abuse checks. Neither dependency may derive its authority from the POST body.
export function createSelectedAgentReservationPost(
    scope: Scope,
    readApproval: () => Approval | null,
    admit: AgentReservationRuntime['admit'],
    port: ReservationCreatePort,
) {
    const closed = createAgentReservationPost();
    try {
        if (!exactObservation(scope, scope) || typeof admit !== 'function') return closed;
        const { origin, config, pin } = structuredClone(scope);
        const url = new URL(origin);
        if (url.protocol !== 'https:' || url.origin !== origin || config.target.environment !== 'dev-test') return closed;
        const { requestId, attempt, reviewed } = pin;
        const expected = { hostedGate: 'approved-dev-test', origin, config, requestId, attempt } as const;
        let intact = true;
        function authorized() {
            try {
                intact &&= exactObservation(readApproval(), expected) && exactObservation(scope, { origin, config, pin });
            } catch {
                intact = false;
            }
            return intact;
        }
        if (!authorized()) return closed;
        const store = createHubSpotReservationStore(scope.config, scope.pin, port);
        const handler = createAgentReservationPost({
            verified: true, hostedGate: expected.hostedGate, origin, target: config.target,
            async admit(request, entries) {
                if (!authorized()) return null;
                const evidence = await admit(request, entries);
                if (!authorized() || !evidence || evidence.attempt !== attempt || evidence.reviewed !== reviewed ||
                    evidence.form.requestId !== requestId) return null;
                return evidence;
            },
            store: {
                async createOnce(key, ref, record) {
                    if (!authorized()) return null;
                    const result = await store.createOnce(key, ref, record);
                    // Keep the required direct read for a spent insert even if the gate changed.
                    authorized();
                    return result;
                },
                readMarker: store.readMarker,
            },
        });
        return async (request: Request) => {
            if (!authorized() || new URL(request.url).pathname !== '/api/v1/hubspot/agent-reservations')
                return closed(request);
            const response = await handler(request);
            return authorized() ? response : closed(request);
        };
    } catch {
        return closed;
    }
}
