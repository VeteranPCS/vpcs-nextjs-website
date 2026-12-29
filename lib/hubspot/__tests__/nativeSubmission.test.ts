import { describe, expect, it, vi } from 'vitest';
import { claimSelectedAgent, type SelectedAgentClaimStore } from '../claimSelectedAgent';
import { readNativeSubmission, type NativeSubmissionReader } from '../nativeSubmission';

vi.mock('server-only', () => ({}));

function fixture() {
    const scope = { requestId: 'request-one', state: 'CO' };
    const target = { environment: 'offline', account: 'sample', form: 'agent', revision: 'v1' };
    const transaction = { areaId: 'transaction', city: 'Boulder' };
    const selection = {
        ...scope, verified: true, identity: { ...target }, assignmentRevision: 'a1', directoryVersion: 'd1',
        binding: { contact: 'partner', areaId: 'coverage' }, transaction,
    } as const;
    const form = { ...scope, verified: true, service: 'agent', bucket: 'chose_an_agent',
        observed: { ...target }, optIn: false } as const;
    const current = {
        ...scope, verified: true, service: 'agent', coverageAreaId: 'coverage', directoryVersion: 'd1',
        assignment: { ...scope, agentId: 'partner', revision: 'a1', status: 'eligible' },
        area: { ...scope, ...transaction, verified: true },
    } as const;
    const customer = {
        requestId: 'request-one', customerKey: 'person', contactId: 'customer', currentIdentityRevision: 'i1',
        identityEvidence: {
            source: 'independent-server', coverage: 'complete', resolution: 'verified-new-native',
            revision: 'i1', requestId: 'request-one', target: { ...target }, customerKey: 'person',
            contactId: 'customer', distinctIdentities: 1, unresolved: 0, conflicts: 0,
        },
    };
    const fields = {
        firstname: 'Alex', lastname: 'Example', email: 'alex@example.test', mobilephone: '+12025550100',
        vpcs_destination_state: 'co', vpcs_customer_intake_bucket: 'chose_an_agent',
    };
    const pin = {
        submissionKey: 'native-one', requestId: 'request-one', target: { ...target },
        originalSelection: JSON.stringify(selection), customerBinding: JSON.stringify(customer.identityEvidence),
        retainedBinding: JSON.stringify({ identity: target, requestId: 'request-one', fields, optIn: false }),
    };
    const entries = Object.entries(fields);
    const input = [entries, selection, form, current, { outcome: 'new' }] as const;
    const row = {
        requestId: 'request-one', submissionKey: 'native-one', target: { ...target }, status: 'accepted',
        originalSelection: pin.originalSelection, optIn: false,
        entries: [['firstname', ' Alex '], ['lastname', 'Example'], ['email', 'Alex@example.test'],
            ['mobilephone', '+1 (202) 555-0100'], ['vpcs_destination_state', 'co'],
            ['vpcs_customer_intake_bucket', 'chose_an_agent']],
    };
    const result = { source: 'native-submission', coverage: 'complete', matches: [row] };
    const readOriginal = vi.fn(async () => result);
    const read = () => readNativeSubmission({ readOriginal } as unknown as NativeSubmissionReader, pin, customer, ...input);
    return { pin, customer, input, row, result, readOriginal, read };
}

describe('independent native submission acquisition', () => {
    it('normalizes original pairs, preserves the raw record and still requires a winning claim', async () => {
        const { read, readOriginal, result, pin, input, customer } = fixture();
        const raw = JSON.stringify(result);
        const receipt = await read();
        expect(readOriginal).toHaveBeenCalledWith({
            target: pin.target, requestId: pin.requestId, submissionKey: pin.submissionKey,
        });
        expect(JSON.stringify(result)).toBe(raw);
        if (receipt === 'hold') throw new Error('Expected independent receipt');
        expect(receipt.binding).toEqual(JSON.parse(pin.retainedBinding));
        expect(Object.isFrozen(receipt)).toBe(true);
        const store: SelectedAgentClaimStore = {
            async createIfAbsent(requestId, claim) { return { status: 'created', requestId, claim }; },
        };
        expect(await claimSelectedAgent(store, 500, receipt, customer, ...input)).toMatchObject({ kind: 'propose-first-write' });
        expect(await claimSelectedAgent({ createIfAbsent: async () => ({ status: 'exists' }) },
            500, receipt, customer, ...input)).toBe('hold');
    });

    it.each(['', ' ', '\0', '\u200b', '\ud800', 'key\udfff', 'key\u202eone', 'key\ufe0f', 'key\n'])(
        'rejects an unsafe key before lookup even when the row agrees %#', async key => {
            const { read, pin, row, readOriginal } = fixture();
            pin.submissionKey = row.submissionKey = key;
            expect(await read()).toBe('hold');
            expect(readOriginal).not.toHaveBeenCalled();
        });

    it('preserves an opaque submission key exactly, including punctuation and valid Unicode', async () => {
        const { read, pin, row, readOriginal } = fixture();
        const key = 'Ab:9/Ω+𐐀_1==';
        pin.submissionKey = row.submissionKey = key;
        expect(await read()).toMatchObject({ status: 'accepted' });
        expect(readOriginal).toHaveBeenCalledWith(expect.objectContaining({ submissionKey: key }));
        row.submissionKey = key.toLowerCase();
        expect(await read()).toBe('hold');
    });

    it.each(['environment', 'account', 'form', 'revision'])('requires the pinned %s', async key => {
        const { row, read } = fixture();
        Object.assign(row.target, { [key]: 'other' });
        expect(await read()).toBe('hold');
    });

    it.each([
        { status: 'pending' }, { submissionKey: 'other' }, { requestId: 'other' }, { optIn: true },
        { originalSelection: '{}' }, { conflict: true },
    ])('rejects contradictory record %#', async patch => {
        const { row, read } = fixture();
        Object.assign(row, patch);
        expect(await read()).toBe('hold');
    });

    it.each(['browser', 'contact', 'partial', 'missing', 'duplicate', 'error', 'hidden'])(
        'holds %s acquisition', async mode => {
            const { read, result, row, readOriginal } = fixture();
            if (mode === 'browser' || mode === 'contact') result.source = mode;
            if (mode === 'partial') result.coverage = 'partial';
            if (mode === 'missing') result.matches = [];
            if (mode === 'duplicate') result.matches.push(structuredClone(row));
            if (mode === 'error') readOriginal.mockRejectedValueOnce(new Error('unavailable'));
            if (mode === 'hidden') Object.defineProperty(row, 'conflict', { value: true });
            expect(await read()).toBe('hold');
            expect(readOriginal).toHaveBeenCalledTimes(1);
        });

    it.each([['email', 'other@example.test'], ['mobilephone', '2025550101'], ['firstname', 'Other'],
        ['vpcs_destination_state', 'wy'], ['vpcs_customer_intake_bucket', 'asked_to_be_matched']])(
        'rejects a changed native %s', async (field, value) => {
            const { read, row } = fixture();
            row.entries.find(pair => pair[0] === field)![1] = value;
            expect(await read()).toBe('hold');
        });

    it.each(['email', 'agent_id', 'requestId'])('rejects duplicate or unauthorized %s pairs', async key => {
        const { read, row } = fixture();
        row.entries.push([key, 'alex@example.test']);
        expect(await read()).toBe('hold');
    });

    it('rejects coordinated field and partner substitutions against the previously pinned context', async () => {
        const { read, input, row, readOriginal } = fixture();
        input[0].push(['vpcs_destination_base', 'Other']);
        row.entries.push(['vpcs_destination_base', 'Other']);
        expect(await read()).toBe('hold');
        input[0].pop();
        row.entries.pop();
        Object.assign(input[1].binding, { contact: 'another' });
        Object.assign(input[3].assignment, { agentId: 'another' });
        row.originalSelection = JSON.stringify(input[1]);
        expect(await read()).toBe('hold');
        expect(readOriginal).not.toHaveBeenCalled();
    });

    it('holds stale customer resolution and changes during acquisition', async () => {
        const { read, customer, pin, readOriginal } = fixture();
        customer.currentIdentityRevision = 'i2';
        expect(await read()).toBe('hold');
        expect(readOriginal).not.toHaveBeenCalled();
        customer.currentIdentityRevision = 'i1';
        const pending = read();
        pin.submissionKey = 'later';
        expect(await pending).toBe('hold');
    });
});
