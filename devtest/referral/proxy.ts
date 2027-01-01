import { randomBytes } from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';

// Next reads the nonce from the forwarded CSP when rendering this dynamic document.
// Existing selection components use inline styles. No inline script without a nonce.
export function proxy(request: NextRequest) {
  const nonce = randomBytes(18).toString('base64');
  const policy = [
    "default-src 'none'", "base-uri 'none'", "frame-ancestors 'none'", "form-action 'none'",
    `script-src 'nonce-${nonce}' 'strict-dynamic'`, "style-src 'self' 'unsafe-inline'",
    "img-src 'self'", "connect-src 'self'", "font-src 'self'",
  ].join('; ');
  const headers = new Headers(request.headers);
  headers.set('Content-Security-Policy', policy);
  headers.delete('x-nonce');
  // Forward only canonical read-only page locations. Never trust a supplied
  // routing header or copy arbitrary query parameters into the server pin.
  headers.delete('x-vpcs-status-path');
  const url = new URL(request.url);
  const path = url.pathname + url.search;
  if (request.method === 'GET' && request.url === url.origin + path &&
      (path === '/colorado' || /^\/contact-agent\?form=agent&agent=[a-z-]{1,90}&state=colorado&area=boulder$/.test(path))) {
    headers.set('x-vpcs-status-path', path);
  }
  const response = NextResponse.next({ request: { headers } });
  response.headers.set('Content-Security-Policy', policy);
  response.headers.set('Cache-Control', 'private, no-store');
  response.headers.set('X-Content-Type-Options', 'nosniff');
  response.headers.set('Referrer-Policy', 'origin');
  response.headers.set('X-Robots-Tag', 'noindex, nofollow');
  return response;
}

export const config = { matcher: ['/contact-agent', '/colorado'] };
