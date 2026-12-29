import { allowsClientAnalytics } from './buyer-permission';
import { safeSessionEntryPath } from './journey-attribution';

const origins = new Set(['https://www.veteranpcs.com', 'https://veteranpcs.com']);
// Match common GA4 file extensions on the destination path, never a query value.
const file = /\.(?:pdf|xlsx?|docx?|txt|rtf|csv|exe|key|pp(?:s|t|tx)|7z|pkg|rar|gz|zip|avi|mov|mp4|mpe?g|wmv|midi?|mp3|wav|wma)$/i;

function enabled() {
  return process.env.NEXT_PUBLIC_VPCS_ANALYTICS_ENABLED === '1'
    && typeof window !== 'undefined' && origins.has(window.location.origin);
}

function observeLink(event: MouseEvent) {
  try {
    const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
    if (!(link instanceof HTMLAnchorElement) || !enabled() || !allowsClientAnalytics()
        || !safeSessionEntryPath(window.location.pathname)) return;
    const url = new URL(link.href);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return;
    const host = url.hostname.replace(/\.$/, '');
    const outbound = host !== 'veteranpcs.com' && !host.endsWith('.veteranpcs.com');
    const download = file.test(url.pathname);
    if (!outbound && !download) return;

    // An external file qualifies for both counts. Keep the destination, link
    // text and DOM attributes entirely out of the data layer.
    const target = window as Window & { dataLayer?: unknown[] };
    const layer = target.dataLayer ??= [];
    if (outbound) layer.push({ event: 'vpcs_outbound_click' });
    if (download) layer.push({ event: 'vpcs_file_download' });
  } catch { /* A blocked tag or malformed link must never interrupt navigation. */ }
}

let bindings = 0;

/** Share a single delegated listener across overlapping tracker mounts. */
export function bindGoogleLinks() {
  if (!enabled() || typeof document === 'undefined') return () => {};
  if (bindings++ === 0) document.addEventListener('click', observeLink, { capture: true, passive: true });
  let attached = true;
  return () => {
    if (!attached) return;
    attached = false;
    if (--bindings === 0) document.removeEventListener('click', observeLink, true);
  };
}
