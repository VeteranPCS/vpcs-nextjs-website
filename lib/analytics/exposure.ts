/** Observe one second of continuous 50% exposure on an active document.
 * Native intersection accounts for clipped ancestors. The hit check rejects
 * controls covered by, for example, a sticky bar or an open modal. */
function unobstructed(node: Element): boolean {
  if (!node.isConnected || document.visibilityState !== 'visible') return false;
  if (node.checkVisibility && !node.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
  if (!document.elementFromPoint) return true;
  const r = node.getBoundingClientRect();
  const x = (Math.max(0, r.left) + Math.min(innerWidth, r.right)) / 2;
  const y = (Math.max(0, r.top) + Math.min(innerHeight, r.bottom)) / 2;
  const hit = document.elementFromPoint(x, y);
  return hit !== null && (node.contains(hit) || hit.contains(node));
}

export function exposureTracker(onVisible: (element: Element) => void, onEnter?: (element: Element) => void) {
  const candidates = new Set<Element>();
  const timers = new Map<Element, ReturnType<typeof setTimeout>>();
  const cancel = (el: Element) => {
    clearTimeout(timers.get(el));
    timers.delete(el);
  };
  const update = (el: Element) => {
    if (!candidates.has(el) || !unobstructed(el)) { cancel(el); return; }
    if (timers.has(el)) return;
    timers.set(el, setTimeout(() => {
      timers.delete(el);
      if (!candidates.has(el) || !unobstructed(el)) return;
      candidates.delete(el);
      observer?.unobserve(el);
      onVisible(el);
    }, 1000));
  };
  const observer = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (entry.isIntersecting) onEnter?.(entry.target);
      if (entry.isIntersecting && entry.intersectionRatio >= 0.5) candidates.add(entry.target);
      else candidates.delete(entry.target);
      update(entry.target);
    }
  }, { threshold: [0, 0.5] });
  const refresh = () => candidates.forEach(update);
  document.addEventListener('visibilitychange', refresh);
  // A sticky overlap may change without the intersection ratio changing.
  let frame = 0;
  const schedule = () => {
    if (!frame && candidates.size) frame = requestAnimationFrame(() => { frame = 0; refresh(); });
  };
  window.addEventListener('scroll', schedule, { passive: true });
  return {
    observe: (el: Element) => observer?.observe(el),
    remove(el: Element) {
      cancel(el);
      candidates.delete(el);
      observer?.unobserve(el);
    },
    disconnect() {
      observer?.disconnect();
      if (frame) cancelAnimationFrame(frame);
      candidates.clear();
      timers.forEach(timer => clearTimeout(timer));
      timers.clear();
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('scroll', schedule);
    },
  };
}
