'use client';

import { useEffect, useEffectEvent, useRef } from 'react';

// Keep carousel links accessible when motion is off, the tab is hidden,
// or someone is reading or interacting with a slide.
export function useAutoAdvance(advance: () => void, delay: number, paused = false) {
  const region = useRef<HTMLElement>(null);
  const tick = useEffectEvent(advance);

  useEffect(() => {
    if (paused) return;
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const timer = window.setInterval(() => {
      if (document.hidden || motion.matches || region.current?.matches(':hover, :focus-within, :active'))
        return;
      tick();
    }, delay);
    return () => window.clearInterval(timer);
  }, [delay, paused]);

  return region;
}
