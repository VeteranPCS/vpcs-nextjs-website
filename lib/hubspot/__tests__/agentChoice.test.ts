import { describe, expect, it } from 'vitest';
import { createAgentChoice, createLenderChoice, type AgentChoice, type LenderChoice } from '../agentChoice';

const first = {
    requestKey: 'sample-request', contextKey: 'directory-v1',
    alias: 'first-agent', displayName: 'Jordan Example',
    areaKey: 'sample-boulder', areaName: 'Boulder', state: 'CO',
} satisfies AgentChoice;
const firstHint = { alias: 'first-agent', state: 'CO', area: 'Boulder' };
const second = { ...first, alias: 'second-agent', displayName: 'Casey Example' };

describe('reviewed public agent choice before receipt', () => {
    it('keeps the original display through scrolling and one submit event including keyboard submission', () => {
        const guard = createAgentChoice();
        const submit = guard.review(first)!;
        guard.observe({ ...first });
        const finish = submit({ ...first })!;
        guard.review({ ...first });
        const result = finish(first);
        expect(result).toStrictEqual(firstHint);
        expect(Reflect.ownKeys(result!).sort()).toEqual(['alias', 'area', 'state']);
        expect(Object.isFrozen(result)).toBe(true);
        expect(finish(first)).toBeNull();
        expect(submit(first)).toBeNull();
    });

    it('projects only the reviewed Area label and state for the same Agent after navigation', () => {
        const guard = createAgentChoice();
        const next = { ...first, requestKey: 'next-request', areaKey: 'sample-cheyenne', areaName: 'Cheyenne', state: 'WY' };
        expect(guard.review(first)!(first)!(first)).toStrictEqual(firstHint);
        const stale = guard.review(first)!(first)!;
        guard.invalidate();
        const finish = guard.review(next)!(next)!;
        expect(stale(first)).toBeNull();
        const result = finish(next);
        expect(result).toStrictEqual({ alias: 'first-agent', state: 'WY', area: 'Cheyenne' });
        expect(Reflect.ownKeys(result!).sort()).toEqual(['alias', 'area', 'state']);
        expect(finish(next)).toBeNull();
    });

    it.each([
        second, { ...first, alias: second.alias }, { ...first, displayName: second.displayName },
        { ...first, areaKey: 'other' }, { ...first, areaName: 'Denver' }, { ...first, state: 'WY' },
        { ...first, requestKey: 'next' }, { ...first, contextKey: 'directory-v2' }, null,
    ])('holds a changed choice at both submit and completion %#', changed => {
        const guard = createAgentChoice();
        const submit = guard.review(first)!;
        expect(submit(changed)).toBeNull();
        expect(submit(first)).toBeNull();
        const finish = guard.review(first)!(first)!;
        expect(finish(changed)).toBeNull();
        expect(finish(first)).toBeNull();
    });

    it('cannot redirect an old callback to a second valid partner or consume their new choice', () => {
        const guard = createAgentChoice();
        const finish = guard.review(first)!(first)!;
        const fresh = guard.review(second)!;
        expect(finish(second)).toBeNull();
        expect(fresh(second)!(second)).toStrictEqual({ ...firstHint, alias: 'second-agent' });
    });

    it('revokes a pending callback across A to B to A even when the original projection returns', () => {
        const guard = createAgentChoice();
        const old = guard.review(first)!;
        const finish = old(first)!;
        expect(guard.observe(second)).toBeUndefined();
        const fresh = guard.review(first)!;
        expect(old(first)).toBeNull();
        expect(finish(first)).toBeNull();
        expect(fresh(first)!(first)).toStrictEqual(firstHint);
    });

    it('revokes on history traversal before a new resolution, even for identical fields', () => {
        const guard = createAgentChoice();
        const finish = guard.review(first)!(first)!;
        guard.invalidate();
        const fresh = guard.review(first)!;
        expect(finish(first)).toBeNull();
        expect(fresh(first)!(first)).toStrictEqual(firstHint);
    });

    it('snapshots mutable inputs and rejects missing context, unsupported fields and malformed choices', () => {
        const guard = createAgentChoice();
        const mutable = { ...first };
        const finish = guard.review(mutable)!(mutable)!;
        Object.assign(mutable, second);
        expect(finish(mutable)).toBeNull();
        for (const bad of [null, { ...first, alias: '' }, { ...first, state: 'ZZ' },
            { ...first, areaName: ' ' }, { ...first, approved: true }]) {
            expect(guard.review(bad)).toBeNull();
        }
    });
});

describe('independent state-only lender choice', () => {
    const lender = {
        service: 'lender', requestKey: 'lender-request', contextKey: 'lender-v1',
        alias: 'sample-lender', displayName: 'Example Lending', state: 'CO',
    } satisfies LenderChoice;
    const hint = { alias: 'sample-lender', state: 'CO' };

    it('keeps concurrent Agent and Lender submissions separate in both completion orders', () => {
        const agents = createAgentChoice();
        const lenders = createLenderChoice();
        const agentFinish = agents.review(first)!(first)!;
        const lenderFinish = lenders.review(lender)!(lender)!;
        const result = lenderFinish(lender);
        expect(result).toStrictEqual(hint);
        expect(Reflect.ownKeys(result!).sort()).toEqual(['alias', 'state']);
        expect(Object.isFrozen(result)).toBe(true);
        expect(lenderFinish(lender)).toBeNull();
        expect(agentFinish(first)).toStrictEqual(firstHint);

        const next = { ...lender, requestKey: 'another-lender-request', state: 'WY' };
        const pending = lenders.review(next)!(next)!;
        expect(agents.review(first)!(first)!(first)).toStrictEqual(firstHint);
        agents.invalidate();
        expect(pending(next)).toStrictEqual({ ...hint, state: 'WY' });
    });

    it.each([
        { state: 'WY' }, { state: 'ZZ' }, { alias: 'another' }, { displayName: 'Changed' },
        { requestKey: 'new-request' }, { contextKey: 'new-context' },
    ])('rejects changed lender context at submission and after validation %#', patch => {
        const guard = createLenderChoice();
        const changed = { ...lender, ...patch };
        expect(guard.review(lender)!(changed)).toBeNull();
        expect(guard.review(lender)!(lender)!(changed)).toBeNull();
    });

    it('rejects cross-service or mixed inputs without coercion', () => {
        const guard = createLenderChoice();
        for (const invalid of [first, { ...lender, service: 'agent' }, { ...lender, service: undefined },
            { ...lender, areaKey: first.areaKey }, { ...lender, areaName: first.areaName },
            { ...lender, loanPurpose: 'purchase' }]) {
            expect(guard.review(invalid as LenderChoice)).toBeNull();
            expect(guard.review(lender)!(lender)!(invalid as LenderChoice)).toBeNull();
        }
        const mixed = { ...first, service: 'lender' };
        expect(createAgentChoice().review(mixed)).toBeNull();
    });

    it('holds A to B to A callbacks without disturbing a pending Agent submission', () => {
        const agents = createAgentChoice();
        const lenders = createLenderChoice();
        const pending = agents.review(first)!(first)!;
        const stale = lenders.review(lender)!(lender)!;
        lenders.observe({ ...lender, alias: 'other-lender' });
        const fresh = lenders.review(lender)!;
        expect(stale(lender)).toBeNull();
        expect(fresh(lender)!(lender)).toStrictEqual(hint);
        lenders.invalidate();
        expect(pending(first)).toStrictEqual(firstHint);
    });
});
