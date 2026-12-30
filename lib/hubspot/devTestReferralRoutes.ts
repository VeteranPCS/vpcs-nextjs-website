import 'server-only';
import { z } from 'zod';
import { compareWebsiteAdmission } from './agentAdmissionProvider';
import { claimSelectedAgent, type AcceptedSubmission, type SelectedAgentClaimStore } from './claimSelectedAgent';
import { confirmSelectedAgent, type SelectedAgentCommit } from './confirmSelectedAgent';
import { compareDevTestWebsiteAnswers, validWebsiteSourceDetails, type WebsiteAnswerPin } from './devTestWebsiteAnswers';
import { readHubSpotInitialObservation } from './hubspotInitialReadback';
import { exactObservation, type CustomerExpectation } from './intakeReadback';
import { buildSelectedAgentDealCreate } from './selectedAgentDealCreate';
import { planSelectedAgentForm } from './selectedAgentForm';
import type { SubmissionReservations } from './submissionHandoff';
import { prepareWebsiteAgentAnswers } from './websiteAgentAnswers';
import { sources } from './websiteAgentFields';

type Comparison = Parameters<typeof compareDevTestWebsiteAnswers>;
type Build = Parameters<typeof buildSelectedAgentDealCreate>;
type Read = Parameters<typeof readHubSpotInitialObservation>;
type Command = Exclude<ReturnType<typeof buildSelectedAgentDealCreate>, 'hold'>;
type Original = {
    website: Comparison[3]; action: unknown; inspect: Comparison[1];
    reservation: Comparison[5]; blanks: WebsiteAnswerPin['blanks']; retained: string;
};
type Committed = {
    winner: Build[3]; commit: SelectedAgentCommit; expected: NonNullable<Read[1]>;
    pins: Read[2]; evidence: Read[3]; deals: Read[4]; associations: Read[5];
};
type Confirmation = Original & {
    pin: WebsiteAnswerPin; window: Comparison[4]; source: Comparison[6];
    accepted: AcceptedSubmission; customer: CustomerExpectation;
    configured: Build[6]; verified: Build[7];
    // Only an initial independently owned operation may dispatch. Existing or
    // uncertain ownership can only supply independently observed committed work.
    work: 'initial' | 'committed';
    claims: SelectedAgentClaimStore;
    consumeAndCreate(winner: Build[3], command: Command): Promise<void>;
    readCommit(): Promise<Committed | null>;
};

const guid = z.string().regex(/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i);
const publication = z.strictObject({
    deployment: z.literal('hubspot-dev-test'), protection: z.literal('protected'),
    purpose: z.literal('synthetic-only'), status: z.literal('published'),
    target: z.strictObject({ environment: z.literal('dev-test'), account: z.string().regex(/^[1-9]\d{0,19}$/),
        form: guid, revision: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/) }),
    heldOriginal: z.strictObject({ form: guid, revision: z.string().min(1) }),
});

export interface NativeFormDispatch {
    // Independent form inspection and permanent exclusive first-use ledger.
    inspectPublished(): z.infer<typeof publication> | null;
    custody: SubmissionReservations;
    nowMs(): number;
    timeoutMs: number;
    // Independent, durable transport observation. A spent grant alone is insufficient.
    readStart(requestId: string): Promise<{
        coverage: 'complete'; records: readonly { requestId: string; marker: string; startedAtMs: number }[];
    }>;
    // Record the actual send start synchronously at invocation, even on lost reply.
    // Local binding only, never sent. No middleware, retries or telemetry.
    post(url: string, init: Readonly<{
        method: 'POST'; credentials: 'omit'; redirect: 'error'; cache: 'no-store'; referrerPolicy: 'no-referrer';
        headers: Readonly<{ 'Content-Type': 'application/json' }>; body: string; signal: AbortSignal;
    }>, local: Readonly<{ requestId: string; marker: string }>): Promise<Pick<Response, 'status' | 'url' | 'redirected' | 'headers' | 'json'>>;
}

export interface DevTestReferralRuntime {
    native: NativeFormDispatch;
    origin: string;
    target: WebsiteAnswerPin['target'];
    // Fresh protected environment, credentials, form and unique index checks.
    gate(): { environment: 'hubspot-dev-test'; origin: string; target: WebsiteAnswerPin['target'] } | null;
    // Session, challenge, abuse controls and independently retained card/attempt.
    admit(request: Request, entries: Comparison[3][2]): Promise<Original | null>;
    // Authenticated session or authorized recovery worker. Never authorize by reference alone.
    resolve(request: Request, reference: string): Promise<Confirmation | null>;
    // Atomic, permanent uniqueness of request, attempt and reference, exact original readback.
    store: SubmissionReservations;
    current(original: Original): boolean;
}

const reference = z.string().regex(/^[a-f0-9]{32}$/);
const reply = (status: number, body: object = { status: 'hold' }) =>
    Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

async function prepare(original: Original, target: WebsiteAnswerPin['target']) {
    const { website, retained, reservation, action, blanks } = original;
    const [, , callback, server] = website;
    const { reviewed, retainedAttempt, form } = server;
    const { requestId, reservedAtMs, expiresAtMs } = reservation;
    const { originalSelection } = JSON.parse(reviewed);
    if (!exactObservation(reservation, { requestId, target, source: 'independent-server', status: 'reserved',
        reference: reservation.reference, field: 'synthetic_join', reservedAtMs, expiresAtMs }) ||
        !Number.isSafeInteger(reservedAtMs) || reservedAtMs <= 0 || !Number.isSafeInteger(expiresAtMs) ||
        expiresAtMs <= reservedAtMs || !reference.safeParse(reservation.reference).success ||
        !z.uuidv4().lowercase().safeParse(requestId).success || requestId === retainedAttempt ||
        [requestId, ...callback.map(pair => pair[1])].some(value => typeof value === 'string' &&
            value.toLowerCase().replaceAll('-', '') === reservation.reference) ||
        form.requestId !== requestId || !exactObservation(target, form.observed)) return null;
    const optional = ['mobilephone', 'vpcs_how_heard', 'vpcs_how_heard_details', 'vpcs_additional_comments'];
    if (!exactObservation(blanks, Object.fromEntries(optional.map(k => [k, blanks[k as keyof typeof blanks]]))) ||
        !Object.values(blanks).every(v => v === 'empty' || v === 'omitted')) return null;
    const profile = { source: 'independent-server', coverage: 'complete', target, requestId, originalSelection,
        fields: ['firstname', 'lastname', 'email', 'vpcs_current_base', 'vpcs_destination_state',
            'vpcs_destination_base', 'vpcs_customer_intake_bucket', ...optional, 'synthetic_join'],
        options: Object.fromEntries(sources), blanks };
    if (!exactObservation(original.inspect(), profile) ||
        await compareWebsiteAdmission(retained, action, ...website) !== 'pending-profile') return null;
    const projected = await prepareWebsiteAgentAnswers(...website);
    if (typeof projected === 'string' || projected.kind !== 'pending-profile' || projected.retained !== retained ||
        !validWebsiteSourceDetails(projected.entries) || !exactObservation(original.inspect(), profile)) return null;
    const record = JSON.stringify({ reservation, retained, blanks, entries: projected.entries });
    return { requestId, retainedAttempt, record, entries: projected.entries, originalSelection };
}

// Only invoked after the exact full reservation has been read back. Recovery
// reads the spent marker without calling createOnce or POST.
async function nativeHandoff(
    port: NativeFormDispatch, original: Original, saved: NonNullable<Awaited<ReturnType<typeof prepare>>>,
    read: unknown, valid: () => boolean, first: boolean, approved: z.infer<typeof publication>,
) {
    const { requestId, retainedAttempt, record, entries } = saved;
    const { reservation, blanks } = original;
    const { target, reservedAtMs, expiresAtMs } = reservation;
    const { custody, post, timeoutMs, nowMs, inspectPublished } = port;
    const { createOnce, readMarker } = custody;
    const url = 'https://api.hsforms.com/submissions/v3/integration/submit/' + target.account + '/' + target.form;
    const answers = new Map(entries);
    for (const [name, mode] of Object.entries(blanks)) {
        if (mode === 'empty' && !answers.has(name)) answers.set(name, '');
    }
    answers.set('synthetic_join', reservation.reference);
    const body = JSON.stringify({ fields: Array.from(answers, ([name, value]) => ({ name, value, objectTypeId: '0-1' })) });
    // Keep the existing marker encoding. Its time bounds the grant only.
    const encode = (dispatchFromMs: number) => JSON.stringify({ approved, record, body, dispatchFromMs });
    const current = () => valid() && exactObservation(read, { coverage: 'complete', records: [record] }) &&
        port.custody === custody && custody.createOnce === createOnce && custody.readMarker === readMarker &&
        port.post === post && port.nowMs === nowMs && port.timeoutMs === timeoutMs &&
        port.inspectPublished === inspectPublished && exactObservation(port.inspectPublished(), approved);
    const inWindow = (time: number) => Number.isSafeInteger(time) && time >= reservedAtMs && time < expiresAtMs;
    if (!current()) return false;
    const grantedAt = first ? port.nowMs() : undefined;
    if (grantedAt !== undefined) {
        if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30000 ||
            typeof post !== 'function' || !inWindow(grantedAt)) return false;
        const requested = encode(grantedAt);
        if (await custody.createOnce(requestId, retainedAttempt, requested) !== requested || !current()) return false;
    } else if (first) return false;
    const observed = await custody.readMarker(requestId);
    if (!exactObservation(observed, observed)) return false;
    const marker = observed.records[0];
    if (typeof marker !== 'string') return false;
    const dispatchFromMs: number = JSON.parse(marker).dispatchFromMs;
    if (!inWindow(dispatchFromMs) || (first && dispatchFromMs !== grantedAt) || marker !== encode(dispatchFromMs)) return false;
    const owned = () => current() && exactObservation(observed, { coverage: 'complete', records: [marker] });
    if (!owned()) return false;
    const verifyStart = async (earliest: number) => {
        const evidence = await port.readStart(requestId);
        if (!exactObservation(evidence, evidence)) return false;
        const startedAtMs = evidence.records[0]?.startedAtMs;
        const now = port.nowMs();
        if (startedAtMs === undefined || !inWindow(startedAtMs) || startedAtMs < earliest ||
            !Number.isSafeInteger(now) || startedAtMs > now) return false;
        const started = () => owned() && exactObservation(evidence, {
            coverage: 'complete', records: [{ requestId, marker, startedAtMs }],
        });
        return started() && { dispatchFromMs: startedAtMs, owned: started };
    };
    if (!first) return verifyStart(dispatchFromMs);
    const controller = new AbortController();
    const deadline = performance.now() + timeoutMs;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        const timeout = new Promise<never>((_, reject) => {
            timer = setTimeout(() => { controller.abort(); reject(new Error()); }, timeoutMs);
        });
        const local = Object.freeze({ requestId, marker });
        const init = Object.freeze({
            method: 'POST', credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer',
            headers: Object.freeze({ 'Content-Type': 'application/json' }), body, signal: controller.signal,
        } as const);
        if (!owned()) return false;
        const invokedAt = port.nowMs();
        if (!inWindow(invokedAt) || invokedAt < dispatchFromMs || performance.now() >= deadline ||
            controller.signal.aborted) return false;
        const response = await Promise.race([timeout, port.post(url, init, local)]);
        const ok = () => owned() && performance.now() < deadline && response.status === 200 &&
            response.url === url && response.redirected === false && !response.headers.has('content-range') &&
            /^application\/json(?:;\s*charset=utf-8)?$/i.test(response.headers.get('content-type') ?? '');
        if (!ok()) return false;
        // Never follow response instructions or use the response as proof of a conversion.
        const result: unknown = await Promise.race([timeout, response.json()]);
        if (!ok() || !exactObservation(result, result) || !z.strictObject({
            inlineMessage: z.string().optional(), redirectUri: z.string().optional(),
        }).refine(value => Boolean(value.inlineMessage?.trim() || value.redirectUri?.trim())).safeParse(result).success) return false;
        const proof = await Promise.race([timeout, verifyStart(invokedAt)]);
        return ok() && proof;
    } finally {
        clearTimeout(timer);
        controller.abort();
    }
}

async function confirm(input: Confirmation, saved: NonNullable<Awaited<ReturnType<typeof prepare>>>,
    dispatchFromMs: number, valid: () => boolean) {
    const { pin, inspect, action, website, window, reservation, source, accepted, customer, configured, verified } = input;
    const { requestId, originalSelection } = saved;
    const { form, current } = website[3];
    // Check the very same GET row used for answer comparison. Keep earlier
    // rows visible to discovery so duplicate references still invalidate it.
    const { readPage, readAdmission } = source;
    const key = pin.submissionKey;
    let matchingPage: { raw: unknown; snapshot: unknown } | undefined;
    const timedSource: Comparison[6] = {
        get isolated() { return source.isolated; },
        get boundTarget() { return source.boundTarget; },
        get coverage() { return source.coverage; },
        readAdmission: key => readAdmission.call(source, key),
        async readPage(after) {
            const raw = await readPage.call(source, after);
            if (!exactObservation(raw, raw)) throw new Error();
            const page = z.object({ body: z.object({ results: z.array(z.object({
                conversionId: z.string(), submittedAt: z.number().int(),
            })) }) }).parse(raw);
            for (const row of page.body.results) {
                if (row.conversionId !== key) continue;
                if (matchingPage || row.submittedAt < dispatchFromMs) throw new Error();
                matchingPage = { raw, snapshot: structuredClone(raw) };
            }
            return raw;
        },
    };
    if (!current || !exactObservation(pin, { requestId, target: reservation.target, reference: reservation.reference,
        retained: input.retained, blanks: input.blanks, submissionKey: pin.submissionKey }) ||
        await compareDevTestWebsiteAnswers(pin, inspect, action, website, window, reservation, timedSource) !== 'answers-match' ||
        !matchingPage || !exactObservation(matchingPage.raw, matchingPage.snapshot) ||
        source.readPage !== readPage || source.readAdmission !== readAdmission || !valid() || accepted.originalSelection !== originalSelection) return false;
    // The Deal planner consumes only its own typed subset. The complete record
    // above stays independently retained and compared, including all extra answers.
    const fields = saved.entries.filter(([name]) => ['firstname', 'lastname', 'email', 'mobilephone',
        'vpcs_destination_state', 'vpcs_customer_intake_bucket', 'vpcs_destination_base'].includes(name));
    const args = [fields, JSON.parse(originalSelection), form, current, { outcome: 'new' }] as const;
    const plan = planSelectedAgentForm(...args);
    if (plan.kind !== 'plan' || !exactObservation(plan.binding, accepted.binding) ||
        configured.relationships.requestId !== requestId || !exactObservation(configured, verified)) return false;
    let issued: Build[3] | undefined;
    if (input.work === 'initial') {
        const proposal = await claimSelectedAgent({
            async createIfAbsent(id, claim) {
                if (!valid() || id !== requestId) return { status: 'uncertain' };
                const result = await input.claims.createIfAbsent(id, claim);
                if (result.status === 'created') issued = claim;
                return result;
            },
        }, 5000, accepted, customer, ...args);
        if (!issued || proposal === 'hold' || !valid()) return false;
        const { holderId, retained } = issued;
        const command = buildSelectedAgentDealCreate(proposal, holderId, {
            source: 'durable-claim', status: 'initial-grant', holderId, retained, customerBinding: accepted.customerBinding,
        }, issued, customer, { originalSelection, current, accepted }, configured, verified);
        if (command === 'hold' || !valid()) return false;
        await input.consumeAndCreate(issued, command);
    } else if (input.work !== 'committed') return false;
    if (!valid()) return false;
    const committed = await input.readCommit();
    if (!committed || !valid()) return false;
    const { winner, commit, expected, pins, evidence, deals, associations } = committed;
    const { dealId, ...relationships } = pins.relationships;
    if ((issued && !exactObservation(issued, winner)) || winner.retained !== JSON.stringify(plan) ||
        expected.dealId !== dealId || !exactObservation(configured, {
            uniqueDealProperty: pins.deal.requestProperty, lifecycle: pins.lifecycle, relationships,
        })) return false;
    const observed = await readHubSpotInitialObservation(plan, expected, pins, evidence, deals, associations);
    return valid() && confirmSelectedAgent(winner, commit, current, { ...expected, accepted }, observed) === 'verified';
}

export function createDevTestReferralRoutes(runtime?: DevTestReferralRuntime) {
    const route = (kind: 'reservations' | 'confirmations') => async (request: Request) => {
        try {
            if (!runtime) return reply(503);
            const { origin, store, gate, current, admit, resolve, native } = runtime;
            if (!native || native.custody === store) return reply(503);
            const { custody, inspectPublished, post, nowMs, timeoutMs, readStart } = native;
            if (typeof readStart !== 'function') return reply(503);
            const target = structuredClone(runtime.target);
            const approved = publication.parse(native.inspectPublished());
            if (!exactObservation(approved.target, target) ||
                approved.heldOriginal.form.toLowerCase() === target.form.toLowerCase() ||
                approved.heldOriginal.revision === target.revision) return reply(409);
            const insert = custody.createOnce;
            const lookup = custody.readMarker;
            const authorized = () => custody.createOnce === insert && custody.readMarker === lookup &&
                exactObservation(native.inspectPublished(), approved) && runtime.native === native && native.custody === custody &&
                native.readStart === readStart && native.inspectPublished === inspectPublished && native.post === post && native.nowMs === nowMs &&
                native.timeoutMs === timeoutMs && runtime.gate === gate && runtime.current === current && runtime.admit === admit &&
                runtime.resolve === resolve && runtime.store === store && runtime.origin === origin &&
                exactObservation(runtime.target, target) && exactObservation(runtime.gate(), {
                    origin, target, environment: 'hubspot-dev-test',
                });
            if (target.environment !== 'dev-test' || !origin.startsWith('https://') || !authorized()) return reply(503);
            if (request.url !== origin + '/api/v1/hubspot/agent-' + kind || request.method !== 'POST' ||
                request.headers.get('origin') !== origin || !/^application\/json(?:;\s*charset=utf-8)?$/i.test(
                    request.headers.get('content-type') ?? '')) return reply(400);
            const data: unknown = await request.json();
            if (!authorized()) return reply(503);
            const entries = z.array(z.tuple([z.string(), z.unknown()])).min(1).max(16);
            const isReservation = kind === 'reservations';
            const ref = isReservation ? undefined : z.strictObject({ requestRef: reference }).parse(data).requestRef;
            const confirmation = ref ? await runtime.resolve(request, ref) : null;
            const input = isReservation ? await runtime.admit(request, entries.parse(data)) : confirmation;
            if (!input || !authorized() || !runtime.current(input)) return reply(409);
            const snapshot = () => {
                const [href, choice, callback, server] = input.website;
                const { directory, ...context } = server;
                void directory;
                return { href, choice, callback, context, reservation: input.reservation, retained: input.retained,
                    action: input.action, blanks: input.blanks, ...(confirmation && {
                        pin: confirmation.pin, customer: confirmation.customer, accepted: confirmation.accepted,
                        work: confirmation.work, window: confirmation.window,
                        configured: confirmation.configured, verified: confirmation.verified,
                    }) };
            };
            const dataPin = snapshot();
            if (!exactObservation(dataPin, dataPin)) return reply(409);
            const saved = structuredClone(dataPin);
            const directory = input.website[3].directory;
            const { inspect } = input;
            const { createOnce, readMarker } = store;
            const claim = confirmation?.claims.createIfAbsent;
            const consume = confirmation?.consumeAndCreate;
            const readCommit = confirmation?.readCommit;
            const profile = structuredClone(inspect());
            const valid = () => authorized() && runtime.current(input) && input.website[3].directory === directory &&
                store.createOnce === createOnce && store.readMarker === readMarker && input.inspect === inspect &&
                confirmation?.claims.createIfAbsent === claim && confirmation?.consumeAndCreate === consume &&
                confirmation?.readCommit === readCommit && exactObservation(inspect(), profile) &&
                exactObservation(snapshot(), saved);
            const original = await prepare(input, target);
            if (!original || !valid()) return reply(409);
            const { requestId, retainedAttempt, record } = original;
            if (isReservation) {
                // DIR459 sends native pairs, not the independently retained website callback.
                const wire = [...original.entries, ['submission_attempt_id', retainedAttempt]];
                if (!exactObservation(data, wire) ||
                    await store.createOnce(requestId, retainedAttempt, record) !== record || !valid()) return reply(409);
            } else if (ref !== input.reservation.reference) return reply(409);
            const read = await store.readMarker(requestId);
            if (!valid() || !exactObservation(read, { coverage: 'complete', records: [record] })) return reply(409);
            const dispatch = await nativeHandoff(native, input, original, read, valid, isReservation, approved);
            if (!dispatch || !dispatch.owned()) return reply(409);
            if (isReservation) return reply(201, { status: 'reserved', requestRef: input.reservation.reference });
            if (!confirmation || !await confirm(confirmation, original, dispatch.dispatchFromMs, dispatch.owned)) return reply(409);
            return reply(200, { status: 'verified' });
        } catch {
            return reply(409);
        }
    };
    return { reserve: route('reservations'), confirm: route('confirmations') };
}
