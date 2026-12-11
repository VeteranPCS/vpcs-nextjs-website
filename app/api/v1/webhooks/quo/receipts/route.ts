import { Redis } from '@upstash/redis';
import { resolveUpstashRedisEnv } from '@/lib/upstash-env';
import {
  handleReceiptRequest, oncePerDelivery, receiverConfig, salesforceForwarder,
} from '@/salesforce/referral-receipts/gateway.mjs';

export const runtime = 'nodejs';
export const maxDuration = 45;

function createIntegration() {
  const env = resolveUpstashRedisEnv();
  if (!env) throw new Error('Production receipt ledger unavailable.');
  const config = receiverConfig(process.env);
  const redis = new Redis({
    url: env.url, token: env.token, retry: { retries: 0 },
    signal: () => AbortSignal.timeout(2500),
  });
  return { config, forward: oncePerDelivery(redis, salesforceForwarder(process.env)) };
}

let integration: ReturnType<typeof createIntegration> | undefined;

export async function POST(request: Request) {
  try {
    integration ??= createIntegration();
    const status = await handleReceiptRequest(request, integration.config, integration.forward);
    return new Response(null, { status });
  } catch {
    return new Response(null, { status: 503 });
  }
}
