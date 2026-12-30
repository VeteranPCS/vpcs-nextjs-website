import 'server-only';
import { Buffer } from 'node:buffer';
import { z } from 'zod';
import { matchesSelectedAcceptance, type AcceptedSubmission, type SelectedAgentClaim, type SelectedAgentClaimStore } from './claimSelectedAgent';
import type { SubmissionReservations } from './submissionHandoff';
import { exactObservation, matchesSelectedCustomer, type CustomerExpectation } from './intakeReadback';

type Role = 'r' | 'm' | 'c';
type Row = Readonly<{ intake_row_key: string; attempt: string; payload: string }>;
type Claim = Required<SelectedAgentClaim>;
type Physical = { id: string; properties: Row };
export type ReservationFixture = Readonly<{
    // Independently signed single-request scope, never populated from a read.
    binding: string; requestId: string; attempt: string; reference: string;
    record: string; publication: string;
    payloadBytes: number; bodyBytes: number;
}>;
type ClaimScope = Omit<Claim, 'holderId'>;
export type ReferralFixture = ReservationFixture & { readonly claim?: ClaimScope };
export type ReferralReader = {
    // Independently verified server evidence, pinned to the original signed
    // reservation and INT482 marker after transport and acceptance checks.
    proof?(): { reservation: ReservationFixture; marker: string; claim: ClaimScope;
        accepted: AcceptedSubmission; customer: CustomerExpectation } | null;
    // Verify signature, fixed account/object/revision, reference exclusivity,
    // current actor and read permissions. No search-based absence.
    current(pin: ReferralFixture): boolean;
    read(key: string): Promise<{ binding: string; consistency: 'strong'; records: Physical[] }>;
};
export type ReferralWriter = ReferralReader & {
    granted(pin: ReferralFixture, actor: string, role: Role): boolean;
    // Provider must atomically consume the initial actor grant, check the
    // signed scope at dispatch and insert once over both unique columns.
    // No upsert, replay, adoption of conflicts, or automatic retry.
    insert(pin: ReferralFixture, actor: string, role: Role, properties: Row):
        Promise<{ binding: string; actor: string; role: Role; inserted: Physical } | null>;
};

const uuid = z.uuidv4().lowercase();
const text = z.string().min(1);
const claimSchema = z.strictObject({ originalSelection: text, retained: text, customerBinding: text });
const fixtureSchema = z.strictObject({
    binding: text, requestId: uuid, attempt: uuid, reference: z.string().regex(/^[a-f0-9]{32}$/),
    record: text, publication: text, claim: claimSchema.optional(),
    payloadBytes: z.number().int().positive(), bodyBytes: z.number().int().positive(),
});
function check(condition: unknown): asserts condition {
    if (!condition) throw Error('Referral evidence unavailable');
}

// This is the INT470 full reservation, not the legacy four-member envelope.
function bind(input: ReferralFixture, port: ReferralReader) {
    check(exactObservation(input, input));
    const pin = fixtureSchema.parse(input);
    const { binding, requestId, attempt, reference, record, publication, claim } = pin;
    check(exactObservation(input, pin) && requestId !== attempt &&
        ![requestId, attempt].some(id => id.replaceAll('-', '') === reference));
    const { reservation, retained, blanks, entries } = JSON.parse(record);
    check(record === JSON.stringify({ reservation, retained, blanks, entries }) &&
        reservation.requestId === requestId && reservation.reference === reference &&
        reservation.field === 'synthetic_join' && reservation.status === 'reserved' &&
        reservation.source === 'independent-server' && reservation.target.environment === 'dev-test');
    const original = JSON.parse(retained);
    const selection = text.parse(JSON.parse(original.reviewed).originalSelection);
    check(original.retainedAttempt === attempt && Object.hasOwn(pin, 'claim') === !!claim);
    const { claim: extension, ...base } = pin;
    const proof = port.proof;
    const evidence = extension && proof?.call(port);
    if (claim) {
        check(evidence && exactObservation(evidence, evidence) && exactObservation(evidence.reservation, base) &&
            exactObservation(evidence.claim, claim) && claim.originalSelection === selection);
        const plan = JSON.parse(claim.retained);
        check(JSON.stringify(plan) === claim.retained && plan.kind === 'plan' && plan.attempt === 1 &&
            plan.referral.route === 'selected-agent' && plan.binding.requestId === requestId &&
            exactObservation(plan.binding.identity, reservation.target) &&
            matchesSelectedAcceptance(evidence.accepted, selection, plan.binding, claim.customerBinding) &&
            matchesSelectedCustomer(plan, evidence.customer, claim.customerBinding));
    }
    const snapshot = evidence && structuredClone(evidence);
    const approved = JSON.parse(publication);
    const { reservedAtMs, expiresAtMs } = reservation;
    check(JSON.stringify(approved) === publication && Number.isSafeInteger(reservedAtMs) && reservedAtMs > 0 &&
        Number.isSafeInteger(expiresAtMs) && expiresAtMs > reservedAtMs);
    check(approved.status === 'published' && approved.protection === 'protected' &&
        approved.purpose === 'synthetic-only' && approved.deployment === 'hubspot-dev-test' &&
        exactObservation(approved.target, reservation.target));
    const pairs = z.array(z.tuple([text, z.string()])).min(1).parse(entries);
    const answers = new Map(pairs);
    check(answers.size === pairs.length && !answers.has('synthetic_join'));
    for (const [key, mode] of Object.entries(blanks)) {
        check(mode === 'empty' || mode === 'omitted');
        if (mode === 'empty' && !answers.has(key)) answers.set(key, '');
    }
    answers.set('synthetic_join', reference);
    const body = JSON.stringify({ fields: Array.from(answers, ([name, value]) => ({ name, value, objectTypeId: '0-1' })) });
    const marker = (dispatchFromMs: number) => {
        check(Number.isSafeInteger(dispatchFromMs) && dispatchFromMs >= reservedAtMs && dispatchFromMs < expiresAtMs);
        return JSON.stringify({ approved, record, body, dispatchFromMs });
    };
    if (snapshot) check(snapshot.marker === marker(JSON.parse(snapshot.marker).dispatchFromMs));
    const { current, read } = port;
    const observed = new Map<Role, Physical>();
    const valid = () => {
        if (claim) check(snapshot && proof && port.proof === proof &&
            exactObservation(proof.call(port), snapshot) && exactObservation(evidence, snapshot));
        check(current.call(port, structuredClone(pin)) === true && current === port.current &&
            read === port.read && exactObservation(input, pin));
    };
    function encode(role: Role, value?: string): Row {
        check(role !== 'c' || claim);
        const payload = role === 'r' ? record : role === 'm' ?
            marker(value === undefined ? expiresAtMs - 1 : JSON.parse(value).dispatchFromMs) :
            JSON.stringify({ requestId, reference, claim: { holderId: uuid.parse(value), ...claim } });
        const properties = Object.freeze({ intake_row_key: role + '-' + requestId,
            attempt: role === 'r' ? attempt : role + '-' + attempt, payload });
        check(Buffer.byteLength(payload) <= pin.payloadBytes &&
            Buffer.byteLength(JSON.stringify({ properties })) <= pin.bodyBytes);
        return properties;
    }
    // All holder UUIDs have identical encoded width.
    encode('r'); encode('m');
    if (claim) encode('c', attempt);
    valid();
    async function observe(role: Role, expected?: Physical) {
        valid();
        const result = await read.call(port, role + '-' + requestId);
        valid();
        check(exactObservation(result, result));
        const physical = result.records[0];
        check(physical && typeof physical.id === 'string' && /^[1-9][0-9]{0,19}$/.test(physical.id));
        const value = role === 'c' ? JSON.parse(physical.properties.payload).claim.holderId : physical.properties.payload;
        if (role === 'm' && snapshot) check(value === snapshot.marker);
        const one = { id: physical.id, properties: encode(role, value) };
        check(exactObservation(result, { binding, consistency: 'strong', records: [one] }) &&
            (!expected || exactObservation(one, expected)));
        check(!observed.has(role) || exactObservation(one, observed.get(role)));
        for (const [other, prior] of observed) check(other === role || prior.id !== one.id);
        observed.set(role, one);
        return one;
    }
    async function vacant(role: Role) {
        valid();
        // Explicit complete, strongly consistent primary lookup only. The
        // independent grant and atomic insert still decide ownership.
        const prior = await read.call(port, role + '-' + requestId);
        valid();
        check(exactObservation(prior, { binding, consistency: 'strong', records: [] }));
    }
    return { pin, valid, encode, observe, vacant };
}

// Independently reacquire the complete original. Missing evidence throws.
// A recovered holder is evidence only and can never be passed as a fresh grant.
export function referralRequestReader(input: ReferralFixture, port: ReferralReader) {
    const { pin, observe, valid } = bind(input, port);
    function reader(role: 'r' | 'm'): Pick<SubmissionReservations, 'readMarker'> {
        return Object.freeze({ async readMarker(key: string) {
            check(key === pin.requestId);
            const one = await observe(role);
            valid();
            return { coverage: 'complete' as const, records: [one.properties.payload] };
        } });
    }
    return Object.freeze({ store: reader('r'), custody: reader('m'),
        async readClaim(key: string): Promise<Claim> {
            check(pin.claim && key === pin.requestId);
            const ids = new Set<string>();
            for (const role of ['r','m'] as const) ids.add((await observe(role)).id);
            const c = await observe('c');
            valid();
            check(ids.size === 2 && !ids.has(c.id));
            return JSON.parse(c.properties.payload).claim;
        },
    });
}

export function referralRequestStore(input: ReferralFixture, actor: string, port: ReferralWriter) {
    const { pin, valid, encode, observe, vacant } = bind(input, port);
    const { granted, insert } = port;
    const reader = referralRequestReader(input, port);
    const attempted = new Set<Role>();
    const won = new Map<Role, Physical>();
    let stopped = false;
    function guard(role: Role) {
        valid();
        check(!stopped && actor.trim() !== '' && port.granted === granted && port.insert === insert &&
            granted.call(port, structuredClone(pin), actor, role) === true);
    }
    async function append(role: Role, row: Row) {
        if ((role === 'c') !== !!pin.claim || attempted.has(role) || stopped) return false;
        attempted.add(role);
        try {
            guard(role);
            const ids = new Set<string>();
            // Native dispatch requires this instance's winning reservation.
            // A separate initial Deal actor needs its own independent grant.
            if (role === 'm') check(won.has('r'));
            for (const prior of (role === 'c' ? ['r','m'] : role === 'm' ? ['r'] : []) as Role[]) {
                const one = await observe(prior, won.get(prior));
                check(!ids.has(one.id));
                ids.add(one.id);
            }
            // Never backfill a missing predecessor underneath existing evidence.
            await vacant('c');
            if (role !== 'c') await vacant('m');
            if (role === 'r') await vacant('r');
            guard(role);
            const reply = await insert.call(port, structuredClone(pin), actor, role, row);
            guard(role);
            check(reply && exactObservation(reply, reply));
            const expected = { id: reply.inserted.id, properties: row };
            check(!ids.has(expected.id) && exactObservation(reply, { binding: pin.binding, actor, role, inserted: expected }));
            const observed = await observe(role, expected);
            guard(role);
            won.set(role, observed);
            return true;
        } catch {
            stopped = true;
            return false;
        }
    }
    function original(role: 'r' | 'm'): SubmissionReservations {
        return Object.freeze({
            async createOnce(id: string, attempt: string, value: string) {
                try {
                    const row = encode(role, value);
                    return id === pin.requestId && attempt === pin.attempt && value === row.payload &&
                        await append(role, row) ? value : null;
                } catch { return null; }
            },
            async readMarker(id: string) {
                check(!stopped && id === pin.requestId);
                const found = await observe(role, won.get(role));
                valid();
                return { coverage: 'complete' as const, records: [found.properties.payload] };
            },
        });
    }
    const claims: SelectedAgentClaimStore = {
        async createIfAbsent(id, claim) {
            if (!pin.claim || id !== pin.requestId || !claim || !exactObservation(claim, claim) || !uuid.safeParse(claim.holderId).success)
                return { status: 'uncertain' };
            const expected = { holderId: claim.holderId, ...pin.claim };
            if (!exactObservation(claim, expected) || !await append('c', encode('c', expected.holderId)) ||
                !exactObservation(claim, expected)) return { status: 'uncertain' };
            return { status: 'created', requestId: id, claim };
        },
    };
    return Object.freeze({ store: original('r'), custody: original('m'), claims: Object.freeze(claims),
        readClaim: reader.readClaim });
}
