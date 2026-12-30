import 'server-only';
import { z } from 'zod';
import { regionalOwner } from './agentForm';
import { exactObservation, matchesCustomerBinding, type CustomerExpectation } from './intakeReadback';

const key = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/);
const decimal = z.string().regex(/^[1-9][0-9]{0,19}$/);
const providerId = z.union([decimal, z.number().int().positive()]).transform(String);
const form = z.string().regex(/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i);
const instant = z.number().int().positive().max(8_640_000_000_000_000);
const scope = z.strictObject({
    deployment: z.literal('hubspot-dev-test'), protection: z.literal('protected'),
    audience: z.literal('contact-profile:GET'), purpose: z.literal('exclusive-new-synthetic'),
    requestId: key, customerBinding: z.string().min(1), originalSelection: z.string().min(1),
    target: z.strictObject({ environment: z.literal('dev-test'), account: decimal, form, revision: key }),
    heldOriginal: z.strictObject({ form, revision: key }),
    fromMs: instant, throughMs: instant,
});
const selection = z.strictObject({
    requestId: key, verified: z.literal(true), state: z.literal('CO'), identity: scope.shape.target,
    assignmentRevision: key, directoryVersion: key, regionalOwner,
    binding: z.strictObject({ contact: key, areaId: key }),
    transaction: z.strictObject({ areaId: key, city: z.string().trim().min(1) }),
});

// Deliberately narrow synthetic profile. Discard values and other provider metadata.
const profile = z.object({
    partial: z.literal(false).optional(),
    paging: z.object({ next: z.never().optional() }).optional(),
    vid: providerId, 'canonical-vid': providerId, 'merged-vids': z.tuple([]),
    'portal-id': providerId, 'is-contact': z.literal(true),
    properties: z.object({ hs_object_id: z.object({ value: decimal }) }),
    'identity-profiles': z.tuple([z.object({
        vid: providerId,
        identities: z.tuple([z.object({ type: z.literal('EMAIL'), 'is-primary': z.literal(true) })]),
    })]),
    'form-submissions': z.tuple([z.object({
        'conversion-id': key, timestamp: instant, 'form-id': form, 'portal-id': providerId,
    })]),
});

type Scope = z.infer<typeof scope>;
export interface IsolatedContactConversionPort {
    // Server independently checks account, copy revision, ownership of the new
    // synthetic Contact, retained selection and exclusive window before and after GET.
    verifiedScope(): Scope | null;
    authenticatedGet(url: string, options: Readonly<{
        method: 'GET'; redirect: 'error'; cache: 'no-store'; signal: AbortSignal;
    }>): Promise<Pick<Response, 'url' | 'redirected' | 'status' | 'headers' | 'json'>>;
}

/** Corroboration only. The event cannot establish request/conversion uniqueness,
 * identify an accepted submission, or authorize a write. No Forms input. */
export async function readIsolatedContactConversion(
    approved: Scope, customer: CustomerExpectation, port: IsolatedContactConversionPort, timeoutMs: number,
) {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        if (!exactObservation(approved, approved) || !exactObservation(customer, customer) ||
            !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) return 'hold';
        const pin = scope.parse(approved);
        const { target, heldOriginal, requestId, customerBinding, originalSelection, fromMs, throughMs } = pin;
        const person = structuredClone(customer);
        const vid = decimal.parse(person.contactId);
        const original = JSON.parse(originalSelection);
        const selected = selection.parse(original);
        if (fromMs >= throughMs || target.form.toLowerCase() === heldOriginal.form.toLowerCase() ||
            target.revision === heldOriginal.revision || JSON.stringify(original) !== originalSelection ||
            !exactObservation(original, selected) || !exactObservation(selected.identity, target) ||
            selected.requestId !== requestId || selected.binding.contact === vid ||
            selected.regionalOwner.account !== target.account || selected.regionalOwner.requestId !== requestId ||
            !matchesCustomerBinding({ requestId, identity: target }, person, customerBinding) ||
            JSON.parse(customerBinding).resolution !== 'verified-new-native') return 'hold';

        const { authenticatedGet, verifiedScope } = port;
        const deadline = performance.now() + timeoutMs;
        const current = () => port.authenticatedGet === authenticatedGet && port.verifiedScope === verifiedScope &&
            exactObservation(verifiedScope.call(port), pin) && exactObservation(approved, pin) &&
            exactObservation(customer, person) && !controller.signal.aborted && performance.now() < deadline;
        if (!current()) return 'hold';
        const url = 'https://api.hubapi.com/contacts/v1/contact/vid/' + vid +
            '/profile?property=hs_object_id&propertyMode=value_only&formSubmissionMode=all&showListMemberships=false';
        const timeout = new Promise<never>((_, reject) => {
            timer = setTimeout(() => { controller.abort(); reject(new Error()); }, timeoutMs);
        });
        const response = await Promise.race([timeout, authenticatedGet.call(port, url, Object.freeze({
            method: 'GET', redirect: 'error', cache: 'no-store', signal: controller.signal,
        }))]);
        const valid = () => current() && response.url === url && response.redirected === false &&
            response.status === 200 && !response.headers.has('content-range') &&
            /^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i.test(
                response.headers.get('content-type')?.trim() ?? '');
        if (!valid()) return 'hold';
        const raw: unknown = await Promise.race([timeout, response.json()]);
        if (!valid() || !exactObservation(raw, raw)) return 'hold';
        const row = profile.parse(raw);
        const [event] = row['form-submissions'];
        if (row.vid !== vid || row['canonical-vid'] !== vid || row.properties.hs_object_id.value !== vid ||
            row['identity-profiles'][0].vid !== vid || row['portal-id'] !== target.account ||
            event['portal-id'] !== target.account || event['form-id'] !== target.form ||
            event.timestamp < fromMs || event.timestamp > throughMs ||
            event['conversion-id'] === requestId || !valid()) return 'hold';
        return Object.freeze({ conversionId: event['conversion-id'], submittedAt: event.timestamp });
    } catch {
        return 'hold';
    } finally {
        clearTimeout(timer);
        controller.abort();
    }
}
