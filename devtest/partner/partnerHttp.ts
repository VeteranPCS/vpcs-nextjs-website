import 'server-only';
import { z } from 'zod';
import type { Command, PartnerPort, Result } from './contract';

const path = '/api/v1/hubspot/agent-actions';
const preview = /^vpcs-nextjs-website-[a-z0-9]{5,32}-veteranpcs\.vercel\.app$/;
const json = /^application\/json(?:;\s*charset=utf-8)?$/i;
const version = z.number().int().positive().safe();
const status = z.enum(['Attempted', 'Meeting scheduled']);
const progress = { status, nextContact: z.iso.date() };
const action = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('view'), version }),
  z.strictObject({ action: z.literal('progress'), version, ...progress }),
]);
const referral = z.strictObject({ label: z.literal('Agent referral'), city: z.literal('Boulder'), state: z.literal('CO'), version });
const summary = z.strictObject({ kind: z.literal('summary'), referral });
const text = z.string().min(1);
const viewed = z.strictObject({
  kind: z.literal('viewed'), referral, viewedAt: z.iso.datetime(), attemptDate: z.iso.date(),
  customer: z.strictObject({ name: text, email: text, phone: text }),
  progress: z.strictObject({ ...progress, updatedAt: z.iso.datetime() }).nullable(),
});

export type PartnerAccess = Readonly<{ port: PartnerPort; current(): boolean }>;
export type PartnerHttp = Readonly<{
  host: string;
  // Reauthenticate the exact protected deployment, Clerk subject and session.
  // Select the approved synthetic referral and command server-side. Return a
  // scoped createPartnerActions port whose own write and read gates are revocable.
  // The POST body has already been consumed. A null command means summary only.
  authorize(request: Request, command: Readonly<Command> | null):
    PartnerAccess | null | Promise<PartnerAccess | null>;
}>;

function reply(result: Result = { kind: 'unavailable' }) {
  return Response.json(result, { status: result.kind === 'unavailable' ? 403 : 200,
    headers: { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' } });
}

async function readCommand(request: Request) {
  const length = request.headers.get('content-length');
  const bytes = new Uint8Array(512);
  if (!request.body || !json.test(request.headers.get('content-type') ?? '') ||
    (length !== null && (!/^[1-9]\d*$/.test(length) || Number(length) > bytes.length))) return null;
  const reader = request.body.getReader();
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (request.signal.aborted || value.byteLength > bytes.length - size) {
        void reader.cancel().catch(() => undefined);
        return null;
      }
      bytes.set(value, size);
      size += value.byteLength;
    }
  } finally { reader.releaseLock(); }
  if (length !== null && size !== Number(length)) return null;
  const body = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, size));
  const parsed: unknown = JSON.parse(body);
  // Exact JSON.stringify wire excludes duplicate keys, including escaped names.
  return JSON.stringify(parsed) === body ? Object.freeze(action.parse(parsed)) : null;
}

export function createPartnerHttp(input?: PartnerHttp) {
  const { host, authorize } = input ?? {};
  const origin = 'https://' + host;
  async function handle(request: Request, method: 'GET' | 'POST') {
    try {
      const { headers, signal } = request;
      if (!input || !host || !preview.test(host) || !authorize || signal.aborted ||
        input.host !== host || input.authorize !== authorize || request.url !== origin + path ||
        request.method !== method || (headers.has('host') && headers.get('host') !== host) ||
        headers.get('sec-fetch-site') !== 'same-origin' || headers.has('content-encoding') ||
        headers.has('transfer-encoding') || headers.has('range') ||
        ((method === 'POST' || headers.has('origin')) && headers.get('origin') !== origin)) return reply();
      if (method === 'GET' && (request.body || (headers.get('content-length') ?? '0') !== '0')) return reply();
      const command = method === 'POST' ? await readCommand(request) : null;
      if ((method === 'POST' && !command) || signal.aborted) return reply();
      const access = await authorize.call(input, request, command);
      if (!access) return reply();
      const { port, current } = access;
      const { summary: load, submit } = port;
      const valid = () => !signal.aborted && input.host === host && input.authorize === authorize &&
        access.current === current && access.port === port && port.summary === load && port.submit === submit &&
        current.call(access) === true;
      if (!valid()) return reply();
      if (!command) {
        const result = summary.parse(await load.call(port));
        return valid() ? reply(result) : reply();
      }
      const result = viewed.parse(await submit.call(port, command));
      const advanced = result.referral.version === command.version + 1;
      if (command.action === 'progress' ? (!advanced || result.progress?.status !== command.status ||
        result.progress.nextContact !== command.nextContact) : (!advanced && result.referral.version !== command.version)) return reply();
      return valid() ? reply(result) : reply();
    } catch { return reply(); }
  }
  return Object.freeze({
    GET: (request: Request) => handle(request, 'GET'),
    POST: (request: Request) => handle(request, 'POST'),
  });
}
