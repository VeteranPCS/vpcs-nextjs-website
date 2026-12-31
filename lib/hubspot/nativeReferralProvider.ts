import 'server-only';
import { createHubSpotReferralRequestReader } from './hubspotReferralRequestTransport';
import { exactObservation } from './intakeReadback';
import { createNativeFormTransport, type NativeTransportPorts } from './nativeFormTransport';
import { nativeStartReceipt, type StartReader, type StartWriter } from './nativeStartReceipt';

type Form = Parameters<typeof createNativeFormTransport>;
type Receipt = Parameters<typeof nativeStartReceipt>;
type Reads = Pick<NativeTransportPorts, 'verifiedBinding' | 'definitionGet' | 'originals'>;
type Initial = Pick<NativeTransportPorts, 'custody' | 'anonymousFetch'> & {
    actor: string; writer: StartWriter;
};

function check(value: unknown): asserts value {
    if (!value) throw new Error('Native referral held');
}

/** Supply initial only in the invocation that won the reservation, using that
 * same store's custody handle. Recovery never receives an insertion capability. */
export async function createNativeReferralProvider(
    scope: Form[0], binding: Form[1], config: Receipt[0], reservation: Receipt[1],
    reader: StartReader, forms: Reads, timeoutMs: number, initial?: Initial,
) {
    try {
        const inputs = { scope, binding, config, reservation };
        check(exactObservation(inputs, inputs));
        const snapshot = structuredClone(inputs);
        const { requestId, attempt, publication, record } = snapshot.reservation;
        const { reservedAtMs, expiresAtMs } = JSON.parse(record).reservation;
        check(requestId === binding.requestId && attempt === binding.attempt &&
            publication === JSON.stringify(binding.published) && exactObservation(config.target, scope.target) &&
            scope.fromMs === reservedAtMs && scope.throughMs <= expiresAtMs);
        // Original-answer coverage is inclusive. Reservation expiry is exclusive.
        const lastStartMs = Math.min(snapshot.scope.throughMs, expiresAtMs - 1);
        const inWindow = (ms: number) => Number.isSafeInteger(ms) && ms >= snapshot.scope.fromMs && ms <= lastStartMs;
        const { verifiedBinding, definitionGet, originals } = forms;
        const { marker, nowMs, current, inspect, get } = reader;
        const { actor, writer, custody, anonymousFetch } = initial ?? {};
        const granted = writer?.granted;
        const postOnce = writer?.postOnce;
        const receipts = nativeStartReceipt(config, reservation, reader, timeoutMs, initial);
        const recovery = initial ? undefined : createHubSpotReferralRequestReader(config, reservation, reader, timeoutMs);
        const source = custody ?? recovery?.custody;
        check(source && (!initial || (actor?.trim() && custody && typeof anonymousFetch === 'function' &&
            typeof granted === 'function' && typeof postOnce === 'function')));
        const { readMarker } = source;
        const createOnce = custody?.createOnce;
        const valid = () => exactObservation(inputs, snapshot) && reader.current === current && reader.inspect === inspect &&
            reader.get === get && reader.marker === marker && reader.nowMs === nowMs &&
            reader.current(structuredClone(reservation)) === true && exactObservation(reader.inspect(), config) &&
            forms.verifiedBinding === verifiedBinding && forms.definitionGet === definitionGet && forms.originals === originals &&
            source.readMarker === readMarker && (!initial || (initial.actor === actor && initial.writer === writer &&
                writer?.granted === granted && writer?.postOnce === postOnce && initial.custody === custody &&
                custody?.createOnce === createOnce && initial.anonymousFetch === anonymousFetch));
        let observed: string | undefined;
        let clock: number | undefined;
        return await createNativeFormTransport(scope, binding, {
            verifiedBinding: () => valid() ? forms.verifiedBinding() : null,
            definitionGet: (url, options) => forms.definitionGet(url, options),
            originals,
            nowMs() {
                check(valid());
                clock = reader.nowMs();
                return clock;
            },
            custody: {
                async createOnce(id, ref, value) {
                    if (!custody || !valid() || id !== requestId || ref !== attempt) return null;
                    return custody.createOnce(id, ref, value);
                },
                async readMarker(id) {
                    check(valid() && id === requestId);
                    const result = await source.readMarker(id);
                    const saved = reader.marker(structuredClone(reservation));
                    check(valid() && typeof saved === 'string' && (!observed || observed === saved) &&
                        exactObservation(result, { coverage: 'complete', records: [saved] }));
                    observed = saved;
                    return result;
                },
            },
            anonymousFetch(url, options) {
                const start = clock;
                check(initial && anonymousFetch && valid() && observed && start !== undefined && inWindow(start) &&
                    reader.marker(structuredClone(reservation)) === observed &&
                    initial.writer.granted(structuredClone(reservation), initial.actor,
                        Object.freeze({ requestId, marker: observed, startedAtMs: start })) === true && valid());
                // Re-sample after all external authorization checks, immediately before invoking the pinned sender.
                const invocation = nowMs.call(reader);
                check(inWindow(invocation) && invocation >= start && !options.signal.aborted);
                return anonymousFetch.call(initial, url, options);
            },
            recordStart: start => receipts.recordStart(start),
            async readStart(id) {
                const evidence = await receipts.readStart(id);
                const start = evidence.records[0];
                check(start && inWindow(start.startedAtMs));
                return evidence;
            },
        }, timeoutMs);
    } catch {
        throw new Error('Native referral held');
    }
}
