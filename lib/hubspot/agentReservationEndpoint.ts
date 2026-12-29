import 'server-only';
import { mapAgentCallback } from './customerCallback';
import { exactObservation } from './intakeReadback';
import { reserveAgentSubmission, type SubmissionReservations } from './submissionHandoff';

type Args = Parameters<typeof reserveAgentSubmission>;
type Admission = Readonly<{
    attempt: string;
    business: Args[1];
    directory: Args[3];
    href: string;
    choice: Args[5];
    reviewed: string;
    form: Args[7];
    current: Args[8];
}>;

// Only server composition may supply these dependencies. Admission must independently
// verify the session, challenge and abuse controls and return that attempt's saved review.
export type AgentReservationRuntime = Readonly<{
    verified: true;
    hostedGate: 'approved-dev-test';
    origin: string;
    target: Args[7]['observed'];
    admit(request: Request, entries: Args[1]): Promise<Admission | null>;
    store: SubmissionReservations;
}>;

function reply(status: number) {
    return Response.json({ status: status === 201 ? 'reserved' : 'hold' }, {
        status, headers: { 'Cache-Control': 'no-store' },
    });
}

export function createAgentReservationPost(runtime?: AgentReservationRuntime) {
    return async function POST(request: Request): Promise<Response> {
        try {
            if (!runtime || runtime.verified !== true || runtime.hostedGate !== 'approved-dev-test' ||
                runtime.target.environment !== 'dev-test' || !exactObservation(runtime.target, runtime.target) ||
                !runtime.store || typeof runtime.store.createOnce !== 'function' ||
                typeof runtime.store.readMarker !== 'function' || typeof runtime.admit !== 'function') return reply(503);
            const { origin, store, admit } = runtime;
            const { account, form, revision } = runtime.target;
            const target = { environment: 'dev-test', account, form, revision };
            const authorized = () => runtime.verified === true && runtime.hostedGate === 'approved-dev-test' &&
                runtime.origin === origin && runtime.store === store && runtime.admit === admit &&
                exactObservation(runtime.target, target);
            if (!authorized() || ![account, form, revision].every(id =>
                typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(id))) return reply(503);
            const url = new URL(request.url);
            if (request.method !== 'POST' || url.origin !== origin || request.headers.get('origin') !== origin ||
                url.search || !/^application\/json(?:;\s*charset=utf-8)?$/i.test(request.headers.get('content-type') ?? ''))
                return reply(400);

            // Ordered pairs keep duplicate fields visible to the strict callback and form validators.
            const entries: unknown = await request.json();
            if (!Array.isArray(entries) || !entries.length || !entries.every(pair =>
                Array.isArray(pair) && pair.length === 2 && typeof pair[0] === 'string')) return reply(400);
            if (!authorized()) return reply(503);
            const proof = await runtime.admit(request, structuredClone(entries));
            if (!authorized()) return reply(503);
            if (!proof || !exactObservation(proof.form, proof.form) || !exactObservation(proof.form.observed, target) ||
                !exactObservation(proof.business, proof.business)) return reply(409);
            const mapped = mapAgentCallback(entries, proof.attempt);
            if (!mapped || !exactObservation(mapped.business, proof.business)) return reply(409);
            const outcome = await reserveAgentSubmission(store, entries, proof.attempt, proof.directory,
                proof.href, proof.choice, proof.reviewed, proof.form, proof.current);
            return reply(authorized() && outcome === 'reserved' ? 201 : 409);
        } catch {
            return reply(400);
        }
    };
}
