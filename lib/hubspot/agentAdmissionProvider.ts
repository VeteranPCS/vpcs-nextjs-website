import 'server-only';
import { createAgentReservationPost, type AgentReservationRuntime } from './agentReservationEndpoint';
import { agentAdmissionReceipt, recoverAgentAdmission } from './agentAdmissionReceipt';
import { createAgentAdmissionStorage, recoverAgentAdmissionStorage, type AdmissionPort } from './agentAdmissionStorage';
import { admissionJournalRows, admissionJournalReaders } from './admissionJournalRows';
import { mapAgentCallback, uniqueCallbackFields } from './customerCallback';
import { exactObservation } from './intakeReadback';
import { prepareWebsiteAgentAnswers } from './websiteAgentAnswers';

type Admission = Parameters<typeof agentAdmissionReceipt>;
type Recovery = Parameters<typeof recoverAgentAdmission>;
type Scope = { config: AdmissionPort['bound']; version: string; admission: Admission };
type Gate = Pick<AgentReservationRuntime, 'origin' | 'hostedGate'> & {
    config: Scope['config']; requestId: string; attempt: string;
};

type Reader = Omit<AdmissionPort, 'dispatch' | 'acknowledgments' | 'post'>;

// Forward live attestations so revocation during a provider await is visible.
function readPort(port: Reader): Reader {
    const { get } = port;
    const forward: Reader['get'] = (url, options) => get.call(port, url, options);
    return {
        get authenticated() { return port.authenticated; },
        get isolated() { return port.isolated; },
        get restricted() { return port.restricted; },
        get immutable() { return port.immutable; },
        get unique() { return port.unique; },
        get uniqueAttempt() { return port.uniqueAttempt; },
        get bound() { return port.bound; },
        get boundTarget() { return port.boundTarget; },
        get uniqueDealProperty() { return port.uniqueDealProperty; },
        get get() {
            if (port.get !== get) throw new Error('Admission reader changed');
            return forward;
        },
    };
}

// Timeout only withholds the outcome. The authenticated ports must bound and
// cancel their own IO. A spent dispatch stays spent even after a timeout.
async function bounded<T>(ms: number, operation: () => Promise<T>): Promise<T | null> {
    if (!Number.isSafeInteger(ms) || ms < 1 || ms > 30000) return null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        return await Promise.race([operation(), new Promise<null>(resolve => {
            timer = setTimeout(() => resolve(null), ms);
        })]);
    } finally {
        clearTimeout(timer);
    }
}

// One already-reviewed isolated Contact draft per handler. No website extras
// are filtered to fit the native profile. Admission still owns session and challenge.
export function createAdmissionProviderPost(
    scope: Scope, origin: string, gate: () => Gate | null, admit: AgentReservationRuntime['admit'],
    transport: Omit<AdmissionPort, 'dispatch' | 'acknowledgments'>,
    journal: Parameters<typeof admissionJournalRows>[1], timeoutMs: number,
) {
    const closed = createAgentReservationPost();
    try {
        const { config, version, admission } = scope;
        const [context, authority, record] = admission;
        const { approval } = context;
        const { attempt, requestId, reviewed, href, choice, form, current } = approval;
        const expected = structuredClone({ config, origin, requestId, attempt, hostedGate: 'approved-dev-test' });
        const receipt = agentAdmissionReceipt(...admission);
        const mapped = mapAgentCallback(approval.callback, attempt);
        if (receipt === 'hold' || !mapped || new URL(origin).origin !== origin || !origin.startsWith('https://')) return closed;
        const { post } = transport;
        let live = true;
        const valid = () => live &&= transport.post === post && exactObservation(gate(), expected) && exactObservation(config, expected.config) &&
            exactObservation(agentAdmissionReceipt(...admission), receipt);
        if (!valid()) return closed;
        const journals = admissionJournalRows(config, journal, ...admission);
        // Assign onto the forwarding port. Spreading it would snapshot the attestations.
        const port: AdmissionPort = Object.assign(readPort(transport), {
            ...journals,
            post(...args: Parameters<AdmissionPort['post']>) {
                if (!valid()) throw new Error('Admission closed');
                return post.call(transport, ...args);
            },
        });
        const storage = createAgentAdmissionStorage(config, version, port, ...admission);
        if (storage === 'hold') return closed;
        const handler = createAgentReservationPost({
            origin, hostedGate: 'approved-dev-test', verified: true, target: config.target,
            async admit(request, entries) {
                const proof = await admit(request, entries);
                if (!valid() || !proof || proof.directory !== authority.directory ||
                    !exactObservation({ ...proof, directory: undefined }, {
                        attempt, reviewed, href, choice, form, current, business: mapped.business, directory: undefined,
                    })) return null;
                return proof;
            },
            store: {
                async createOnce(id, ref, value) {
                    return valid() && id === requestId && ref === attempt && value === record &&
                        await storage.createOnce() === 'reserved' && valid() ? record : null;
                },
                async readMarker(id) {
                    const result = await storage.reconcile();
                    if (id !== requestId || !valid() || !exactObservation(result, { coverage: 'complete', records: [receipt] }))
                        throw new Error('Admission unavailable');
                    return { coverage: 'complete', records: [record] };
                },
            },
        });
        return async (request: Request) => {
            try {
                if (!valid() || new URL(request.url).pathname !== '/api/v1/hubspot/agent-reservations') return closed(request);
                const response = await bounded(timeoutMs, () => handler(request));
                return response && valid() ? response : closed(request);
            } finally {
                live = false;
            }
        };
    } catch {
        return closed;
    }
}

// Independent website original comparison only. Neither a matching pending
// profile nor a phone-only submission can stand in for native acceptance.
export async function compareWebsiteAdmission(
    retained: string, actionData: unknown, ...args: Parameters<typeof prepareWebsiteAgentAnswers>
) {
    const result = await prepareWebsiteAgentAnswers(...args);
    if (typeof result === 'string' || result.retained !== retained) return 'hold';
    // Yup normalizes optional blanks and may reorder object keys. Keep the
    // ordered original above intact and separately check every action answer.
    if (!exactObservation(actionData, actionData) || !actionData || typeof actionData !== 'object' ||
        Array.isArray(actionData)) return 'hold';
    const { retainedAttempt, answers } = JSON.parse(result.retained);
    const mapped = mapAgentCallback(Object.entries(actionData), retainedAttempt);
    if (!mapped || !exactObservation(uniqueCallbackFields(mapped.business), answers)) return 'hold';
    return result.kind;
}

// No POST, claim or Deal grant. Reacquire the original native conversion
// independently of the browser and corroborate the exact acknowledged row.
export async function readAdmissionProvider(
    scope: Scope, transport: Reader,
    journal: Parameters<typeof admissionJournalReaders>[1], timeoutMs: number,
    pin: Recovery[3], customer: Recovery[4], audit: Recovery[5], window: Recovery[7],
    reservation: Recovery[8], source: Recovery[9],
) {
    try {
        const { config, version, admission } = scope;
        const [{ draft, approval }, authority] = admission;
        const { attempt, form, current } = approval;
        const inputs = { pin, customer, audit, window, reservation };
        if (!exactObservation(inputs, inputs)) return 'hold';
        const saved = structuredClone(inputs);
        const port = Object.assign(readPort(transport), admissionJournalReaders(config, journal, ...admission));
        const originalGet = port.get;
        const bound = structuredClone(config);
        const reader = recoverAgentAdmissionStorage(config, version, port, ...admission);
        if (reader === 'hold') return 'hold';
        const result = await bounded(timeoutMs, async () => {
            const read = await reader.reconcile();
            if (typeof read === 'string' || !exactObservation(inputs, saved)) return 'hold' as const;
            return recoverAgentAdmission(read, attempt, { draft, form, current }, pin, customer, audit,
                authority, window, reservation, source);
        });
        // Native proof acquisition can outlast the storage read.
        if (port.get !== originalGet || port.authenticated !== true || port.restricted !== true ||
            port.isolated !== true || port.immutable !== true || port.unique !== true || port.uniqueAttempt !== true ||
            port.uniqueDealProperty !== bound.uniqueDealProperty || !exactObservation(port.bound, bound) ||
            !exactObservation(port.boundTarget, bound.target) || !exactObservation(config, bound)) return 'hold';
        return result ?? 'hold';
    } catch {
        return 'hold';
    }
}
