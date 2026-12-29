import { fork, type ChildProcess } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it, vi } from 'vitest';
import { claimSelectedAgent, type SelectedAgentClaim, type SelectedAgentClaimStore } from '../claimSelectedAgent';
import { planSelectedAgentForm } from '../selectedAgentForm';

vi.mock('server-only', () => ({}));

const worker = fileURLToPath(new URL('./fixtures/claimRestartStore.mjs', import.meta.url));
const requestId = 'sample-request';
type Input = Parameters<typeof planSelectedAgentForm>;
type Reply = Awaited<ReturnType<SelectedAgentClaimStore['createIfAbsent']>>;

function input(agentId = 'sample-agent', email = 'alex@example.test'): Input {
    const scope = { requestId, state: 'CO' };
    const identity = { environment: 'offline', account: 'sample', form: 'intro', revision: 'v1' };
    const transaction = { areaId: 'boulder', city: 'Boulder' };
    const assignment = { ...scope, agentId, status: 'eligible', revision: 'r1' } as const;
    return [
        [['firstname', 'Alex'], ['lastname', 'Example'], ['email', email],
            ['vpcs_destination_state', 'co'], ['vpcs_customer_intake_bucket', 'chose_an_agent']],
        { ...scope, verified: true, identity, directoryVersion: 'd1', assignmentRevision: 'r1',
            binding: { contact: agentId, areaId: 'front-range' }, transaction },
        { ...scope, verified: true, service: 'agent', bucket: 'chose_an_agent', observed: { ...identity } },
        { ...scope, verified: true, service: 'agent', directoryVersion: 'd1', coverageAreaId: 'front-range',
            assignment, area: { ...scope, ...transaction, verified: true } },
        { outcome: 'new' },
    ];
}

const accepted = {
    source: 'independent-server', status: 'accepted', matches: 1,
    binding: {
        requestId, identity: { environment: 'offline', account: 'sample', form: 'intro', revision: 'v1' }, optIn: null,
        fields: { firstname: 'Alex', lastname: 'Example', email: 'alex@example.test', mobilephone: '',
            vpcs_destination_state: 'co', vpcs_customer_intake_bucket: 'chose_an_agent' },
    },
} as const;

const resolved = {
    requestId, customerKey: 'customer', contactId: 'contact', currentIdentityRevision: 'resolution-v2',
    identityEvidence: {
        source: 'independent-server', coverage: 'complete', resolution: 'verified-existing',
        revision: 'resolution-v2', distinctIdentities: 1, unresolved: 0, conflicts: 0,
        requestId, target: { ...accepted.binding.identity }, customerKey: 'customer', contactId: 'contact',
    },
};
const customerBinding = JSON.stringify(resolved.identityEvidence);

// Every round starts new storage processes. Only files survive between rounds.
async function round(directory: string, requests: [Input, string, string?][], loseAck = false) {
    const ready: ChildProcess[] = [];
    const attempts: SelectedAgentClaim[] = [];
    const outcomes: string[] = [];
    const results = await Promise.all(requests.map(([args, acceptedEmail, contact = 'sample-agent'], index) => {
        const store: SelectedAgentClaimStore = {
            createIfAbsent(key, claim) {
                attempts[index] = claim;
                return new Promise<Reply>((resolveReply, reject) => {
                    const child = fork(worker, [], {
                        cwd: directory, env: { NODE_ENV: 'test' }, timeout: 5000,
                        execArgv: ['--require', resolve('scripts/lib/mock-network-preload.cjs')],
                    });
                    let reply: Reply | undefined;
                    child.on('message', (message: Reply | 'ready') => {
                        if (message !== 'ready') {
                            reply = message;
                            return;
                        }
                        ready.push(child);
                        // Contend only after every process has flushed its own candidate.
                        if (ready.length === requests.length) {
                            for (const contender of ready) contender.send('publish');
                        }
                    });
                    child.once('error', reject);
                    child.once('close', code => {
                        if (code === 73 && !reply) {
                            outcomes[index] = 'lost-ack';
                            reject(new Error('No acknowledgement'));
                        } else if (code === 0 && reply) {
                            outcomes[index] = reply.status;
                            resolveReply(reply);
                        } else {
                            reject(new Error('Unexpected fixture exit'));
                        }
                    });
                    child.send({ requestId: key, claim, loseAck });
                });
            },
        };
        const fields = { ...accepted.binding.fields, email: acceptedEmail };
        const originalSelection = JSON.stringify({
            requestId, state: 'CO', verified: true, identity: accepted.binding.identity, directoryVersion: 'd1',
            assignmentRevision: 'r1', binding: { contact, areaId: 'front-range' },
            transaction: { areaId: 'boulder', city: 'Boulder' },
        });
        const receipt = { ...accepted, customerBinding, originalSelection, binding: { ...accepted.binding, fields } };
        return claimSelectedAgent(store, 8000, receipt, resolved, ...args);
    }));
    // A planner rejection or worker failure must not masquerade as a duplicate hold.
    expect(ready).toHaveLength(requests.length);
    expect(new Set(ready.map(child => child.pid)).size).toBe(requests.length);
    expect(outcomes.filter(Boolean)).toHaveLength(requests.length);
    return { results, attempts, outcomes };
}

it.each([false, true])('retains one request across process exits (lost acknowledgement: %s)', async loseAck => {
    const directory = await mkdtemp(join(tmpdir(), 'agent-claim-test-'));
    try {
        expect((await stat(directory)).mode & 0o777).toBe(0o700);
        const original = input();
        const email = 'alex@example.test';
        const race = await round(directory, [[original, email], [input(), email], [input(), email]], loseAck);
        const winningStatus = loseAck ? 'lost-ack' : 'created';
        expect([...race.outcomes].sort()).toEqual([winningStatus, 'exists', 'exists'].sort());
        expect(new Set(race.attempts.map(attempt => attempt.holderId)).size).toBe(3);
        const winner = race.outcomes.indexOf(winningStatus);
        const row = join(directory, requestId + '.json');
        const bytes = await readFile(row, 'utf8');
        expect((await stat(row)).mode & 0o777).toBe(0o600);
        expect(JSON.parse(bytes)).toEqual({ requestId, claim: race.attempts[winner] });
        const originalSelection = JSON.stringify(original[1]);
        const retained = JSON.stringify(planSelectedAgentForm(...original));
        expect(race.attempts[winner]).toMatchObject({ customerBinding, originalSelection, retained });
        expect(race.results).toEqual(race.outcomes.map(status => status === 'created'
            ? { kind: 'propose-first-write', customerBinding, originalSelection, retained,
                initialDeal: { pipeline: 'Customer transactions', stage: 'New Lead', agentStatus: 'Pending', state: 'CO' },
            } : 'hold'));

        // Even conflicting, independently attested replay inputs cannot replace the first claim.
        const replay = await round(directory, [
            [input(), email], [input('other-agent'), email, 'other-agent'], [input(undefined, 'other@example.test'), 'other@example.test'],
        ]);
        expect(replay.outcomes).toEqual(['exists', 'exists', 'exists']);
        expect(replay.results).toEqual(['hold', 'hold', 'hold']);
        expect(await readFile(row, 'utf8')).toBe(bytes);
        expect(await readdir(directory)).toEqual([requestId + '.json']);
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
}, 20000);
