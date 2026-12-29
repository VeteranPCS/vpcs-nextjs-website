import 'server-only';
import { randomUUID } from 'node:crypto';
import type { SelectedAgentClaimStore } from './claimSelectedAgent';
import { isDeepStrictEqual, types } from 'node:util';
import { z } from 'zod';
import { matchesCustomerBinding } from './intakeReadback';
import { resolveIntakeOwner } from './intake';
import { notes, sources } from './websiteAgentFields';
import { manualDeadline } from './manualIntake';

// Normalized server evidence for contact_lender. These are not provider field names.
const key = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/);
const target = z.strictObject({ environment: key, account: key, form: key, revision: key });
const scope = { requestId: key, target, service: z.literal('lender') };
const state = z.string().regex(/^[A-Z]{2}$/);
const name = z.string().max(120).regex(/[\p{L}\p{N}]/u)
    .regex(/^[^\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]+$/u)
    .refine(value => value === value.trim());
const singleLine = z.string().regex(/^[^\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]*$/u).trim();
const locationHint = singleLine.max(255).optional();
const contactFields = z.strictObject({
    firstName: name, lastName: name,
    email: singleLine.max(200).pipe(z.email()).transform(value => value.toLowerCase()),
    phone: singleLine.nullish().transform(value => value ? value.replace(/[\s().-]/g, '') : null)
        .pipe(z.string().regex(/^\+?[1-9]\d{9,14}$/).nullable()),
    currentBase: locationHint, destinationBase: locationHint,
});
function normalizeLocations<T extends z.output<typeof contactFields>>(value: T) {
    const { currentBase, destinationBase, ...contact } = value;
    return { ...contact, ...(currentBase && { currentBase }), ...(destinationBase && { destinationBase }) };
}
const fields = contactFields.transform(normalizeLocations);
const websiteFields = contactFields.extend({
    howDidYouHear: z.enum(['', ...sources.keys()]).optional(),
    tellusMore: notes.optional(), additionalComments: notes.optional(),
}).transform(normalizeLocations);
const selection = z.strictObject({ kind: z.literal('selected'), lenderId: key, revision: key });
const coreRequest = z.strictObject({
    ...scope, source: z.literal('contact_lender'), state, fields, customerKey: key,
    choice: z.discriminatedUnion('kind', [selection, z.strictObject({ kind: z.literal('matching') })]),
    optIn: z.boolean().nullable(),
});
// Only independently retained offline website requests can include the additional answers.
const websiteRequest = coreRequest.extend({
    websiteProfile: z.strictObject({
        kind: z.literal('offline-lender-website'), verified: z.literal(true),
        target: target.extend({ environment: z.literal('offline') }),
    }),
    fields: websiteFields,
}).refine(value => isDeepStrictEqual(value.target, value.websiteProfile.target));
const request = z.union([coreRequest, websiteRequest]);
export type LenderRequest = z.input<typeof request>;

const verified = { ...scope, verified: z.literal(true), matches: z.literal(1) };
const acceptance = z.strictObject({
    ...verified, source: z.literal('independent-server'), status: z.literal('accepted'),
    // Independently retained post-native resolution, separate from submitted fields.
    customerBinding: z.string(), original: z.string(), receivedAt: z.iso.datetime({ offset: true }),
});
const customer = z.strictObject({
    ...verified, customerKey: key, contactId: key, unresolved: z.literal(0), conflicts: z.literal(0),
    currentIdentityRevision: key, identityEvidence: z.unknown(),
});
const ownership = z.strictObject({ ...verified, region: key, ownerId: key, pipeline: z.literal('lender') });
const eligibility = z.strictObject({
    ...verified, role: z.literal('lender'), state, lenderId: key, revision: key, status: z.literal('eligible'),
});
const deadline = z.strictObject({
    ...verified, receivedAt: z.iso.datetime({ offset: true }), dueAt: z.iso.datetime({ offset: true }).optional(),
});
const writer = z.strictObject({
    ...scope, source: z.literal('durable-claim'), status: z.literal('initial-grant'), matches: z.literal(1),
    holderId: key, retained: z.string(), customerBinding: z.string(), originalSelection: z.string().min(1),
});
const evidence = z.strictObject({
    authenticated: z.literal(true), ...scope, invocationId: key,
    acceptance: z.unknown(), customer: z.unknown(), ownership: z.unknown(),
    current: z.unknown(), deadline: z.unknown(), calendar: z.unknown().optional(), writer: z.unknown(),
});

const beforeGrant = evidence.omit({ writer: true, invocationId: true });

// Reject accessors and concealed conflicts before the schemas read any values.
function plain(value: unknown, seen = new Set<object>()): boolean {
    if (value === null || typeof value !== 'object') return true;
    if (types.isProxy(value) || seen.has(value)) return false;
    const array = Array.isArray(value);
    if (Object.getPrototypeOf(value) !== (array ? Array.prototype : Object.prototype)) return false;
    const keys = Reflect.ownKeys(value);
    if (array && (keys.length !== value.length + 1 || keys.pop() !== 'length')) return false;
    seen.add(value);
    const valid = keys.every((field, index) => {
        if (array && field !== String(index)) return false;
        const descriptor = Object.getOwnPropertyDescriptor(value, field);
        return typeof field === 'string' && descriptor?.enumerable === true &&
            Object.prototype.hasOwnProperty.call(descriptor, 'value') && plain(descriptor.value, seen);
    });
    seen.delete(value);
    return valid;
}

type Hold = 'request' | 'authentication' | 'acceptance' | 'customer' | 'ownership' |
    'eligibility' | 'manual-context' | 'deadline' | 'writer';
const hold = (reason: Hold) => ({ kind: 'hold', reason } as const);

/** Compare independently supplied server evidence only. The original is JSON.stringify
 * of the normalized accepted request. The claim issuer owns uniqueness and consumption.
 */
export function planLenderIntake(candidate: unknown, server: unknown) {
    return evaluateLenderIntake(candidate, server, 'granted');
}

function evaluateLenderIntake(candidate: unknown, server: unknown, mode: 'preflight' | 'granted') {
    if (!plain(candidate)) return hold('request');
    const parsed = request.safeParse(candidate);
    if (!parsed.success) return hold('request');
    const { requestId, target, state, choice, customerKey, fields } = parsed.data;
    const matches = (part: Pick<LenderRequest, 'requestId' | 'target'>) =>
        part.requestId === requestId && isDeepStrictEqual(part.target, target);

    if (!plain(server)) return hold('authentication');
    const context = (mode === 'granted' ? evidence : beforeGrant).safeParse(server);
    if (!context.success || !matches(context.data)) return hold('authentication');
    const trusted = context.data;
    const accepted = acceptance.safeParse(trusted.acceptance);
    if (!accepted.success || !matches(accepted.data)) return hold('acceptance');
    const { original, receivedAt, customerBinding } = accepted.data;
    try {
        const saved = JSON.parse(original);
        // Compare normalized request fields only. The writer remains bound to the exact original bytes.
        const retained = request.safeParse(saved);
        if (JSON.stringify(saved) !== original || !retained.success ||
            !isDeepStrictEqual(retained.data, parsed.data)) return hold('acceptance');
    } catch {
        return hold('acceptance');
    }

    const resolved = customer.safeParse(trusted.customer);
    if (!resolved.success || !matches(resolved.data) || resolved.data.customerKey !== customerKey) return hold('customer');
    const { contactId, currentIdentityRevision, identityEvidence } = resolved.data;
    if (!matchesCustomerBinding({ requestId, identity: target }, {
        requestId, customerKey, contactId, currentIdentityRevision, identityEvidence,
    }, customerBinding)) return hold('customer');
    const region = resolveIntakeOwner(state);
    const owner = ownership.safeParse(trusted.ownership);
    if (!region || !owner.success || !matches(owner.data) || owner.data.region !== region.region) return hold('ownership');

    const common = {
        requestId, service: 'lender', state, customer: { role: 'customer', contactId },
        owner: { ...region, ownerId: owner.data.ownerId },
    } as const;
    let originalSelection: string | undefined;
    if (mode === 'granted') {
        if (!('writer' in trusted) || !('invocationId' in trusted)) return hold('writer');
        const grant = writer.safeParse(trusted.writer);
        if (!grant.success || !matches(grant.data) || grant.data.holderId !== trusted.invocationId ||
            grant.data.retained !== original || grant.data.customerBinding !== customerBinding) return hold('writer');
        originalSelection = grant.data.originalSelection;
    }

    if (choice.kind === 'matching') {
        if (trusted.current !== null) return hold('manual-context');
        const due = deadline.safeParse(trusted.deadline);
        if (!due.success || !matches(due.data) || due.data.receivedAt !== receivedAt) return hold('deadline');
        const dueAt = manualDeadline(requestId, { verified: true, requestId, receivedAt }, trusted.calendar);
        // Missing coverage keeps the request with its owner. Never adopt an unverified timestamp.
        if (dueAt !== null && due.data.dueAt !== undefined && due.data.dueAt !== dueAt) return hold('deadline');
        const plan = { ...common, kind: 'manual', lender: null, dueAt } as const;
        if (originalSelection !== undefined) {
            // Without current calendar coverage we can retain the original owner only.
            // Never promote a historical deadline to a freshly verified one.
            let compared = plan;
            if (dueAt === null) {
                try {
                    const saved = z.iso.datetime().safeParse(JSON.parse(originalSelection)?.plan?.dueAt);
                    if (!saved.success) return hold('writer');
                    compared = { ...plan, dueAt: saved.data };
                } catch {
                    return hold('writer');
                }
            }
            if (originalSelection !== winningSelection(receivedAt, compared)) return hold('writer');
        }
        return plan;
    }

    const current = eligibility.safeParse(trusted.current);
    if (!current.success || !matches(current.data) || trusted.deadline !== null ||
        current.data.state !== state || current.data.lenderId !== choice.lenderId ||
        current.data.revision !== choice.revision || choice.lenderId === contactId) return hold('eligibility');
    const plan = {
        ...common, kind: 'plan', pipeline: owner.data.pipeline,
        title: `${fields.firstName} ${fields.lastName} - ${state}`,
        lender: { role: 'assigned-lender', contactId: choice.lenderId, revision: choice.revision },
    } as const;
    if (originalSelection !== undefined && originalSelection !== winningSelection(receivedAt, plan)) return hold('writer');
    return plan;
}

function winningSelection(receivedAt: string, plan: { service: 'lender' }) {
    return JSON.stringify({ service: plan.service, receivedAt, plan });
}

// Validate the same evidence before native lookup and again before reservation.
export function preflightLender(candidate: unknown, server: unknown) {
    const plan = evaluateLenderIntake(candidate, server, 'preflight');
    if (plan.kind === 'hold' || (plan.kind === 'manual' && !plan.dueAt)) return null;
    const context = beforeGrant.parse(server);
    return { plan, context, accepted: acceptance.parse(context.acceptance), normalized: request.parse(candidate) };
}

/** Server-only acquisition. The same provider must atomically reserve bare request IDs
 * across services. A hold never cancels an insert or permits an automatic retry.
 */
export async function claimLenderIntake(
    store: SelectedAgentClaimStore, timeoutMs: number, candidate: unknown, server: unknown,
) {
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) return 'hold' as const;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        const expires = performance.now() + timeoutMs;
        if (!plain(candidate) || !plain(server)) return 'hold' as const;
        const snapshot = structuredClone({ candidate, server });
        const checked = preflightLender(snapshot.candidate, snapshot.server);
        if (!checked) return 'hold' as const;
        const { plan, context, accepted } = checked;
        const { requestId, target, service } = context;
        const { original, receivedAt, customerBinding } = accepted;
        const claim = Object.freeze({
            holderId: randomUUID(), retained: original, customerBinding,
            originalSelection: winningSelection(receivedAt, plan),
        });
        const remaining = Math.ceil(expires - performance.now());
        if (remaining <= 0) return 'hold' as const;
        const timeout = new Promise<null>(resolve => {
            timer = setTimeout(() => resolve(null), remaining);
        });
        const result = await Promise.race([store.createIfAbsent(requestId, claim), timeout]);
        if (performance.now() >= expires || !plain(result) ||
            !isDeepStrictEqual(result, { status: 'created', requestId, claim }) ||
            !plain(candidate) || !plain(server) || !isDeepStrictEqual({ candidate, server }, snapshot)) return 'hold' as const;

        // Only the confirmed insert supplies the historical writer for independent readback.
        const grant = Object.freeze({
            requestId, target: Object.freeze(target), service, source: 'durable-claim', status: 'initial-grant',
            matches: 1, holderId: claim.holderId, retained: original, customerBinding, originalSelection: claim.originalSelection,
        } as const);
        const confirmed = planLenderIntake(snapshot.candidate, { ...context, invocationId: grant.holderId, writer: grant });
        if (!isDeepStrictEqual(confirmed, plan) || performance.now() >= expires) return 'hold' as const;
        Object.freeze(plan.customer);
        Object.freeze(plan.owner);
        if (plan.lender) Object.freeze(plan.lender);
        return Object.freeze({
            kind: plan.kind === 'manual' ? 'propose-manual-queue' : 'propose-first-write',
            plan: Object.freeze(plan), writer: grant,
        } as const);
    } catch {
        return 'hold' as const;
    } finally {
        clearTimeout(timer);
    }
}
