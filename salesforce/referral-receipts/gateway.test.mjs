import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import { receive, receiverConfig, salesforceForwarder, oncePerDelivery, handleReceiptRequest } from './gateway.mjs';

const config = receiverConfig({ QUO_RECEIPT_WEBHOOK_KEY: 'whsec_' + Buffer.alloc(32, 7).toString('base64'),
  QUO_RECEIPT_ORG_ID: 'ORtest', QUO_RECEIPT_PHONE_NUMBER_IDS: 'PNbeth,PNsteph' });
const now = 1800000000;
function payload(type = 'message.delivered', org = 'ORtest') {
  return Buffer.from(JSON.stringify({ apiVersion:'2026-03-30', type, createdAt:'2026-01-01T00:00:00Z',
    data:{ resource: {id:'ACexample', direction:'outgoing', text:'private fixture'}, context:{ orgId:org, phoneNumberId:'PNbeth' }} }));
}
function headers(body, time = now) {
  const stamp = String(time);
  const sig = createHmac('sha256',config.key).update('delivery-id.'+stamp+'.').update(body).digest('base64');
  return {'webhook-id':'delivery-id', 'webhook-timestamp':stamp, 'webhook-signature':'v1,'+sig};
}

test('a delayed event signed on delivery forwards only its provider ID',async()=>{
  const body=payload();
  let forwarded;
  assert.equal(await receive(headers(body), body, config, id=>{forwarded=id;}, now),204);
  assert.equal(forwarded,'ACexample');
});
test('raw signature, timestamp, scope, type and size checks run before forwarding',async()=>{
  const body=payload();
  const deny=()=>assert.fail('Unexpected forward');
  assert.equal(await receive(headers(body),Buffer.concat([body,Buffer.from(' ')]),config,deny,now),401);
  assert.equal(await receive(headers(body,now-301),body,config,deny,now),401);
  assert.equal(await receive(headers(body,now+301),body,config,deny,now),401);
  for(const out of [payload('message.received'),payload('message.delivered','ORanother')]) {
    assert.equal(await receive(headers(out),out,config,deny,now),204);
  }
  assert.equal(await receive({}, Buffer.alloc(65537),config,deny,now),413);
});
test('Salesforce principal and fixed destination are verified before the first forwarded ID',async()=>{
  const user='005000000000001AAA';
  const requests=[];
  const forward=salesforceForwarder({QUO_RECEIPT_SF_USER_ID:user,QUO_RECEIPT_SF_CLIENT_ID:'fixture',QUO_RECEIPT_SF_CLIENT_SECRET:'fixture'},
    async(url,options)=>{
      requests.push({url,options});
      if(url.endsWith('/token')) return Response.json({access_token:'fixture',instance_url:'https://veteranpcs.my.salesforce.com',
        id:'https://login.salesforce.com/id/00D4x000003yaV2EAI/'+user});
      return new Response(null,{status:204});
    });
  await forward('ACexample');
  assert.equal(requests.length,2);
  assert.deepEqual(JSON.parse(requests[1].options.body),{messageId:'ACexample'});
  assert.equal(requests[1].url,'https://veteranpcs.my.salesforce.com/services/apexrest/vpcs/quo/receipt');
});

function redisFixture() {
  const states = new Map();
  return {
    states,
    async set(key, value, options) {
      assert.deepEqual(options, { nx: true, ex: 60 });
      if (states.has(key)) return null;
      states.set(key, value);
      return 'OK';
    },
    async get(key) { return states.get(key); },
    async eval(_script, [key], [lease, action]) {
      if (states.get(key) !== lease) return 0;
      if (action === 'done') states.set(key, 'done');
      else states.delete(key);
      return 1;
    },
  };
}

test('an in-flight duplicate retries, a failure remains recoverable and a completed delivery is idempotent',async()=>{
  let release;
  let calls=0;
  const waiting=new Promise(resolve=>{ release=resolve; });
  const process=oncePerDelivery(redisFixture(),async()=>{
    calls++;
    if(calls===1) { await waiting; throw new Error('test forwarding failure'); }
  });
  const first=process('ACexample','delivery');
  await assert.rejects(process('ACexample','delivery'), /already in flight/);
  release();
  await assert.rejects(first,/forwarding failure/);
  await process('ACexample','delivery');
  await process('ACexample','delivery');
  assert.equal(calls,2);
});

test('the web route reads signed bytes and bounds streams without a length header', async () => {
  const body = payload();
  const init = { method: 'POST', body, headers: headers(body, Math.floor(Date.now() / 1000)) };
  let forwarded;
  const request = new Request('https://example.test/receipt', init);
  assert.equal(await handleReceiptRequest(request, config, id => { forwarded = id; }), 204);
  assert.equal(forwarded, 'ACexample');

  for (const options of [
    { method: 'POST', body: Buffer.alloc(65537) },
    { method: 'POST', headers: { 'content-length': '65537' } }
  ]) {
    const oversized = new Request('https://example.test/receipt', options);
    assert.equal(await handleReceiptRequest(oversized, config, () => assert.fail()), 413);
  }
});

test('a stale lease owner cannot release or complete a newer delivery', async () => {
  const redis = redisFixture();
  const key = 'vpcs:quo:receipt:v1:delivery';
  const forward = oncePerDelivery(redis, async () => { redis.states.set(key, 'new reservation'); });
  await assert.rejects(forward('ACexample', 'delivery'), /lease expired/);
  assert.equal(redis.states.get(key), 'new reservation');
});

test('a missing receipt identity or signing scope fails closed', () => {
  assert.throws(() => receiverConfig({}), /signing key/);
  assert.throws(() => salesforceForwarder({}), /dedicated Salesforce/);
});
