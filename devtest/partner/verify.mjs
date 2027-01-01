// Run from the repository root. No Next route, identity provider or network.
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';
import { chromium } from 'playwright';

const here = dirname(fileURLToPath(import.meta.url));
function bundle(source, server = false) {
  return buildSync({
    stdin: { contents: source, loader: 'tsx', resolveDir: here },
    bundle: true, write: false, outdir: 'memory', jsx: 'automatic', minify: true,
    define: { 'process.env.NODE_ENV': '"production"' },
    ...(server ? { platform: 'node', format: 'esm', conditions: ['react-server'] } : {}),
  }).outputFiles;
}
const [backend] = bundle("export * from './offlineBoulder'; export * from './offlineRoute'; export * from './reminders';", true);
const { offlineBoulder, demo, endpoint, offlineRoute, simulateReminder, applyProgressUpdate } =
  await import('data:text/javascript;base64,' + Buffer.from(backend.contents).toString('base64'));
const client = bundle(`
  import { createRoot } from 'react-dom/client';
  import { PartnerView } from './PartnerView';
  const send = async command => {
    const response = await fetch('/referral', command ? {
      method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(command)
    } : {cache:'no-store'});
    return response.json();
  };
  const port = { summary:()=>send(), submit:send };
  createRoot(document.getElementById('app')).render(<PartnerView port={port}/>);
`);
const script = client.find(file => file.path.endsWith('.js')).text;
const styles = client.find(file => file.path.endsWith('.css')).text;
assert.doesNotMatch(script, /alex@example\.test|fictional-agent-user|fictional-boulder-referral/);
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>body{margin:0}${styles}</style></head><body><div id="app"></div>
<script>${script}</script></body></html>`;
const browser = await chromium.launch({headless:true, args:[
  '--disable-background-networking','--disable-sync','--no-first-run','--host-resolver-rules=MAP * ~NOTFOUND',
]});
try {
  for (const width of [1280, 375]) {
    const context = await browser.newContext({viewport:{width,height:840},serviceWorkers:'block',offline:true});
    const page = await context.newPage();
    page.setDefaultTimeout(4000);
    const errors = [], methods = [];
    const screenshot = async name => {
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
      if (process.argv[2]) await page.screenshot({path:join(process.argv[2], name + width + '.png'),fullPage:true});
    };
    page.on('pageerror',error => errors.push(error.message));
    let actor = null, agents = [demo.partner], at = '2027-01-04T20:30:00.000Z';
    const app = offlineBoulder({
      principal:()=>actor, now:()=>at, businessDate:()=> '2027-01-04',
      assignment:id=>id === demo.deal ? {deal:id,agents,active:true,open:true,service:'agent',revision:1} : null,
    });
    let handler = offlineRoute(app.session());
    const start = new URL('/',endpoint).href;
    await context.route('**/*', async route => {
      const request = route.request();
      if (request.url() === start && request.method() === 'GET') {
        return route.fulfill({contentType:'text/html',body:html});
      }
      if (request.url() !== endpoint) {
        errors.push('Unexpected browser request');
        return route.abort();
      }
      const method = request.method();
      methods.push(method);
      // The offline interceptor runs before Chromium adds Fetch Metadata.
      // Model the missing transport header only for this exact page and endpoint.
      const headers = await request.allHeaders();
      if (request.frame() === page.mainFrame() && request.frame().url() === start) {
        headers['sec-fetch-site'] ??= 'same-origin';
      }
      const res = await handler(new Request(endpoint, {method, headers, body: request.postData()}));
      const body = await res.text();
      if (method === 'GET' && /Alex Example|customer|example\.test/.test(body)) errors.push('Detail in GET');
      return route.fulfill({status:res.status, headers:Object.fromEntries(res.headers), body});
    });
    await page.goto(start);
    await page.getByRole('alert').waitFor();
    assert.equal(await page.getByRole('button').count(),0);
    actor = {subject:demo.subject,session:'fictional-session',expiresAt:'2027-01-04T23:00:00.000Z'};
    handler = offlineRoute(app.session());
    await page.reload();
    const view = page.getByRole('button',{name:'View Lead'});
    await view.waitFor();
    assert.equal(app.observe().events.length,0);
    assert.equal(app.observe().due,'2027-01-04T21:15:00.000Z');
    assert.equal(await page.getByText('Alex Example').count(),0);
    // Re-evaluate this specific reminder against the actual view and update.
    // The clock and handoff are fictional. Never schedule or transmit.
    const unviewed = {kind:'unviewed', revision:app.observe().version, dueAt:app.observe().due,
      count:0, suspended:false, nextContact:null};
    const inspect = state => simulateReminder(state, {
      at:state.dueAt,currentRevision:app.observe().version,role:'agent',assignmentEligible:true,
      confirmed:true,viewed:Boolean(app.observe().viewedAt),held:false,closed:false,superseded:false,
      adminCleared:false,handoff:'proposed',
    }).action;
    assert.equal(inspect(unviewed),'unviewed');
    await screenshot('summary');
    await view.click();
    await page.getByText('Alex Example').waitFor();
    assert.equal(app.observe().due,null);
    assert.equal(app.observe().progressDue,'2027-01-05T15:00:00.000Z');
    assert.equal(inspect(unviewed),'hold');
    const first = {...unviewed,kind:'progress',revision:app.observe().version,dueAt:app.observe().progressDue};
    assert.equal(inspect(first),'progress');
    at = '2027-01-04T20:50:00.000Z';
    await page.getByLabel('Progress status').selectOption('Attempted');
    assert.equal(await page.getByLabel('Next contact date').inputValue(),'2027-01-07');
    assert.equal(await page.getByLabel('Next contact date').isEditable(),false);
    const save = page.getByRole('button',{name:'Save progress'});
    await save.click();
    await page.getByText('Progress saved.').waitFor();
    assert.equal(inspect(first),'hold');
    const next = applyProgressUpdate(first,app.observe().progress.nextContact,app.observe().version);
    assert.equal(next.nextContact,'2027-01-07');
    assert.equal(next.count,0);
    assert.equal(next.revision,3);
    assert.equal(inspect({...next, dueAt:'2027-01-07T15:00:00.000Z'}),'progress');
    assert.equal(next.dueAt,null);
    await screenshot('updated');
    await page.reload();
    await view.click();
    await page.getByText('2027-01-07').waitFor();
    const after = app.observe();
    assert.deepEqual(after.events.map(e => [e.action,e.actor,e.deal]),[
      ['view',demo.subject,demo.deal], ['progress',demo.subject,demo.deal],
    ]);
    assert.equal(after.progressDue,null);
    assert.equal(after.progress.nextContact,'2027-01-07');
    assert.equal(after.progress.status,'Attempted');
    agents = ['another-fictional-agent'];
    await page.getByLabel('Progress status').selectOption('Meeting scheduled');
    await page.getByLabel('Next contact date').fill('2027-01-11');
    await save.click();
    await page.getByRole('alert').waitFor();
    assert.equal(await page.getByText('Alex Example').count(),0);
    assert.deepEqual(app.observe(),after);
    assert.deepEqual(methods,['GET','GET','POST','POST','GET','POST','POST']);
    assert.deepEqual(errors,[]);
    console.log(width, 'signed-out hold, summary, explicit view, progress, reopen and reassignment all passed');
    await context.close();
  }
} finally { await browser.close(); }
