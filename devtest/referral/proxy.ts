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
  const response = NextResponse.next({ request: { headers } });
  response.headers.set('Content-Security-Policy', policy);
  response.headers.set('Cache-Control', 'private, no-store');
  response.headers.set('X-Content-Type-Options', 'nosniff');
  response.headers.set('Referrer-Policy', 'origin');
  response.headers.set('X-Robots-Tag', 'noindex, nofollow');
  return response;
}

export const config = { matcher: ['/contact-agent', '/colorado'] };
