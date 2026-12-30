import 'server-only';
import type { SelectedAgentClaim, SelectedAgentClaimStore } from './claimSelectedAgent';
import type { DevTestDealPorts } from './devTestDealTransport';
import { exactObservation } from './intakeReadback';
import { referralRequestStore, type ReferralFixture, type ReferralWriter } from './referralRequestStore';

/** Allocate once per initial INT482 resolution. Keep both halves private to
 * that invocation and close on exit. Never construct from a committed read.
 * Permanent exclusion is the provider's atomic c-row insert. Its single
 * successful continuation is deliberately lost on crash, timeout or doubt. */
export function initialReferralClaim(fixture: ReferralFixture, actor: string, port: ReferralWriter) {
    if (!exactObservation(fixture, fixture) || !fixture.claim || !actor.trim() || !port.proof)
        throw Error('Initial claim held');
    const pin = structuredClone(fixture);
    const { current, proof, read, insert, granted } = port;
    const ids = new Map<string, string>();
    let closed = false;
    let attempted = false;
    let issued: Required<SelectedAgentClaim> | undefined;
    const valid = () => !closed && port.current === current && port.proof === proof &&
        port.read === read && port.insert === insert && port.granted === granted &&
        exactObservation(fixture, pin);
    const store = referralRequestStore(fixture, actor, {
        current: scope => valid() && current.call(port, scope) === true,
        proof: () => proof.call(port),
        granted: (scope, owner, role) => valid() && role === 'c' && granted.call(port, scope, owner, role),
        insert: (scope, owner, role, row) => valid() && role === 'c'
            ? insert.call(port, scope, owner, role, row) : Promise.resolve(null),
        async read(key) {
            const result = await read.call(port, key);
            if (!valid() || !exactObservation(result, result)) throw Error('Claim evidence held');
            const id = result.records[0]?.id;
            if (ids.has(key) && ids.get(key) !== id) throw Error('Claim identity changed');
            if (id) ids.set(key, id);
            return result;
        },
    });
    function close() {
        closed = true;
        issued = undefined;
    }
    const claims: SelectedAgentClaimStore = {
        async createIfAbsent(requestId, claim) {
            if (attempted || closed) return { status: 'uncertain' };
            attempted = true;
            const deadline = performance.now() + 5000;
            try {
                if (requestId === pin.requestId && valid() && exactObservation(claim, claim) && claim.customerBinding) {
                    const snapshot = Object.freeze({ ...claim, customerBinding: claim.customerBinding });
                    const reply = await store.claims.createIfAbsent(requestId, snapshot);
                    if (valid() && !consumed && exactObservation(claim, snapshot) &&
                        exactObservation(reply, { status: 'created', requestId, claim: snapshot }) &&
                        performance.now() < deadline) {
                        issued = snapshot;
                        return reply;
                    }
                }
            } catch { /* Unknown insertion outcome must never issue a grant. */ }
            close();
            return { status: 'uncertain' };
        },
    };
    let consumed = false;
    const consumeOnce: DevTestDealPorts['consumeOnce'] = async (requestId, winner) => {
        if (consumed || closed) return null;
        // Burn synchronously before inspection or any await, even on mismatch.
        consumed = true;
        const original = issued;
        issued = undefined;
        try {
            if (!original || requestId !== pin.requestId || !exactObservation(winner, original) || !valid()) return null;
            const observed = await store.readClaim(requestId);
            if (!valid() || !exactObservation(observed, original) || !exactObservation(winner, original)) return null;
            const { holderId, retained, customerBinding } = original;
            return { requestId, winner: original, grant: {
                source: 'durable-claim', status: 'initial-grant', holderId, retained, customerBinding,
            } };
        } catch {
            return null;
        } finally {
            close();
        }
    };
    return Object.freeze({ claims: Object.freeze(claims), consumeOnce, close });
}
