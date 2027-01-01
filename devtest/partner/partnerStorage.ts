import 'server-only';
import { isDeepStrictEqual as same } from 'node:util';
import type { PartnerLedgerBlob } from './partnerLedger';

type Get = PartnerLedgerBlob['get'];
type Put = PartnerLedgerBlob['put'];
type PrivateObject = { pathname: string; etag: string; url: string };

// Narrow structural subset of @vercel/blob 3.0.1. Keep SDK and credential
// binding in the protected server assembly, outside the browser dependency tree.
export type PartnerStorage = Readonly<{
  selectedDigest: string;
  token: string;
  get(path: string, options: Parameters<Get>[1] & { token: string }): Promise<(
    NonNullable<Awaited<ReturnType<Get>>> & { blob: PrivateObject }
  ) | null>;
  put(path: string, data: string, options: Parameters<Put>[2] & { token: string }): Promise<PrivateObject>;
  // The approved runtime must bind this isolated store and deny redirects at
  // transport level. SDK 3.0.1 does not surface followed redirects to callers.
  current(): boolean;
}>;

const strong = (value: unknown): value is string => typeof value === 'string' && /^"[!\x23-\x7e]+"$/.test(value);
const held = () => Error('Partner storage unavailable');

/** Expose just the exact private object required by the selected ledger. Its
 * caller performs the byte-for-byte GET immediately after each conditional PUT. */
export function createPartnerStorage(source: PartnerStorage): PartnerLedgerBlob {
  const { get, put, selectedDigest, token, current } = source;
  if (typeof selectedDigest !== 'string' || !/^[a-f0-9]{64}$/.test(selectedDigest) ||
    typeof token !== 'string' || !token || /\s/.test(token) || typeof get !== 'function' ||
    typeof put !== 'function' || typeof current !== 'function') throw held();
  const pathname = 'partner/' + selectedDigest + '.json';
  function gate(path: string, signal: AbortSignal) {
    if (path !== pathname || signal?.aborted !== false || source.selectedDigest !== selectedDigest ||
        source.get !== get || source.put !== put || source.token !== token || source.current !== current ||
        process.env.VERCEL_BLOB_RETRIES !== '0' || process.env.VERCEL_BLOB_API_URL ||
        process.env.NEXT_PUBLIC_VERCEL_BLOB_API_URL || current.call(source) !== true) throw held();
  }
  function checked(object: PrivateObject) {
    const { etag, url } = object;
    const suffix = '/' + pathname;
    if (object.pathname !== pathname || !strong(etag) || typeof url !== 'string' || !url.endsWith(suffix) ||
        !/^https:\/\/[A-Za-z0-9-]+\.private\.blob\.vercel-storage\.com$/.test(url.slice(0, -suffix.length))) throw held();
    return { pathname, etag };
  }
  const read: Get = async (path, options) => {
    try {
      const { abortSignal } = options;
      const expected = { access: 'private', useCache: false, abortSignal,
        headers: { 'Accept-Encoding': 'identity', 'Cache-Control': 'no-store' } } as const;
      if (!same(options, expected)) throw held();
      gate(path, abortSignal);
      const result = await get(pathname, { ...expected, token });
      gate(path, abortSignal);
      // Only the SDK's explicit not-found result on this exact path is absence.
      if (result === null) return null;
      const { statusCode, stream, headers } = result;
      const blob = checked(result.blob);
      if (statusCode !== 200 || !stream || headers.get('etag') !== blob.etag ||
          headers.has('content-range') || headers.has('location') ||
          ![null, 'identity'].includes(headers.get('content-encoding'))) throw held();
      return { statusCode, stream, blob, headers: new Headers({ etag: blob.etag }) };
    } catch { throw held(); }
  };
  const write: Put = async (path, data, options) => {
    try {
      const { abortSignal } = options;
      const prior = options.allowOverwrite ? options.ifMatch : undefined;
      const expected = { access: 'private', abortSignal, contentType: 'application/json',
        addRandomSuffix: false, multipart: false, ...(strong(prior)
          ? { allowOverwrite: true as const, ifMatch: prior } : { allowOverwrite: false as const }) } as const;
      if (!same(options, expected) || typeof data !== 'string' || !data || Buffer.byteLength(data) > 4096) throw held();
      gate(path, abortSignal);
      const result = await put(pathname, data, { ...expected, token });
      gate(path, abortSignal);
      const version = checked(result);
      if (version.etag === prior) throw held();
      return version;
    } catch { throw held(); }
  };
  return Object.freeze({ get: read, put: write });
}
