// Loaded only by the isolated callback rehearsal. All network connections stay on loopback.
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');

const dir = process.env.RECEIPT_FIXTURE_DIR;
const originalConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const target = Array.isArray(args[0]) ? args[0][0] : args[0];
  const host = typeof target === 'object' ? target.host : args[1];
  if (host !== '127.0.0.1' && host !== '::1') throw Error('Fixture refuses external connections.');
  return originalConnect.apply(this, args);
};

const sf = 'https://veteranpcs.my.salesforce.com';
const redis = 'https://receipt-fixture.invalid';
const deny = () => { throw Error('Unexpected fixture request'); };
function command(args) {
  if (!['SET', 'GET', 'EVAL'].includes(String(args[0]).toUpperCase())) deny();
  const raw = execFileSync('redis-cli', ['-s', path.join(dir, 'redis.sock'), '--json', ...args.map(String)], { encoding: 'utf8' });
  const result = JSON.parse(raw);
  return { result: typeof result === 'string' && result !== 'OK' ? Buffer.from(result).toString('base64') : result };
}

globalThis.fetch = async (source, options = {}) => {
  const request = new Request(source, options);
  const url = new URL(request.url);
  if (request.method !== 'POST') return deny();
  if (url.origin === redis) {
    const data = await request.json();
    if (url.pathname === '/pipeline') return Response.json(data.map(command));
    if (url.pathname === '/') return Response.json(command(data));
    return deny();
  }
  if (url.origin !== sf) return deny();
  if (url.pathname === '/services/oauth2/token') {
    return Response.json({ access_token: 'fixture', instance_url: sf,
      id: sf + '/id/00D4x000003yaV2EAI/005000000000001AAA' });
  }
  if (url.pathname !== '/services/apexrest/vpcs/quo/receipt' || request.headers.get('authorization') !== 'Bearer fixture') return deny();
  const body = await request.json();
  if (Object.keys(body).length !== 1 || !/^ACfixture[A-Za-z]+$/.test(body.messageId)) return deny();
  fs.appendFileSync(path.join(dir, 'forwards'), body.messageId + '\n');
  if (body.messageId === 'ACfixturePaused') {
    while (fs.existsSync(path.join(dir, 'pause'))) await delay(20);
  }
  if (body.messageId === 'ACfixtureRetry' && fs.existsSync(path.join(dir, 'fail'))) return new Response(null, { status: 503 });
  return new Response(null, { status: 204 });
};
