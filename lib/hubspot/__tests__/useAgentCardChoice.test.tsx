// @vitest-environment jsdom
import { StrictMode, type ReactNode } from 'react';
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { useAgentCardChoice } from '../useAgentCardChoice';

const display = {
    alias: 'sample-agent', displayName: 'Jordan Example', state: 'CO',
    areaKey: 'north', areaName: 'North', requestKey: 'request-one', contextKey: 'directory-v1',
};
const href = '/contact-agent?area=North&agent=sample-agent&state=CO';
const card = { display, href };
const confirmed = { choice: { alias: 'sample-agent', state: 'CO', area: 'North' }, href };

function mount(initialProps = card) {
    return renderHook(useAgentCardChoice, {
        initialProps,
        wrapper: ({ children }: { children: ReactNode }) => <StrictMode>{children}</StrictMode>,
    });
}

function start(begin: ReturnType<typeof useAgentCardChoice>) {
    const finish = begin();
    if (!finish) throw new Error('Expected an available choice');
    return finish;
}

afterEach(cleanup);

describe('displayed Area-first Agent card', () => {
    it('keeps a single pending choice through scrolling and equal rerenders, with only public hints and original href', () => {
        const { result, rerender } = mount();
        const begin = result.current;
        rerender({ display: { ...display }, href });
        const finish = start(begin);
        window.dispatchEvent(new Event('scroll'));
        rerender({ display: { ...display }, href });
        expect(result.current()).toBeNull();
        expect(finish()).toStrictEqual(confirmed);
        expect(finish()).toBeNull();
        rerender({ display: { ...display }, href });
        expect(result.current()).toBeNull();
    });

    it.each([
        { alias: 'other-agent' }, { displayName: 'Casey Example' }, { areaKey: 'south' }, { areaName: 'South' },
        { state: 'WY' }, { requestKey: 'request-two' }, { contextKey: 'directory-v2' },
    ])('invalidates old callbacks on a change to %o, including A to B to A', patch => {
        const { result, rerender } = mount();
        const begin = result.current;
        const pending = start(begin);
        rerender({ display: { ...display, ...patch }, href });
        expect(begin()).toBeNull();
        const other = result.current;
        const second = start(other);
        rerender(card);
        expect(begin()).toBeNull();
        expect(other()).toBeNull();
        expect(pending()).toBeNull();
        expect(second()).toBeNull();
        expect(start(result.current)()).toStrictEqual(confirmed);
    });

    it('revokes pending work even if only the href changes', () => {
        const { result, rerender } = mount();
        const begin = result.current;
        const pending = start(begin);
        const next = href + '&selection=next';
        rerender({ display, href: next });
        expect(begin()).toBeNull();
        expect(pending()).toBeNull();
        expect(start(result.current)()).toStrictEqual({ ...confirmed, href: next });
    });

    it('invalidates on Back or Forward synchronously, before a new card appears', () => {
        const { result, rerender } = mount();
        const begin = result.current;
        const pending = start(begin);
        window.dispatchEvent(new PopStateEvent('popstate'));
        expect(begin()).toBeNull();
        rerender({ display: { ...display, requestKey: 'request-two' }, href });
        expect(begin()).toBeNull();
        expect(pending()).toBeNull();
        expect(start(result.current)()).toStrictEqual(confirmed);
    });

    it('revokes unmounted callbacks without invalidating another form', () => {
        const first = mount();
        const other = mount();
        const begin = first.result.current;
        const pending = start(begin);
        const separate = start(other.result.current);
        first.unmount();
        expect(begin()).toBeNull();
        expect(pending()).toBeNull();
        expect(separate()).toStrictEqual(confirmed);
    });

    it('rejects invalid displays and detects an in-place change before completion', () => {
        const invalid = { ...display, assigned: true };
        const { result, rerender } = mount({ display: invalid, href });
        expect(result.current()).toBeNull();
        const mutable = { ...display, requestKey: 'new-request' };
        rerender({ display: mutable, href });
        const finish = start(result.current);
        mutable.alias = 'changed';
        expect(finish()).toBeNull();
    });
});
