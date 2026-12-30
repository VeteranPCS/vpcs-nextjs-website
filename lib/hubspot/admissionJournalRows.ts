import 'server-only';
import { z } from 'zod';
import type { AdmissionPort } from './agentAdmissionStorage';
import { agentAdmissionReceipt } from './agentAdmissionReceipt';
import { exactObservation } from './intakeReadback';

type Pin = AdmissionPort['bound'];
type Receipt = Exclude<ReturnType<typeof agentAdmissionReceipt>, 'hold'>;
type Journals = Pick<AdmissionPort, 'dispatch' | 'acknowledgments'>;
type Role = 'd' | 'a';
type Reader = {
    readonly bound: Pin;
    // A direct, authoritative lookup. Missing or weak reads must reject.
    read(key: string): Promise<{ binding: Pin; consistency: 'strong'; properties: Receipt }>;
};
type Writer = Reader & {
    // Independently authorized atomic insert over BOTH unique columns.
    // Only the inserting invocation may receive the exact created properties.
    insert(properties: Receipt): Promise<{ binding: Pin; properties: Receipt } | null>;
};

const physical = z.strictObject({
    id: z.string().regex(/^[1-9]\d{0,19}$/), createdAt: z.iso.datetime(), updatedAt: z.iso.datetime(),
});

// Internal INT420 row mapping only. No endpoint, identity or privileges are
// inferred from the object type. The reservation itself retains the bare attempt.
function rows(pin: Pin, admission: Parameters<typeof agentAdmissionReceipt>, reader: Reader) {
    if (!exactObservation(pin, pin)) throw new Error('Invalid journal binding');
    const bound = structuredClone(pin);
    const properties = agentAdmissionReceipt(...admission);
    if (properties === 'hold' || !exactObservation(bound.target, admission[0].draft.target) ||
        !/^2-[1-9]\d{0,18}$/.test(bound.objectType)) throw new Error('Invalid journal receipt');
    function matchesMarker(marker: string) {
        const saved = JSON.parse(marker);
        return JSON.stringify(saved) === marker && exactObservation(saved, { pin: bound, properties });
    }
    const request = admission[0].approval.requestId;
    const { attempt } = properties;
    const { read } = reader;
    function check(ok: unknown): void {
        if (!ok || reader.read !== read || !exactObservation(pin, bound) || !exactObservation(reader.bound, bound) ||
            !exactObservation(agentAdmissionReceipt(...admission), properties)) throw new Error('Journal unavailable');
    }
    function encode(role: Role, id: string, payload: string) {
        check(id === request && typeof payload === 'string');
        if (role === 'd') check(matchesMarker(payload));
        else {
            const { marker, physical: observed } = JSON.parse(payload);
            check(matchesMarker(marker));
            const saved = physical.parse(observed);
            check(Date.parse(saved.createdAt) <= Date.parse(saved.updatedAt) &&
                payload === JSON.stringify({ marker, physical: saved }));
        }
        return Object.freeze({ intake_row_key: role + '-' + request, attempt: role + '-' + attempt, payload });
    }
    const lookup = (role: Role) => async (id: string) => {
        check(id === request);
        const result = await read.call(reader, role + '-' + id);
        check(exactObservation(result, result));
        const payload = result.properties.payload;
        check(exactObservation(result, { binding: bound, consistency: 'strong', properties: encode(role, id, payload) }));
        return { coverage: 'complete' as const, records: [payload] };
    };
    return { check, bound, encode, lookup, attempt };
}

export function admissionJournalReaders(pin: Pin, reader: Reader, ...admission: Parameters<typeof agentAdmissionReceipt>) {
    const { lookup } = rows(pin, admission, reader);
    return { dispatch: { readMarker: lookup('d') }, acknowledgments: { readMarker: lookup('a') } };
}

export function admissionJournalRows(
    pin: Pin, writer: Writer, ...admission: Parameters<typeof agentAdmissionReceipt>
): Journals {
    const journal = rows(pin, admission, writer);
    const { insert } = writer;
    const create = (role: Role) => {
        let spent = false;
        return async (id: string, payload: string, attempt: string) => {
            if (spent) return null;
            spent = true;
            try {
                if (writer.insert !== insert || attempt !== journal.attempt) return null;
                const properties = journal.encode(role, id, payload);
                const result = await insert.call(writer, properties);
                journal.check(writer.insert === insert && exactObservation(result, { binding: journal.bound, properties }));
                return payload;
            } catch {
                return null;
            }
        };
    };
    const dispatch = create('d');
    const acknowledge = create('a');
    return {
        dispatch: { readMarker: journal.lookup('d'), createOnce: (id, ref, value) => dispatch(id, value, ref) },
        acknowledgments: { readMarker: journal.lookup('a'), createOnce: (id, value) => acknowledge(id, value, journal.attempt) },
    };
}
