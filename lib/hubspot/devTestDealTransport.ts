import 'server-only';
import { z } from 'zod';
import type { DevTestReferralRuntime } from './devTestReferralRoutes';
import { exactObservation, initialAgentLifecycle } from './intakeReadback';
import { buildSelectedAgentDealCreate } from './selectedAgentDealCreate';

type Confirmation = NonNullable<Awaited<ReturnType<DevTestReferralRuntime['resolve']>>>;
type Build = Parameters<typeof buildSelectedAgentDealCreate>;
type Target = Build[6]['lifecycle']['target'];
type Binding = {
    deployment: 'hubspot-dev-test'; protection: 'protected'; purpose: 'synthetic-only';
    audience: 'deals:create'; configured: Build[6]; customer: Build[4]; directory: Build[5];
};
const endpoint = 'https://api.hubapi.com/crm/v3/objects/deals';
const property = 'vpcs_referral_request_id';

export interface DevTestDealPorts {
    // Fresh server inspection includes the unique index, receipt, assignment and role pins.
    inspect(): Binding | null;
    // Atomic permanent consumption of the original invocation. Never regrant on restart.
    consumeOnce(requestId: string, winner: Build[3]): Promise<{
        requestId: string; winner: Build[3]; grant: Build[2];
    } | null>;
    // Authenticated single-attempt capability with bounded duplicate-rejecting JSON.
    post(target: Target, url: typeof endpoint, init: Readonly<{
        method: 'POST'; redirect: 'error'; cache: 'no-store'; credentials: 'omit';
        headers: Readonly<{ 'Content-Type': 'application/json' }>; body: string; signal: AbortSignal;
    }>): Promise<{ target: Target; response: Pick<Response, 'status' | 'headers' | 'url' | 'redirected' | 'json'> }>;
    // Independently acquired commit and read-only Deal and association transports.
    readCommit: Confirmation['readCommit'];
}

function check(value: unknown): asserts value {
    if (!value) throw new Error('Deal creation held');
}

/** One instance per resolution. Only INT482 verifies completion, using the
 * independently returned unique-property, lifecycle and reciprocal-edge GETs. */
export function createDevTestDealTransport(approved: Binding, ports: DevTestDealPorts, timeoutMs: number):
    Pick<Confirmation, 'consumeAndCreate' | 'readCommit'> {
    check(exactObservation(approved, approved));
    const pin = structuredClone(approved);
    const { configured, customer, directory } = pin;
    const { requestId, target } = configured.relationships;
    const { inspect, consumeOnce, post, readCommit } = ports;
    const current = () => ports.inspect === inspect && ports.consumeOnce === consumeOnce && ports.post === post &&
        ports.readCommit === readCommit && exactObservation(approved, pin) && exactObservation(ports.inspect(), pin);
    check(pin.deployment === 'hubspot-dev-test' && pin.protection === 'protected' && pin.purpose === 'synthetic-only' &&
        pin.audience === 'deals:create' && configured.uniqueDealProperty === property && target.environment === 'dev-test' &&
        exactObservation(target, configured.lifecycle.target) && z.uuidv4().safeParse(requestId).success &&
        Number.isSafeInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 30000 && current());
    let spent = false;
    let acknowledged: { id: string; winner: Build[3] } | undefined;
    return {
        async consumeAndCreate(winner, command) {
            check(!spent);
            spent = true;
            const controller = new AbortController();
            const deadline = performance.now() + timeoutMs;
            let timer: ReturnType<typeof setTimeout> | undefined;
            try {
                check(current() && exactObservation(winner, winner) && exactObservation(command, command));
                const retained = structuredClone(winner);
                const { originalSelection, customerBinding, holderId } = retained;
                check(customerBinding && originalSelection === directory.accepted.originalSelection &&
                    customerBinding === directory.accepted.customerBinding && exactObservation(command.target, target));
                // Compare against the exact expected receipt before spending custody.
                // Only the independently consumed receipt below can authorize a POST.
                const expectedGrant = {
                    source: 'durable-claim', status: 'initial-grant', holderId, retained: retained.retained, customerBinding,
                } as const;
                const rebuild = (grant: Build[2], verified: Binding) => buildSelectedAgentDealCreate({
                    kind: 'propose-first-write', originalSelection, retained: retained.retained, customerBinding,
                    initialDeal: { ...initialAgentLifecycle, state: 'CO',
                        ownerId: verified.directory.current.ownerEvidence?.matches[0]?.ownerId },
                }, holderId, grant, retained, customer, directory, configured, verified.configured);
                const before = ports.inspect();
                check(before && exactObservation(before, pin));
                const preflight = rebuild(expectedGrant, before);
                check(preflight !== 'hold' && exactObservation(command, preflight) && current() &&
                    exactObservation(winner, retained) && performance.now() < deadline);
                const timeout = new Promise<never>((_, reject) => {
                    timer = setTimeout(() => { controller.abort(); reject(new Error()); }, timeoutMs);
                });
                const receipt = await Promise.race([timeout, ports.consumeOnce(requestId, Object.freeze(structuredClone(retained)))]);
                check(receipt && exactObservation(receipt, receipt));
                const snapshot = structuredClone(receipt);
                const { grant } = snapshot;
                check(exactObservation(snapshot, { requestId, winner: retained, grant: expectedGrant }));
                const verified = ports.inspect();
                check(verified && exactObservation(verified, pin));
                const rebuilt = rebuild(grant, verified);
                const valid = () => current() && exactObservation(verified, pin) &&
                    exactObservation(winner, retained) && exactObservation(receipt, snapshot) &&
                    exactObservation(command, rebuilt) && performance.now() < deadline && !controller.signal.aborted;
                check(rebuilt !== 'hold' && valid());
                const result = await Promise.race([timeout, ports.post(Object.freeze(structuredClone(target)), endpoint,
                    Object.freeze({ method: 'POST', redirect: 'error', cache: 'no-store', credentials: 'omit',
                        headers: Object.freeze({ 'Content-Type': 'application/json' }), body: rebuilt.body, signal: controller.signal }))]);
                const r = result.response;
                const accepted = () => valid() && exactObservation(result.target, target) && r.status === 201 &&
                    r.url === endpoint && r.redirected === false && !r.headers.has('content-range') &&
                    /^application\/json(?:;\s*charset=utf-8)?$/i.test(r.headers.get('content-type') ?? '');
                check(accepted());
                const raw: unknown = await Promise.race([timeout, r.json()]);
                check(accepted() && exactObservation(raw, raw));
                const row = z.strictObject({
                    id: z.string().regex(/^[1-9]\d{0,127}$/), archived: z.literal(false),
                    properties: z.record(z.string(), z.string().nullable()), createdAt: z.iso.datetime().optional(),
                    updatedAt: z.iso.datetime().optional(), url: z.string().optional(),
                }).parse(raw);
                const expected = JSON.parse(rebuilt.body).properties;
                check(Object.entries(expected).every(([name, value]) => row.properties[name] === value) &&
                    (!Object.hasOwn(row.properties, 'hs_object_id') || row.properties.hs_object_id === row.id) && accepted());
                acknowledged = { id: row.id, winner: retained };
            } catch {
                throw new Error('Deal creation held');
            } finally {
                clearTimeout(timer);
                controller.abort();
            }
        },
        async readCommit() {
            try {
                if (!current() || (spent && !acknowledged)) return null;
                const data = await ports.readCommit();
                if (!data || !current() || (spent && !acknowledged)) return null;
                const { dealId, ...relationships } = data.pins.relationships;
                if ((acknowledged && (acknowledged.id !== dealId || !exactObservation(data.winner, acknowledged.winner))) ||
                    data.commit.requestId !== requestId || data.pins.deal.expected.requestId !== requestId ||
                    data.pins.deal.expected.dealId !== dealId || data.deals.uniqueDealProperty !== property ||
                    !exactObservation(configured, { uniqueDealProperty: data.pins.deal.requestProperty,
                        lifecycle: data.pins.lifecycle, relationships }) ||
                    !exactObservation(data.deals.boundTarget, target) || !exactObservation(data.associations.boundTarget, target))
                    return null;
                return data;
            } catch {
                return null;
            }
        },
    };
}
