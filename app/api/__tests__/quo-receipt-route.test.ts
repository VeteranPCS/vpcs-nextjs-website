import { afterEach, expect, it, vi } from 'vitest';
import { createHmac } from 'node:crypto';

const mocks = vi.hoisted(() => ({
  env: vi.fn(),
  redis: { set: vi.fn(), get: vi.fn(), eval: vi.fn() },
}));
vi.mock('@/lib/upstash-env', () => ({ resolveUpstashRedisEnv: mocks.env }));
vi.mock('@upstash/redis', () => ({
  Redis: class { constructor() { return mocks.redis; } },
}));

afterEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('fails closed when the production receipt ledger is unavailable', async () => {
  mocks.env.mockReturnValue(null);
  const network = vi.fn();
  vi.stubGlobal('fetch', network);
  const { POST } = await import('../v1/webhooks/quo/receipts/route');
  expect((await POST(new Request('https://site.test/api/v1/webhooks/quo/receipts', { method: 'POST' }))).status).toBe(503);
  expect(network).not.toHaveBeenCalled();
});

it('forwards only a verified message ID and acknowledges its duplicate without another call', async () => {
  const key = Buffer.alloc(32, 7);
  const user = '005000000000001AAA';
  vi.stubEnv('QUO_RECEIPT_WEBHOOK_KEY', 'whsec_' + key.toString('base64'));
  vi.stubEnv('QUO_RECEIPT_SF_CLIENT_ID', 'synthetic');
  vi.stubEnv('QUO_RECEIPT_SF_CLIENT_SECRET', 'synthetic');
  vi.stubEnv('QUO_RECEIPT_SF_USER_ID', user);
  vi.stubEnv('QUO_RECEIPT_ORG_ID', 'ORfixture');
  vi.stubEnv('QUO_RECEIPT_PHONE_NUMBER_IDS', 'PNbeth,PNsteph');
  mocks.env.mockReturnValue({url: 'https://fixture.test', token: 'fixture'});
  mocks.redis.set.mockResolvedValueOnce('OK').mockResolvedValueOnce(null);
  mocks.redis.eval.mockResolvedValue(1);
  mocks.redis.get.mockResolvedValue('done');
  const network = vi.fn()
    .mockResolvedValueOnce(Response.json({access_token: 'fixture', instance_url: 'https://veteranpcs.my.salesforce.com',
      id: 'https://login.salesforce.com/id/00D4x000003yaV2EAI/' + user}))
    .mockResolvedValueOnce(new Response(null, {status: 204}));
  vi.stubGlobal('fetch', network);
  const body = JSON.stringify({ apiVersion: '2026-03-30', type: 'message.delivered', data: {
    resource: { id: 'ACtest', direction: 'outgoing', text: 'fixture text' },
    context: { orgId: 'ORfixture', phoneNumberId: 'PNbeth' },
  }});
  const time = String(Math.floor(Date.now() / 1000));
  const sig = createHmac('sha256', key).update('delivery.' + time + '.' + body).digest('base64');
  const request = () => new Request('https://site.test/api/v1/webhooks/quo/receipts', {
    method: 'POST', body, headers: {
      'webhook-id': 'delivery', 'webhook-timestamp': time, 'webhook-signature': 'v1,' + sig,
    },
  });
  const { POST } = await import('../v1/webhooks/quo/receipts/route');
  expect((await POST(request())).status).toBe(204);
  expect((await POST(request())).status).toBe(204);
  expect(network).toHaveBeenCalledTimes(2);
  expect(network.mock.calls[1]?.[1].body).toBe(JSON.stringify({ messageId: 'ACtest' }));
});
