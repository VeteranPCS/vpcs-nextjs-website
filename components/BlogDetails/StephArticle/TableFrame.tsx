'use client';

import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import styles from './TableFrame.module.css';

// Some WebKit versions focus the region but don't scroll it on an arrow
// key. Only handle unmodified arrows directed at the scrolling region itself.
function scrollComparison(event: KeyboardEvent<HTMLDivElement>) {
  const frame = event.currentTarget;
  if (event.target !== frame || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
  if (frame.scrollWidth <= frame.clientWidth) return;
  event.preventDefault();
  const step = Math.max(1, Math.round(frame.clientWidth / 3));
  frame.scrollLeft += event.key === 'ArrowLeft' ? -step : step;
}

export default function TableFrame({ label, children }: { label: string; children: ReactNode }) {
  const viewport = useRef<HTMLDivElement>(null);
  const instructions = useId();
  // Keep keyboard access even while this page is hydrating. Remove the extra
  // tab stop when the table fits, including after a resize or font load.
  const [overflow, setOverflow] = useState<boolean | null>(null);
  useLayoutEffect(() => {
    const frame = viewport.current;
    const table = frame?.querySelector('table');
    if (!frame || !table) return;
    const measure = () => setOverflow(frame.scrollWidth > frame.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(frame);
    observer.observe(table);
    return () => observer.disconnect();
  }, []);

  return (
    <div className={styles.wrapper}>
      {overflow && <div className={styles.cue} id={instructions}>
        <span aria-hidden="true">↔</span> Swipe or use arrow keys to see more columns.
      </div>}
      <div
        ref={viewport}
        onKeyDown={overflow ? scrollComparison : undefined}
        className={styles.viewport}
        tabIndex={overflow === false ? undefined : 0}
        role={overflow === false ? undefined : 'region'}
        aria-label={overflow === false ? undefined : label}
        aria-describedby={overflow ? instructions : undefined}
      >
        {children}
      </div>
    </div>
  );
}
