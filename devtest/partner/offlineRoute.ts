import 'server-only';
import type { PartnerPort, Result } from './contract';

// A request adapter for the offline browser harness only. Session binding is
// supplied by the fixture on the server, never by query string or form fields.
const origin = 'https://partner.example.test';
export const endpoint = origin + '/referral';
export function offlineRoute(session: PartnerPort) {
  const reply = (result: Result) => Response.json(result, {
    status: result.kind === 'unavailable' ? 403 : 200,
    headers: { 'Cache-Control': 'private, no-store' },
  });
  return async (request: Request) => {
    const denied = () => reply({kind: 'unavailable'});
    if (request.url !== endpoint || request.headers.get('sec-fetch-site') !== 'same-origin') return denied();
    try {
      if (request.method === 'GET') {
        const summary = await session.summary();
        return summary.kind === 'summary' ? reply(summary) : denied();
      }
      if (request.method !== 'POST' || request.headers.get('origin') !== origin ||
          request.headers.get('content-type') !== 'application/json') return denied();
      return reply(await session.submit(await request.json()));
    } catch { return denied(); }
  };
}
