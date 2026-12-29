'use client';

import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createAgentChoice, type AgentChoice } from './agentChoice';

/** Bind one displayed choice per form. The server must resolve and verify these public hints. */
export function useAgentCardChoice({ display, href }: { display: AgentChoice; href: string }) {
    const [guard] = useState(createAgentChoice);
    const { alias, displayName, areaKey, areaName, state, requestKey, contextKey } = display;
    // Equal rerenders keep the same card. Returning to A after B creates a new one.
    const card = useMemo(() => ({ alias, displayName, areaKey, areaName, state, requestKey, contextKey, href }),
        [alias, displayName, areaKey, areaName, state, requestKey, contextKey, href]);
    const latest = useRef(display);
    const ready = useRef<{ card: typeof card; review: NonNullable<ReturnType<typeof guard.review>> } | null>(null);

    useLayoutEffect(() => {
        latest.current = display;
        guard.observe(display);
    });

    useLayoutEffect(() => {
        const review = guard.review(latest.current);
        ready.current = review && { card, review };
        function invalidate() {
            ready.current = null;
            guard.invalidate();
        }
        window.addEventListener('popstate', invalidate);
        return () => {
            window.removeEventListener('popstate', invalidate);
            invalidate();
        };
    }, [card, guard]);

    return useCallback(function begin() {
        if (ready.current?.card !== card) return null;
        const finish = ready.current.review(latest.current);
        ready.current = null;
        if (!finish) return null;
        return () => {
            const choice = finish(latest.current);
            return choice && { choice, href: card.href };
        };
    }, [card]);
}
