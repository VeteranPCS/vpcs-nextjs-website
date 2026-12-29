import { z } from 'zod';
import { US_STATE_CODES } from '../../constants/usStates';

const key = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/);
const label = z.string().regex(/[\p{L}\p{N}]/u)
    .regex(/^[^\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]+$/u);
const shared = {
    requestKey: key, contextKey: key, alias: key, displayName: label,
    state: z.string().refine(code => US_STATE_CODES.includes(code)),
};
const agent = z.strictObject({ ...shared, areaKey: key, areaName: label });
const lender = z.strictObject({ ...shared, service: z.literal('lender') });

export type AgentChoice = Readonly<z.input<typeof agent>>;
export type LenderChoice = Readonly<z.input<typeof lender>>;

export function createAgentChoice() {
    return createChoice(agent, ({ alias, state, areaName }) => ({ alias, state, area: areaName }));
}

export function createLenderChoice() {
    return createChoice(lender, ({ alias, state }) => ({ alias, state }));
}

/**
 * One instance per form. Supply only public projections from the independent resolver.
 * Bind review() when displaying the choice, begin on submit and finish after async
 * validation. Invalidate synchronously on navigation before resolving again, including
 * Back/Forward and unmount. Same-page scrolling leaves this instance untouched.
 * Only public resolver hints leave the callback. Server checks remain mandatory.
 */
function createChoice<T extends Record<string, string>, Hint extends object>(
    choice: z.ZodType<T>, project: (snapshot: Readonly<T>) => Hint,
) {
    type Current = Readonly<T> | null;
    let active: Current = null;

    function reconcile(current: Current) {
        const parsed = choice.safeParse(current);
        if (!parsed.success || Object.keys(parsed.data).some(field => active?.[field] !== parsed.data[field])) active = null;
        return parsed.success ? parsed.data : null;
    }

    function observe(current: Current) {
        reconcile(current);
    }

    function review(displayed: Current) {
        const next = reconcile(displayed);
        if (!next) return null;
        const original = active ??= Object.freeze(next);

        return function begin(current: Current) {
            if (active !== original) return null;
            observe(current);
            if (!active) return null;
            return function finish(latest: Current) {
                if (active !== original) return null;
                observe(latest);
                const snapshot = active;
                active = null;
                return snapshot && Object.freeze(project(snapshot));
            };
        };
    }

    return { review, observe, invalidate: () => { active = null; } };
}
