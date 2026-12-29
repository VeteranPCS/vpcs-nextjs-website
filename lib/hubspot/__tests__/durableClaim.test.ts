import { execFile, fork } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { planLenderIntake, type LenderRequest } from '../lenderIntake';
import { rebuildManualClaim } from '../claimSelectedAgent';
import { confirmManualIntake } from '../confirmSelectedAgent';
import {
    claimNativeAgent, claimNativeAgentReview, claimNativeManualIntake, claimNativeLenderIntake, type AttemptCustody, type DurableClaimTransport,
} from '../durableClaim';
import type { NativeAgentReview, NativeManualIntent, NativeSubmissionReader } from '../nativeSubmission';

vi.mock('server-only', () => ({}));

const index = {
    environment: 'offline', account: 'sample', objectType: 'sample_claim',
    requestProperty: 'sample_request', evidenceProperty: 'sample_original', revision: 'v1',
};
const attestation = {
    ...index, purpose: 'dedicated-request-claims', unique: true, writable: true, immutable: true,
} as const;

function memoryCustody(): AttemptCustody {
    const markers = new Map<string, string>();
    return {
        async readMarker(key) {
            const saved = markers.get(key);
            return { coverage: 'complete', records: saved ? [saved] : [] };
        },
        async createOnce(key, evidence) {
            if (markers.has(key)) return null;
            markers.set(key, evidence);
            return evidence;
        },
    };
}

function fixture(custody = memoryCustody()) {
    const scope = { requestId: 'sample-request', state: 'CO' };
    const target = { environment: 'offline', account: 'sample', form: 'sample-form', revision: 'v1' };
    const area = { areaId: 'transaction', city: 'Boulder' };
    const selection = {
        ...scope, verified: true, identity: target, assignmentRevision: 'a1', directoryVersion: 'd1',
        binding: { contact: 'agent', areaId: 'coverage' }, transaction: area,
    } as const;
    const form = { ...scope, verified: true, service: 'agent', bucket: 'chose_an_agent', observed: target } as const;
    const current = {
        ...scope, verified: true, service: 'agent', coverageAreaId: 'coverage', directoryVersion: 'd1',
        assignment: { ...scope, agentId: 'agent', revision: 'a1', status: 'eligible' },
        area: { ...scope, ...area, verified: true },
    } as const;
    const person = { requestId: scope.requestId, customerKey: 'person', contactId: 'customer' };
    const identityEvidence = {
        ...person, target, source: 'independent-server', coverage: 'complete', resolution: 'verified-existing',
        revision: 'i1', distinctIdentities: 1, unresolved: 0, conflicts: 0,
    };
    const customer = { ...person, currentIdentityRevision: 'i1', identityEvidence };
    const fields = {
        firstname: 'Alex', lastname: 'Example', email: 'alex@example.test', mobilephone: '',
        vpcs_destination_state: 'co', vpcs_customer_intake_bucket: 'chose_an_agent',
    };
    const pin = {
        submissionKey: 'native-one', requestId: scope.requestId, target, originalSelection: JSON.stringify(selection),
        customerBinding: JSON.stringify(identityEvidence),
        retainedBinding: JSON.stringify({ identity: target, requestId: scope.requestId, fields, optIn: null }),
    };
    const row = {
        requestId: scope.requestId, submissionKey: 'native-one', target: { ...target }, status: 'accepted',
        originalSelection: pin.originalSelection, optIn: null, entries: Object.entries(fields) as [string, string][],
    } as const;
    const readOriginal = vi.fn<NativeSubmissionReader['readOriginal']>(async () => ({
        source: 'native-submission', coverage: 'complete', matches: [row],
    }));
    let stored: string | null = null;
    const inspect = vi.fn<DurableClaimTransport['inspect']>(async () => ({ ...attestation }));
    const create = vi.fn<DurableClaimTransport['create']>(async (_, evidence) => {
        if (stored !== null) return null;
        stored = evidence;
        return evidence;
    });
    const read = vi.fn<DurableClaimTransport['read']>(async lookup =>
        ({ ...lookup, coverage: 'complete', records: stored === null ? [] : [stored] }));
    const run = (config: typeof index | null = index) => claimNativeAgent(config, { custody, inspect, create, read },
        5000, { readOriginal }, pin, customer, Object.entries(fields), selection, form, current, { outcome: 'new' });
    return { selection, form, current, customer, fields, run, pin, row, readOriginal, inspect, create, read, stored: () => stored };
}

describe('offline unique request claim', () => {
    it('requires a separately bound index and one complete exact read before the sole proposal', async () => {
        const f = fixture();
        const results = await Promise.all([f.run(), f.run()]);
        expect(results.filter(result => result !== 'hold')).toHaveLength(1);
        const proposal = results.find(result => result !== 'hold');
        expect(proposal).toMatchObject({ kind: 'propose-first-write' });
        const lookup = { index, requestId: f.pin.requestId };
        expect(f.create).toHaveBeenCalledTimes(1);
        expect(f.read).toHaveBeenCalledTimes(2);
        expect(f.read).toHaveBeenCalledWith(lookup);
        expect(f.create).toHaveBeenCalledWith(lookup, expect.any(String));
        expect(f.stored()).toBe(f.create.mock.calls[0]?.[1]);
        expect(JSON.parse(f.stored()!)).toEqual({
            index, native: f.pin, claim: {
                holderId: expect.stringMatching(/^[a-f0-9-]{36}$/), retained: proposal?.retained,
                customerBinding: f.pin.customerBinding, originalSelection: f.pin.originalSelection,
            },
        });
        expect(await f.run()).toBe('hold');
    });

    it.each([null, { ...index, environment: 'other' }, { ...index, account: 'other' },
        { ...index, requestProperty: index.evidenceProperty }])('holds unavailable or conflicting configuration %#', async config => {
        const f = fixture();
        expect(await f.run(config)).toBe('hold');
        expect(f.create).not.toHaveBeenCalled();
    });

    it.each([{ unique: false }, { writable: false }, { immutable: false }, { purpose: 'deal' },
        { revision: 'other' }, { objectType: 'other' }, { requestProperty: 'other' }, { environment: 'other' }])(
        'requires independently attested storage %#', async patch => {
            const f = fixture();
            f.inspect.mockResolvedValueOnce(Object.assign({ ...attestation }, patch));
            expect(await f.run()).toBe('hold');
            expect(f.create).not.toHaveBeenCalled();
        });

    it('rejects an invisible-only native key before lookup and a substituted submission before creation', async () => {
        const f = fixture();
        f.pin.submissionKey = '\u2800';
        expect(await f.run()).toBe('hold');
        expect(f.readOriginal).not.toHaveBeenCalled();
        f.pin.submissionKey = 'native-two';
        expect(await f.run()).toBe('hold');
        expect(f.create).not.toHaveBeenCalled();
    });

    it.each(['conflict', 'lost', 'stale'])('reads once after %s and never grants or retries', async mode => {
        const f = fixture();
        const insert = f.create.getMockImplementation()!;
        f.create.mockImplementationOnce(async (lookup, evidence) => {
            await insert(lookup, evidence);
            if (mode === 'lost') throw new Error('lost acknowledgment');
            return mode === 'conflict' ? null : 'stale';
        });
        expect(await f.run()).toBe('hold');
        expect(f.create).toHaveBeenCalledTimes(1);
        expect(f.read).toHaveBeenCalledTimes(1);
        expect(f.stored()).toBeTruthy();
        expect(await f.run()).toBe('hold');
    });

    it.each(['missing', 'partial', 'duplicate', 'holder', 'native', 'request', 'unavailable', 'hidden'])(
        'withholds the proposal on %s readback', async mode => {
            const f = fixture();
            f.read.mockImplementationOnce(async lookup => {
                if (mode === 'unavailable') throw new Error('unavailable');
                const value = f.stored()!;
                const record = JSON.parse(value);
                if (mode === 'holder') record.claim.holderId = 'other';
                if (mode === 'native') record.native.submissionKey = 'other';
                const records = mode === 'missing' ? [] : mode === 'duplicate' ? [value, value] : [JSON.stringify(record)];
                const result = { ...lookup, coverage: 'complete' as const, records };
                if (mode === 'partial') Object.assign(result, { coverage: 'partial' });
                if (mode === 'request') result.requestId = 'other';
                if (mode === 'hidden') Object.defineProperty(result, 'conflict', { value: true });
                return result;
            });
            expect(await f.run()).toBe('hold');
            expect(f.create).toHaveBeenCalledTimes(1);
        });

    it.each(['requestId', 'target', 'originalSelection', 'retainedBinding', 'customerBinding', 'submissionKey'])(
        'rejects queued replacement of %s before storage', async field => {
            const f = fixture();
            const pending = f.run();
            queueMicrotask(() => Object.assign(f.pin, {
                [field]: field === 'target' ? { ...f.pin.target, revision: 'changed' } : 'changed',
            }));
            expect(await pending).toBe('hold');
            expect(f.create).not.toHaveBeenCalled();
        });

    it('rejects nested target accessors without invoking them', async () => {
        const f = fixture();
        const get = vi.fn(() => 'offline');
        Object.defineProperty(f.pin.target, 'environment', { get });
        expect(await f.run()).toBe('hold');
        expect(get).not.toHaveBeenCalled();
        expect(f.readOriginal).not.toHaveBeenCalled();
        expect(f.create).not.toHaveBeenCalled();
    });

    it('holds a nested change during inspection before insertion', async () => {
        const f = fixture();
        f.inspect.mockImplementationOnce(async () => {
            f.pin.target.form = 'changed';
            return attestation;
        });
        expect(await f.run()).toBe('hold');
        expect(f.create).not.toHaveBeenCalled();
    });

    it('retains the original during insertion and reconciles without proposing on mutation', async () => {
        const f = fixture();
        const original = structuredClone(f.pin);
        const insert = f.create.getMockImplementation()!;
        f.create.mockImplementationOnce(async (lookup, evidence) => {
            f.pin.target.account = 'other';
            return insert(lookup, evidence);
        });
        expect(await f.run()).toBe('hold');
        expect(f.read).toHaveBeenCalledTimes(1);
        expect(JSON.parse(f.stored()!).native).toEqual(original);
    });

    it('holds an uncertain insert with no visible row without retrying', async () => {
        const f = fixture();
        f.create.mockRejectedValueOnce(new Error('unknown'));
        expect(await f.run()).toBe('hold');
        expect(f.create).toHaveBeenCalledTimes(1);
        expect(f.read).toHaveBeenCalledTimes(1);
        expect(f.stored()).toBeNull();
    });

    it('holds a revoked index after creation', async () => {
        const f = fixture();
        f.inspect.mockResolvedValueOnce(attestation).mockResolvedValueOnce({ ...attestation, revision: 'v2' });
        expect(await f.run()).toBe('hold');
        expect(f.read).toHaveBeenCalledTimes(1);
    });
});

// The existing fixture stages and atomically links a complete record in a private directory.
// Every insert runs in a new process. No in-memory winner survives in this adapter.
function fileCustody(directory: string, loseAck = false): AttemptCustody {
    return {
        async readMarker(key) {
            if (key !== 'sample-request') throw new Error('Unexpected fixture key');
            const { stdout } = await promisify(execFile)(process.execPath, [
                '--require', resolve('scripts/lib/mock-network-preload.cjs'), '-e',
                `try { process.stdout.write(require('node:fs').readFileSync('sample-request.json')); }
                 catch (error) { if (error.code !== 'ENOENT') throw error; else process.stdout.write('null'); }`,
            ], { cwd: directory, env: { NODE_ENV: 'test' }, timeout: 4000 });
            const row = JSON.parse(stdout);
            if (row && row.requestId !== key) throw new Error('Wrong fixture record');
            return { coverage: 'complete', records: row === null ? [] : [row.claim] };
        },
        createOnce(requestId, evidence) {
            const worker = fileURLToPath(new URL('./fixtures/claimRestartStore.mjs', import.meta.url));
            return new Promise<string | null>((done, reject) => {
                const child = fork(worker, [], {
                    cwd: directory, env: { NODE_ENV: 'test' }, timeout: 4000,
                    execArgv: ['--require', resolve('scripts/lib/mock-network-preload.cjs')],
                });
                let reply: string | null | undefined;
                child.on('message', (message: 'ready' | { status: string; requestId: string; claim: string }) => {
                    if (message === 'ready') child.send('publish');
                    else if (message.status === 'created' && message.requestId === requestId) reply = message.claim;
                    else if (message.status === 'exists') reply = null;
                });
                child.once('error', reject);
                child.once('close', code => {
                    if (code === 0 && reply !== undefined) done(reply);
                    else reject(new Error('No custody acknowledgement'));
                });
                child.send({ requestId, claim: evidence, loseAck });
            });
        },
    };
}

it.each(['concurrent', 'lost remote', 'lost marker'])('holds across storage process exits: %s', async mode => {
    const directory = await mkdtemp(join(tmpdir(), 'agent-claim-test-'));
    try {
        const first = fixture(fileCustody(directory, mode === 'lost marker'));
        if (mode === 'lost remote') first.create.mockRejectedValueOnce(new Error('unknown'));
        const attempts = await Promise.all(Array.from({ length: mode === 'concurrent' ? 3 : 1 }, () => first.run()));
        expect(attempts.filter(value => value !== 'hold')).toHaveLength(mode === 'concurrent' ? 1 : 0);
        expect(first.create).toHaveBeenCalledTimes(mode === 'lost marker' ? 0 : 1);
        if (mode !== 'concurrent') expect(first.stored()).toBeNull();

        const cold = fileCustody(directory);
        const marker = (await cold.readMarker(first.pin.requestId)).records[0]!;
        expect(JSON.parse(marker).native).toEqual(first.pin);
        if (mode !== 'lost marker') expect(marker).toBe(first.create.mock.calls[0]?.[1]);
        const insert = vi.spyOn(cold, 'createOnce');
        const next = fixture(cold);
        expect(await next.run()).toBe('hold');
        expect(insert).not.toHaveBeenCalled();
        expect(next.create).not.toHaveBeenCalled();
        expect(next.read).toHaveBeenCalledTimes(1);
        expect((await cold.readMarker(first.pin.requestId)).records).toEqual([marker]);
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
});

it('rejects a changed native key for the same request even with a matching new reader', async () => {
    const custody = memoryCustody();
    const first = fixture(custody);
    first.create.mockRejectedValueOnce(new Error('unknown'));
    expect(await first.run()).toBe('hold');
    const next = fixture(custody);
    next.pin.submissionKey = 'other';
    Object.assign(next.row, { submissionKey: 'other' });
    expect(await next.run()).toBe('hold');
    expect(next.create).not.toHaveBeenCalled();
    expect(next.read).not.toHaveBeenCalled();
});

it('requires complete exact marker readback before remote insertion', async () => {
    const custody = memoryCustody();
    vi.spyOn(custody, 'readMarker').mockResolvedValue({ coverage: 'complete', records: [] });
    const f = fixture(custody);
    expect(await f.run()).toBe('hold');
    expect(f.create).not.toHaveBeenCalled();
});

describe.each(['withdrawal', 'outside-coverage'] as const)('native %s review', kind => {
    function review(stateOnly = false, custody = memoryCustody()) {
        const f = fixture(custody);
        const { target, requestId, customerBinding } = f.pin;
        const websiteProfile = { kind: 'offline-selected-website', verified: true,
            target: { ...target, environment: 'offline' } } as const;
        const selection = { ...f.selection, websiteProfile, transaction: stateOnly ? null : f.selection.transaction };
        const originalSelection = JSON.stringify(selection);
        const fields = { ...f.fields, vpcs_customer_intake_bucket: 'chose_an_agent', vpcs_current_base: 'North / A',
            vpcs_destination_base: 'West', vpcs_how_heard: 'base_event', vpcs_how_heard_details: 'Expo\nHall B',
            vpcs_additional_comments: 'Résumé\nCall later' } as const;
        const binding = { websiteProfile, identity: target, requestId, fields, optIn: null };
        const pin = { ...f.pin, originalSelection, retainedBinding: JSON.stringify(binding) };
        const entries = Object.entries(fields);
        const row = { ...f.row, originalSelection, entries: Object.entries({ ...fields, firstname: ' Alex ' }) };
        f.readOriginal.mockResolvedValue({ source: 'native-submission', coverage: 'complete', matches: [row] });
        const current = { ...f.current, area: stateOnly ? null : f.current.area };
        const latest = { ...current, assignment: { ...current.assignment, status: 'ineligible' } } as const;
        const receivedAt = '2026-03-06T15:00:00Z';
        const dueAt = '2026-03-10T21:00:00.000Z';
        const receipt = { requestId, verified: true, receivedAt } as const;
        const calendar = { verified: true as const, from: '2026-03-06', through: '2026-03-10', holidays: ['2026-03-09'] };
        const retained = { source: 'independent-server', status: 'accepted', matches: 1, binding, customerBinding,
            originalSelection, receivedAt, calendar: structuredClone(calendar), region: 'BETH', dueAt } as const;
        const proof = { source: 'independent-server', matches: 1, agentStatus: 'active',
            coverage: 'outside-coverage', asOf: receivedAt, selection: structuredClone(selection) } as const;
        const input = [entries, selection, f.form, latest, { outcome: 'new' }, receipt, calendar] as const;
        const intent: NativeAgentReview = kind === 'withdrawal'
            ? { kind, input, accepted: { ...retained, originalStatus: 'eligible', currentStatus: 'ineligible' } }
            : { kind, input: [...input, proof], accepted: { ...retained, originalCoverage: kind } };
        const transport = { custody, inspect: f.inspect, create: f.create, read: f.read };
        const reader = { readOriginal: f.readOriginal };
        const run = () => claimNativeAgentReview(index, transport, 5000, reader, pin, f.customer, intent);
        const eligible = () => claimNativeAgent(index, transport, 5000, reader, pin, f.customer,
            entries, selection, f.form, current, { outcome: 'new' });
        return { ...f, pin, row, intent, run, eligible, receivedAt, dueAt, custody, selection };
    }

    it.each([false, true])('confirms one independently observed queue, state-only %s', async stateOnly => {
        const f = review(stateOnly);
        const { requestId, target } = f.pin;
        const outside = kind === 'outside-coverage';
        const details = { reason: 'outside-coverage', requestedAgentId: 'agent', coverageAreaId: 'coverage',
            directoryVersion: 'd1', assignmentRevision: 'a1' };
        const area = stateOnly ? null : { areaId: 'transaction', city: 'Boulder' };
        const retained = rebuildManualClaim(structuredClone(f.intent), structuredClone(f.customer));
        if (!retained) throw new Error('Expected independent queue intent');
        const [result, duplicate] = await Promise.all([f.run(), f.run()]);
        expect(result).toStrictEqual({ kind: 'propose-manual-queue', requestId, bucket: 'chose_an_agent', state: 'CO',
            dueAt: f.dueAt, owner: { role: 'regional-intake', region: 'BETH' }, ...(outside && { area, review: details }) });
        expect(duplicate).toBe('hold');
        expect(f.create).toHaveBeenCalledTimes(1);
        expect(f.readOriginal).toHaveBeenCalledTimes(2);
        expect(f.read).toHaveBeenCalled();
        const winner = JSON.parse(f.stored()!).claim;
        expect(JSON.parse(winner.retained).binding).toStrictEqual(f.intent.accepted.binding);
        if (outside) expect(winner.originalSelection).not.toContain('originalStatus');
        const commit = { ...retained.claim, holderId: winner.holderId,
            requestId, source: 'independent-commit', status: 'committed' } as const;
        const expected = { ...f.customer, ownerByRegion: { BETH: 'owner' }, intent: f.intent };
        const queue = [{ requestId, contactId: 'customer', service: 'agent', status: 'unassigned', owner: 'owner',
            bucket: 'chose_an_agent', state: 'CO', area, ...(outside && { review: details }),
            receivedAt: f.receivedAt, dueAt: f.dueAt }];
        const observed = { source: 'independent-readback', requestId, target, queue, deals: [], assignments: [],
            customers: [{ stableKey: 'person', contactId: 'customer' }],
            coverage: { customers: 'complete', queue: 'complete', deals: 'complete', assignments: 'complete' } };
        expect(confirmManualIntake(winner, commit, expected, observed)).toBe('verified');
        for (const change of [{ deals: ['deal'] }, { assignments: ['agent'] }, { queue: [] }]) {
            expect(confirmManualIntake(winner, commit, expected, { ...observed, ...change })).toBe('hold');
        }
    });

    it.each(['eligible', 'review', 'race'])('shares custody with assignment, %s first', async first => {
        const f = review();
        const results = first === 'race' ? await Promise.all([f.eligible(), f.run()])
            : first === 'eligible' ? [await f.eligible(), await f.run()] : [await f.run(), await f.eligible()];
        expect(results.filter(result => result !== 'hold')).toHaveLength(1);
        if (first !== 'race') expect(results[0]).toMatchObject({
            kind: first === 'eligible' ? 'propose-first-write' : 'propose-manual-queue',
        });
        expect(f.create).toHaveBeenCalledTimes(1);
    });

    it('holds native conflicts, missing evidence and stale history before custody', async () => {
        const f = review();
        const marker = vi.spyOn(f.custody, 'readMarker');
        const { row } = f;
        for (const matches of [[], [row, row], [{ ...row, optIn: true }], [{ ...row, originalSelection: '{}' }],
            [{ ...row, target: { ...row.target, revision: 'other' } }],
            [{ ...row, entries: row.entries.filter(([key]) => key !== 'vpcs_how_heard_details') }]]) {
            f.readOriginal.mockResolvedValueOnce({ source: 'native-submission', coverage: 'complete', matches });
            expect(await f.run()).toBe('hold');
        }
        for (const field of ['region', 'calendar', 'dueAt', 'receivedAt', 'customerBinding',
            kind === 'withdrawal' ? 'originalStatus' : 'originalCoverage']) {
            const saved = structuredClone(f.intent.accepted);
            Reflect.deleteProperty(f.intent.accepted, field);
            expect(await f.run()).toBe('hold');
            Object.assign(f.intent.accepted, saved);
        }
        if (f.intent.kind === 'outside-coverage') {
            Object.assign(f.intent.input[7], { asOf: '2026-03-06T15:00:01Z' });
            expect(await f.run()).toBe('hold');
        }
        expect(marker).not.toHaveBeenCalled();
        expect(f.create).not.toHaveBeenCalled();
    });

    it('holds changed evidence during the custody check without creating a marker', async () => {
        const f = review();
        const createOnce = vi.spyOn(f.custody, 'createOnce');
        vi.spyOn(f.custody, 'readMarker').mockImplementationOnce(async () => {
            Object.assign(f.intent.accepted, { dueAt: f.receivedAt });
            return { coverage: 'complete', records: [] };
        });
        expect(await f.run()).toBe('hold');
        expect(createOnce).not.toHaveBeenCalled();
        expect(f.create).not.toHaveBeenCalled();
    });

    it('retains custody after a lost reply with no row', async () => {
        const f = review();
        f.create.mockRejectedValueOnce(new Error('lost'));
        expect(await f.run()).toBe('hold');
        expect(f.read).toHaveBeenCalledTimes(1);
        const cold = review(false, f.custody);
        expect(await cold.run()).toBe('hold');
        expect(await cold.eligible()).toBe('hold');
        expect(cold.create).not.toHaveBeenCalled();
    });
});

describe('explicit native matching without a selected Agent', () => {
    function matching(custody = memoryCustody()) {
        const f = fixture(custody);
        const { target, requestId, submissionKey, customerBinding } = f.pin;
        const bucket = 'asked_to_be_matched';
        const fields = { ...f.fields, vpcs_customer_intake_bucket: bucket, vpcs_destination_base: 'North Gate' } as const;
        const binding = { requestId, identity: { ...target }, fields, optIn: false };
        const receivedAt = '2026-03-06T15:00:00Z';
        const dueAt = '2026-03-10T21:00:00.000Z';
        const calendar = { verified: true as const, from: '2026-03-06', through: '2026-03-12', holidays: ['2026-03-09'] };
        const accepted = { source: 'independent-server', status: 'accepted', matches: 1, customerBinding,
            binding, receivedAt, dueAt, region: 'BETH', calendar: structuredClone(calendar) } as const;
        const pin = { requestId, target, submissionKey, originalSelection: 'null', customerBinding,
            retainedBinding: JSON.stringify(binding), retainedAcceptance: JSON.stringify({ submissionKey, accepted }) } as const;
        const row = { ...f.row, originalSelection: 'null', receivedAt, optIn: false,
            entries: Object.entries({ ...fields, firstname: ' Alex ' }) } as const;
        const reader = vi.fn<NativeSubmissionReader['readOriginal']>(async () => ({
            source: 'native-submission', coverage: 'complete', matches: [row],
        }));
        const envelope = { ...f.form, expected: target, original: null, bucket, optIn: false } as const;
        const intent: NativeManualIntent = { kind: 'manual', accepted, input: [
            Object.entries(fields), envelope, null, { outcome: 'new' }, { verified: true, requestId, receivedAt }, calendar,
        ] };
        const transport = { custody, inspect: f.inspect, create: f.create, read: f.read };
        const submit = () => claimNativeManualIntake(index, transport, 5000, { readOriginal: reader }, pin, f.customer, intent);
        return { ...f, submit, custody, reader, row, intent, pin, calendar, receivedAt, dueAt };
    }

    it('verifies the original holiday-adjusted queue once, with no Deal or assignment', async () => {
        const f = matching();
        const { requestId, target } = f.pin;
        const retained = rebuildManualClaim(structuredClone(f.intent), structuredClone(f.customer));
        if (!retained) throw new Error('Expected matching plan');
        const results = await Promise.all([f.submit(), f.submit()]);
        expect(results).toStrictEqual([{ kind: 'propose-manual-queue', requestId, state: 'CO',
            owner: { role: 'regional-intake', region: 'BETH' }, dueAt: f.dueAt }, 'hold']);
        expect(await f.submit()).toBe('hold');
        expect(f.create).toHaveBeenCalledTimes(1);
        const { native, claim } = JSON.parse(f.stored()!);
        expect(native).toStrictEqual(f.pin);
        const commit = { ...retained.claim, source: 'independent-commit', status: 'committed',
            requestId, holderId: claim.holderId } as const;
        const expected = { ...f.customer, ownerByRegion: { BETH: 'owner' }, intent: f.intent };
        const row = { requestId, contactId: 'customer', service: 'agent', status: 'unassigned', owner: 'owner',
            bucket: 'asked_to_be_matched', state: 'CO', area: null, receivedAt: f.receivedAt, dueAt: f.dueAt };
        const observed = { source: 'independent-readback', requestId, target, queue: [row], deals: [], assignments: [],
            customers: [{ stableKey: 'person', contactId: 'customer' }],
            coverage: { customers: 'complete', queue: 'complete', deals: 'complete', assignments: 'complete' } };
        expect(confirmManualIntake(claim, commit, expected, observed)).toBe('verified');
        for (const patch of [{ deals: ['other'] }, { assignments: ['other'] }, { queue: [{ ...row, state: 'WY' }] }]) {
            expect(confirmManualIntake(claim, commit, expected, { ...observed, ...patch })).toBe('hold');
        }
    });

    it('requires the exact native row including independent timing, consent and no selection', async () => {
        const f = matching();
        const { row } = f;
        const marker = vi.spyOn(f.custody, 'readMarker');
        for (const patch of [{ receivedAt: '2026-03-06T15:00:01Z' }, { optIn: null }, { originalSelection: '{}' },
            { submissionKey: 'other' }, { target: { ...row.target, form: 'other' } },
            { entries: row.entries.slice(1) }, { entries: [...row.entries, row.entries[0]!] },
            { entries: [...row.entries, ['vpcs_current_base', 'other'] as [string, string]] }]) {
            f.reader.mockResolvedValueOnce({ source: 'native-submission', coverage: 'complete', matches: [{ ...row, ...patch }] });
            expect(await f.submit()).toBe('hold');
        }
        Reflect.deleteProperty(row, 'receivedAt');
        expect(await f.submit()).toBe('hold');
        expect(marker).not.toHaveBeenCalled();
    });

    it.each(['calendar', 'time', 'key', 'customer', 'unknown', 'selection', 'missing'])(
        'holds changed %s before acquisition or custody', async change => {
            const f = matching();
            const { input, accepted } = f.intent;
            if (change === 'calendar') {
                f.calendar.holidays.length = 0;
                Object.assign(accepted, { calendar: f.calendar, dueAt: '2026-03-09T21:00:00.000Z' });
            } else if (change === 'time') {
                const receivedAt = '2026-03-10T15:00:00Z';
                Object.assign(accepted, { receivedAt, dueAt: '2026-03-11T21:00:00.000Z' });
                Object.assign(input[4]!, { receivedAt });
                Object.assign(f.row, { receivedAt });
            } else if (change === 'key') {
                Object.assign(f.pin, { submissionKey: 'other' });
                Object.assign(f.row, { submissionKey: 'other' });
            } else if (change === 'customer') f.customer.identityEvidence.unresolved = 1;
            else if (change === 'selection') Object.assign(f.pin, { originalSelection: '{}' });
            else if (change === 'missing') Reflect.deleteProperty(f.pin, 'retainedAcceptance');
            else {
                Object.assign(input[1], { state: null, bucket: 'moving_destination_unknown' });
                const fields = { ...accepted.binding.fields, vpcs_customer_intake_bucket: 'moving_destination_unknown' };
                Reflect.deleteProperty(fields, 'vpcs_destination_state');
                Object.assign(accepted.binding, { fields });
                Object.assign(input, { 0: Object.entries(fields) });
                Object.assign(f.pin, { retainedBinding: JSON.stringify(accepted.binding),
                    retainedAcceptance: JSON.stringify({ submissionKey: f.pin.submissionKey, accepted }) });
            }
            expect(await f.submit()).toBe('hold');
            expect(f.reader).not.toHaveBeenCalled();
            expect(f.inspect).not.toHaveBeenCalled();
        });

    it.each([true, false])('shares the exact selected request key, matching first %s', async first => {
        const f = matching();
        const results = first ? [await f.submit(), await f.run()] : [await f.run(), await f.submit()];
        expect(results[0]).toMatchObject({ kind: first ? 'propose-manual-queue' : 'propose-first-write' });
        expect(results[1]).toBe('hold');
        expect(f.create).toHaveBeenCalledTimes(1);
    });

    it('reconciles a lost acknowledgment on restart without another insert', async () => {
        const f = matching();
        f.create.mockRejectedValueOnce(new Error('lost'));
        expect(await f.submit()).toBe('hold');
        const cold = matching(f.custody);
        expect(await cold.submit()).toBe('hold');
        expect(cold.read).toHaveBeenCalledTimes(1);
        expect(cold.create).not.toHaveBeenCalled();
    });
});

describe.each([false, true])('native lender custody, matching=%s', matching => {
    function lender(custody = memoryCustody(), requestId = 'sample-request') {
        const f = fixture(custody);
        const target = { ...f.pin.target, form: 'lender-form' };
        const scope = { requestId, target, service: 'lender' } as const;
        const verified = { ...scope, verified: true, matches: 1 };
        const receivedAt = '2026-03-06T15:00:00Z';
        const submissionKey = 'native-lender';
        const request: LenderRequest = {
            ...scope, source: 'contact_lender', state: 'CO', customerKey: 'person', optIn: false,
            choice: matching ? { kind: 'matching' } : { kind: 'selected', lenderId: 'partner', revision: 'r1' },
            fields: { firstName: 'Alex', lastName: 'Example', email: 'Alex@example.test', currentBase: 'North',
                destinationBase: 'Other, AZ', ...(matching ? {} : { phone: '+1 (202) 555-0100' }) },
        };
        const identityEvidence = { ...f.customer.identityEvidence, requestId, target };
        const customerBinding = JSON.stringify(identityEvidence);
        const fields = { firstName: 'Alex', lastName: 'Example', email: 'alex@example.test',
            currentBase: 'North', destinationBase: 'Other, AZ', ...(matching ? {} : { phone: '+12025550100' }) };
        const original = JSON.stringify({ ...request, fields: { ...fields, phone: fields.phone ?? null } });
        const acceptance = { ...verified, source: 'independent-server', status: 'accepted', customerBinding,
            receivedAt, original };
        const ownership = { ...verified, region: 'BETH', ownerId: 'regional-owner', pipeline: 'lender' };
        const calendar = matching ? { verified: true, from: '2026-03-06', through: '2026-03-10',
            holidays: ['2026-03-09'] } : null;
        const server = {
            ...scope, authenticated: true, acceptance, ownership, calendar,
            customer: { ...verified, customerKey: 'person', contactId: 'customer', currentIdentityRevision: 'i1',
                identityEvidence, unresolved: 0, conflicts: 0 },
            current: matching ? null : { ...verified, role: 'lender', state: 'CO', lenderId: 'partner',
                revision: 'r1', status: 'eligible' },
            deadline: matching ? { ...verified, receivedAt } : null,
        };
        const originalSelection = JSON.stringify(request.choice);
        const pin = { requestId, target, submissionKey, originalSelection, customerBinding, retainedBinding: original,
            retainedAcceptance: JSON.stringify({ submissionKey, accepted: acceptance, ownership, calendar }) };
        const row = { requestId, target: { ...target }, submissionKey, receivedAt, status: 'accepted', optIn: false,
            originalSelection, entries: Object.entries({ ...fields, state: 'CO' }).reverse() } as const;
        const readOriginal = vi.fn<NativeSubmissionReader['readOriginal']>(async () => ({
            source: 'native-submission', coverage: 'complete', matches: [row],
        }));
        const transport = { custody, inspect: f.inspect, create: f.create, read: f.read };
        const submit = () => claimNativeLenderIntake(index, transport, 5000, { readOriginal }, pin, request, server);
        return { ...f, custody, submit, request, server, readOriginal, row, pin };
    }

    it('grants one exact proposal and retains the writer for the existing comparison', async () => {
        const f = lender();
        const [winner, duplicate] = await Promise.all([f.submit(), f.submit()]);
        expect(duplicate).toBe('hold');
        if (winner === 'hold') throw new Error('Missing lender proposal');
        expect(winner.kind).toBe(matching ? 'propose-manual-queue' : 'propose-first-write');
        expect(winner.plan).toMatchObject(matching
            ? { kind: 'manual', lender: null, dueAt: '2026-03-10T21:00:00.000Z' }
            : { kind: 'plan', title: 'Alex Example - CO', lender: { contactId: 'partner' } });
        expect(planLenderIntake(f.request, { ...f.server, writer: winner.writer, invocationId: winner.writer.holderId }))
            .toStrictEqual(winner.plan);
        expect(await f.submit()).toBe('hold');
        expect(f.create).toHaveBeenCalledTimes(1);
        expect(f.read).toHaveBeenCalled();
        const { native, claim } = JSON.parse(f.stored()!);
        expect(native).toStrictEqual(f.pin);
        expect(claim).toStrictEqual({ holderId: winner.writer.holderId, customerBinding: f.pin.customerBinding,
            retained: f.pin.retainedBinding, originalSelection: winner.writer.originalSelection });
    });

    it('holds ambiguous, incomplete, mixed or substituted original evidence before custody', async () => {
        const f = lender();
        const marker = vi.spyOn(f.custody, 'readMarker');
        const { row } = f;
        for (const matches of [[], [row, row], [{ ...row, optIn: true }], [{ ...row, receivedAt: '2026-03-07T15:00:00Z' }],
            [{ ...row, originalSelection: 'null' }], [{ ...row, submissionKey: 'other' }],
            [{ ...row, target: { ...row.target, form: 'agent-form' } }],
            [{ ...row, entries: [...row.entries, row.entries[0]!] }],
            [{ ...row, entries: [...row.entries, ['agentId', 'other'] as [string, string]] }],
            ...row.entries.map(([key]) => [{ ...row, entries: row.entries.map(([name, value]): [string, string] =>
                [name, name === key ? 'changed' : value]) }])]) {
            f.readOriginal.mockResolvedValueOnce({ source: 'native-submission', coverage: 'complete', matches });
            expect(await f.submit()).toBe('hold');
        }
        f.server.customer.identityEvidence.unresolved = 1;
        expect(await f.submit()).toBe('hold');
        f.server.customer.identityEvidence.unresolved = 0;
        if (f.server.current) f.server.current.status = 'ineligible';
        if (f.server.calendar) f.server.calendar.holidays.length = 0;
        expect(await f.submit()).toBe('hold');
        expect(marker).not.toHaveBeenCalled();
        expect(f.create).not.toHaveBeenCalled();
    });

    it.each([true, false])('excludes the sibling service on the same key, agent first=%s', async agentFirst => {
        const f = lender();
        const results = agentFirst ? [await f.run(), await f.submit()] : [await f.submit(), await f.run()];
        expect(results[0]).not.toBe('hold');
        expect(results[1]).toBe('hold');
        expect(f.create).toHaveBeenCalledTimes(1);
        expect(await lender(f.custody, 'independent').submit()).not.toBe('hold');
    });

    it('does not insert on mutation or regrant after a lost reply', async () => {
        const changed = lender();
        const pending = changed.submit();
        changed.request.optIn = true;
        expect(await pending).toBe('hold');
        expect(changed.create).not.toHaveBeenCalled();
        const f = lender();
        f.create.mockRejectedValueOnce(new Error('lost'));
        expect(await f.submit()).toBe('hold');
        const cold = lender(f.custody);
        expect(await cold.submit()).toBe('hold');
        expect(cold.read).toHaveBeenCalledTimes(1);
        expect(cold.create).not.toHaveBeenCalled();
    });
});
