import { z } from 'zod';
import { createAgentChoice, type AgentChoice } from './agentChoice';

const endpoint = '/api/v1/hubspot/agent-reservations';
const allowed = new Set(['firstname', 'lastname', 'email', 'mobilephone', 'vpcs_destination_base',
    'vpcs_destination_state', 'vpcs_customer_intake_bucket']);
type Fields = readonly (readonly [string, string])[];
type Review = Readonly<{ choice: AgentChoice; attempt: string }>;

/** One instance per reviewed attempt. Observe changes synchronously and invalidate
 * on navigation or unmount. Only admitted business pairs enter submit. The server
 * independently binds this attempt to the review. Native acceptance remains separate. */
export function createReserveBeforeNative(
    reviewed: Review,
    current: () => Review | null,
    post: (path: typeof endpoint, init: RequestInit) => Promise<Response>,
    continueNative: (fields: Fields) => void | Promise<void>,
) {
    const { attempt, choice } = reviewed;
    const guard = createAgentChoice();
    const begin = choice.state === 'CO' && z.uuidv4().lowercase().safeParse(attempt).success
        ? guard.review(choice) : null;
    let spent = false;

    function observe(next: Review | null) {
        if (next?.attempt !== attempt) guard.invalidate();
        else guard.observe(next.choice);
    }

    async function submit(fields: Fields): Promise<'hold' | 'handed-off'> {
        if (spent || !begin) return 'hold';
        spent = true;
        try {
            const now = current();
            const finish = now?.attempt === attempt && begin(now.choice);
            if (!finish || !Array.isArray(fields)) return 'hold';
            const seen = new Map<string, string>();
            const pairs: Fields = Object.freeze(Array.from(fields, pair => {
                if (!Array.isArray(pair) || pair.length !== 2) throw new Error('Invalid pair');
                const [key, value] = pair;
                if (!allowed.has(key) || seen.has(key) || typeof value !== 'string') throw new Error('Invalid field');
                seen.set(key, value);
                return Object.freeze([key, value] as const);
            }));
            if (!seen.has('firstname') || !seen.has('lastname') || !seen.has('email') ||
                seen.get('vpcs_destination_state') !== 'co' ||
                seen.get('vpcs_customer_intake_bucket') !== 'chose_an_agent') return 'hold';

            const response = await post(endpoint, {
                method: 'POST', mode: 'same-origin', credentials: 'same-origin', redirect: 'error', cache: 'no-store',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify([...pairs, ['submission_attempt_id', attempt]]),
            });
            observe(current());
            if (response.status !== 201 || response.redirected ||
                !/^application\/json(?:;\s*charset=utf-8)?$/i.test(response.headers.get('content-type') ?? '') ||
                await response.text() !== '{"status":"reserved"}') return 'hold';
            const latest = current();
            if (latest?.attempt !== attempt || !finish(latest.choice)) return 'hold';
            await continueNative(pairs);
            return 'handed-off';
        } catch {
            return 'hold';
        }
    }

    return { submit, observe, invalidate: guard.invalidate };
}
