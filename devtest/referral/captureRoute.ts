import 'server-only';
import { z } from 'zod';
import { createAgentChoice } from '@/lib/hubspot/agentChoice';
import { CUSTOMER_FIELDS, validateCustomerWebsiteForm } from '@/lib/validation/contactForms';
import { makeBoulderCapture, type CapturePort } from './boulderCaptureServer';

type Authorize = (clearance: string, dispatch: string, request: Request) => Promise<CapturePort | null>;
const endpoint = '/api/v1/hubspot/agent-presentations';
const limit = 24 * 1024;
const json = /^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i;
const assertion = z.string().max(4096).regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
const envelope = z.strictObject({
  request: z.strictObject({
    attempt: z.uuidv4().lowercase(),
    href: z.string(),
    display: z.strictObject({
      alias: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/), displayName: z.string(),
      areaKey: z.literal('boulder'), areaName: z.literal('Boulder'), state: z.literal('CO'),
      contextKey: z.string(), requestKey: z.string(),
    }),
    answers: z.strictObject(Object.fromEntries(CUSTOMER_FIELDS.map(name => [name, z.string()]))),
  }),
  clearance: assertion,
  dispatch: assertion,
});

function reply(capture: 'hold' | 'accepted' | 'recovered' = 'hold') {
  return Response.json({ capture }, {
    status: capture === 'hold' ? 409 : 200,
    headers: { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' },
  });
}

async function readBody(request: Request) {
  const size = request.headers.get('content-length');
  if (!request.body || (size !== null && (!/^[1-9]\d*$/.test(size) || Number(size) > limit))) return null;
  const reader = request.body.getReader();
  const bytes = new Uint8Array(limit);
  let offset = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (request.signal.aborted || value.byteLength > limit - offset) {
        void reader.cancel().catch(() => undefined);
        return null;
      }
      bytes.set(value, offset);
      offset += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  if (size !== null && Number(size) !== offset) return null;
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, offset));
  const body: unknown = JSON.parse(text);
  // The client uses JSON.stringify. This exact round trip rejects duplicate
  // keys at all depths, including escaped spellings. Preserve original order.
  if (JSON.stringify(body) !== text || !envelope.safeParse(body).success) return null;
  return body as z.infer<typeof envelope>;
}

/** The private caller authenticates both bindings and the exact deployment.
 * It receives the original Request with its body already consumed. */
export function createCapturePost(authorize?: Authorize) {
  return async function POST(request: Request): Promise<Response> {
    try {
      const url = new URL(request.url);
      const { headers } = request;
      if (!authorize || request.signal.aborted || request.method !== 'POST' ||
          url.protocol !== 'https:' || request.url !== url.origin + endpoint ||
          headers.get('origin') !== url.origin || (headers.has('host') && headers.get('host') !== url.host) ||
          (headers.has('sec-fetch-site') && headers.get('sec-fetch-site') !== 'same-origin') ||
          headers.has('content-encoding') || !json.test(headers.get('content-type') ?? '')) return reply();
      const body = await readBody(request);
      if (!body || body.clearance === body.dispatch) return reply();
      const { display, href, answers } = body.request;
      if (!createAgentChoice().review(display) ||
          href !== '/contact-agent?form=agent&agent=' + display.alias + '&state=colorado&area=boulder' ||
          answers.state !== 'CO' || (answers.tellusMore && answers.howDidYouHear !== 'Other')) return reply();
      const check = await validateCustomerWebsiteForm(answers, 'contact_agent', '');
      if (!check.ok || !check.data.email || !check.data.phone || request.signal.aborted) return reply();
      const port = await authorize(body.clearance, body.dispatch, request);
      if (!port || request.signal.aborted) return reply();
      return reply(await makeBoulderCapture(port)(body.request));
    } catch {
      return reply();
    }
  };
}
