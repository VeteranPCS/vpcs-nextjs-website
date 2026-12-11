import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
const VERSION = '2026-03-30';
const LIMIT = 65536;
const SALESFORCE = 'https://veteranpcs.my.salesforce.com';
const ORG_ID = '00D4x000003yaV2EAI';
const TYPES = new Set(['message.delivered', 'message.failed', 'message.undelivered']);

export function receiverConfig(env) {
  const key = env.QUO_RECEIPT_WEBHOOK_KEY;
  const numbers = new Set((env.QUO_RECEIPT_PHONE_NUMBER_IDS ?? '').split(','));
  if (!/^whsec_[A-Za-z0-9+/]+={0,2}$/.test(key ?? '') ||
      Buffer.from(key.slice(6), 'base64').length < 16 ||
      !/^OR[A-Za-z0-9_-]+$/.test(env.QUO_RECEIPT_ORG_ID ?? '') ||
      numbers.size !== 2 || ![...numbers].every(id => /^PN[A-Za-z0-9_-]+$/.test(id))) {
    throw new Error('Configure the signing key, workspace and two regional sender IDs.');
  }
  return { key: Buffer.from(key.slice(6), 'base64'), orgId: env.QUO_RECEIPT_ORG_ID, numbers };
}

// A callback is a wake-up signal. Salesforce independently reads the saved Quo message ID.
export async function receive(headers, rawBody, config, forward, seconds = Math.floor(Date.now() / 1000)) {
  if (rawBody.length > LIMIT) return 413;
  const id = headers['webhook-id'];
  const stamp = headers['webhook-timestamp'];
  const signatures = headers['webhook-signature'];
  if (typeof id !== 'string' || !/^[\w-]{1,128}$/.test(id) || !/^\d{10}$/.test(stamp ?? '') ||
      Math.abs(seconds - Number(stamp)) > 300 || typeof signatures !== 'string' || signatures.length > 2048) return 401;
  const digest = createHmac('sha256', config.key).update(id + '.' + stamp + '.').update(rawBody).digest();
  const verified = signatures.split(' ').some(entry => {
    if (!/^v1,[A-Za-z0-9+/]{43}=$/.test(entry)) return false;
    return timingSafeEqual(digest, Buffer.from(entry.slice(3), 'base64'));
  });
  if (!verified) return 401;
  let event;
  try { event = JSON.parse(rawBody.toString('utf8')); } catch { return 400; }
  if (!event || event.apiVersion !== VERSION || !TYPES.has(event.type)) return 204;
  const resource = event.data?.resource;
  const context = event.data?.context;
  if (context?.orgId !== config.orgId || !config.numbers.has(context?.phoneNumberId) ||
      resource?.direction !== 'outgoing' || typeof resource.id !== 'string' || !/^AC[A-Za-z0-9_-]{1,96}$/.test(resource?.id ?? '')) return 204;
  await forward(resource.id, id);
  return 204;
}

const SETTLE_LEASE = `
  if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
  if ARGV[2] == 'done' then
    redis.call('SET', KEYS[1], 'done', 'EX', 100800)
  else
    redis.call('DEL', KEYS[1])
  end
  return 1`;

export function oncePerDelivery(redis, forward) {
  return async (messageId, deliveryId) => {
    const key = 'vpcs:quo:receipt:v1:' + deliveryId;
    const lease = randomUUID();
    if (!(await redis.set(key, lease, { nx: true, ex: 60 }))) {
      if (await redis.get(key) === 'done') return;
      throw new Error('Delivery reconciliation is already in flight.');
    }
    try {
      await forward(messageId);
      if (await redis.eval(SETTLE_LEASE, [key], [lease, 'done']) !== 1) {
        throw new Error('Receipt lease expired.');
      }
    } catch (error) {
      await redis.eval(SETTLE_LEASE, [key], [lease, 'release']);
      throw error;
    }
  };
}

// Verify the raw bytes even when the sender omits Content-Length.
export async function handleReceiptRequest(request, config, forward) {
  const length = request.headers.get('content-length');
  if (length && (!/^\d+$/.test(length) || Number(length) > LIMIT)) return 413;
  if (!request.body) return 400;
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      total += value.length;
      if (total > LIMIT) {
        await reader.cancel();
        return 413;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return receive({
    'webhook-id': request.headers.get('webhook-id'),
    'webhook-timestamp': request.headers.get('webhook-timestamp'),
    'webhook-signature': request.headers.get('webhook-signature')
  }, Buffer.concat(chunks, total), config, forward);
}

export function salesforceForwarder(env, request = fetch) {
  const client = env.QUO_RECEIPT_SF_CLIENT_ID;
  const secret = env.QUO_RECEIPT_SF_CLIENT_SECRET;
  const user = env.QUO_RECEIPT_SF_USER_ID;
  if (!client || !secret || !/^005[A-Za-z0-9]{15}$/.test(user ?? '')) throw new Error('Configure the dedicated Salesforce receipt identity.');
  let token;
  let validUntil = 0;
  async function authenticate() {
    const response = await request(SALESFORCE + '/services/oauth2/token', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
      body: new URLSearchParams({ grant_type: 'client_credentials', client_id: client, client_secret: secret })
    });
    if (!response.ok) throw new Error('Receipt principal unavailable.');
    const auth = await response.json();
    if (auth.instance_url !== SALESFORCE || !auth.access_token ||
        new URL(auth.id).pathname !== '/id/' + ORG_ID + '/' + user) throw new Error('Receipt principal identity mismatch.');
    token = auth.access_token;
    validUntil = Date.now() + 120000;
  }
  return async messageId => {
    if (!token || Date.now() >= validUntil) await authenticate();
    const result = await request(SALESFORCE + '/services/apexrest/vpcs/quo/receipt', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messageId })
    });
    if (result.status !== 204) {
      if (result.status === 401) token = undefined;
      throw new Error('Receipt reconciliation unavailable.');
    }
  };
}
