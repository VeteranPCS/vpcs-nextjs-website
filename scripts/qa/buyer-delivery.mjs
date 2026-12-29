// Synthetic browser fixture. Never import into the website or use a real browser profile.
// By default, all requests stay offline. --send-qa enables the reviewed test destinations.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from '@playwright/test';
import { names, responses, qa, fields } from './buyer-container.mjs';

const dry = process.argv[2] === '--inspect-qa';
const online = process.argv[2] === '--send-qa' || dry;
assert.equal(process.argv.length, online ? 3 : 2);
assert.deepEqual([qa.origin, qa.publicId, qa.measurement, qa.property],
  ['https://127.0.0.1:3443', 'GTM-MLHWPVFS', 'G-7QMLBLG2LT', '571940804']);
const guide = '/blog/pcs-to-maxwell-afb-montgomery-2026-guide';
const finder = '/blog/military-bases-near-me-how-to-find-bases-by-state';
const expected = ['page_view', ...names, ...responses];
const paths = [guide, finder, '/alabama', '/contact-agent', '/contact-lender',
  '/va-loan-calculator', '/bah-calculator', '/pcs-resources'];
const { outputFiles } = await build({
  stdin: { contents: [
    "export { sendBuyerEvent } from './lib/analytics/buyer-gtm';",
    "export { trackContactResponse } from './lib/analytics/contact-success';",
    "export { beginBuyerVisit } from './lib/analytics/visitor';",
  ].join('\n'), resolveDir: process.cwd() },
  bundle:true, write:false, platform:'browser', format:'iife', globalName:'buyerQA',
  define:Object.fromEntries(Object.entries({
    NEXT_PUBLIC_BUYER_IDENTITY_ROLLOUT:'sitewide', NEXT_PUBLIC_BUYER_MEASUREMENT_ENABLED:'1',
    NEXT_PUBLIC_BUYER_MARKETS:'all', NEXT_PUBLIC_VPCS_ANALYTICS_ENABLED:'1',
    NEXT_PUBLIC_POSTHOG_ENABLE_LOCAL_CAPTURE:'1', NODE_ENV:'test',
  }).map(([k,v])=>['process.env.'+k, JSON.stringify(v)])),
  // Neither an SDK nor a project key is needed to verify loss of the primary.
  plugins:[{name:'missing-primary',setup(b) {
    b.onResolve({filter:/^posthog-js$/},()=>({path:'unavailable',namespace:'qa'}));
    b.onLoad({filter:/.*/,namespace:'qa'},()=>({contents:'export default {}'}));
  }}],
});
const browser = await chromium.launch();
const observed = [], blocked = [], scripts = [], diagnostics = [];
const rows = new Map();
const reports = new Map();
const google = 'https://www.googletagmanager.com';
const safePage = new Set(paths.map(path=>qa.origin+path));
const allowed = new Set([...fields, 'state', 'debug_mode']);
function decode(request) {
  const url = new URL(request.url());
  assert.ok(['https://www.google-analytics.com','https://region1.google-analytics.com'].includes(url.origin));
  assert.equal(url.pathname,'/g/collect');
  return (request.postData() || '').trim().split(/\r?\n/).map(line=>{
    // GA4 batches share URL defaults. Per-line fields override those values.
    const params = new URLSearchParams(url.search);
    for (const [key,value] of new URLSearchParams(line)) {
      if (['tid','en'].includes(key)) assert.ok(!params.has(key));
      params.set(key,value);
    }
    assert.deepEqual(params.getAll('tid'),[qa.measurement]);
    const name = params.get('en');
    assert.ok(expected.includes(name));
    assert.equal(params.getAll('en').length,1);
    const contract = rows.get(name) ?? {};
    const expectedPath = name==='page_view' ? guide : contract.source_page_path ?? '/contact-'+contract.partner_type;
    assert.ok(safePage.has(params.get('dl')));
    assert.equal(params.get('dl'),qa.origin+expectedPath);
    const debug = params.get('_dbg')==='1'||['true','1'].includes(params.get('ep.debug_mode'))||params.get('epn.debug_mode')==='1';
    assert.ok(debug);
    assert.ok(!params.get('dr') || params.get('dr')===qa.origin+'/');
    const payload = {};
    for(const [key,value] of params) {
      assert.ok(!/canary|@|G-G98TNDRRM0|GTM-TNWKSN77|[?#]/i.test(value));
      assert.ok(!/^(uid|up\.|upn\.|em$|user_data)/.test(key));
      if (!/^epn?\./.test(key)) continue;
      const field = key.slice(key.indexOf('.')+1);
      assert.ok(allowed.has(field));
      if (field!=='debug_mode') payload[field]=value;
    }
    assert.deepEqual(payload, Object.fromEntries(Object.entries(contract).map(([k,v])=>[k,String(v)])));
    return {name, path:expectedPath, fields:Object.keys(payload).sort(), debug};
  });
}
try {
  // Match the site's synthetic Chromium journey profile. Reconcile against
  // DebugView and Realtime independently of browser transport success.
  const context = await browser.newContext({serviceWorkers:'block',
    userAgent:'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36'});
  const page = await context.newPage();
  await context.route('**/*', async route=>{
    const req = route.request(), url = new URL(req.url());
    if (req.isNavigationRequest() && url.href===qa.origin+guide) {
      return route.fulfill({contentType:'text/html',headers:{'X-Robots-Tag':'noindex, nofollow','Referrer-Policy':'no-referrer'},
        body:'<!doctype html><title>VeteranPCS QA</title><body>Isolated buyer test</body>'});
    }
    const id = url.searchParams.get('id');
    if (online && url.origin===google && req.resourceType()==='script' &&
      ((url.pathname==='/gtm.js' && id===qa.publicId) ||
       (['/gtag/js','/gtag/destination'].includes(url.pathname) && id===qa.measurement)) &&
      url.searchParams.getAll('id').length===1) {
      scripts.push(url.pathname);
      return route.continue();
    }
    if (online && url.pathname==='/g/collect') {
      if (dry) {
        const summarize = params => {
          const location = params.get('dl');
          return {
            name:expected.includes(params.get('en'))?params.get('en'):'other',
            path:safePage.has(location)?location.slice(qa.origin.length):location===null?'inherited':
              location.split(/[?#]/)[0].replace(/[^a-zA-Z{}._/:0-9 -]/g,'*').slice(0,90),
            test:params.get('tid')===qa.measurement,debug:params.has('_dbg'),
            keys:[...params.keys()].filter(k=>['dl','dr','en','tid','_dbg','_s','ep.debug_mode'].includes(k)),
          };
        };
        diagnostics.push({host:url.hostname,base:summarize(url.searchParams),
          body:(req.postData()||'').trim().split(/\r?\n/).filter(Boolean).map(s=>summarize(new URLSearchParams(s)))});
      }
      try {
        const events=decode(req);
        for (const event of events) {
          assert.ok(!observed.some(row=>row.name===event.name));
          observed.push(event);
        }
        reports.set(req,events);
        if (dry) return route.fulfill({status:204});
        const result = await route.fetch({maxRedirects:0,maxRetries:0});
        for (const row of events) row.status=result.status();
        return route.fulfill({response:result});
      } catch (error) {
        // Never log URLs, headers, cookie values or provider identifiers.
        blocked.push({reason:'payload',line:error.stack?.split('\n').find(s=>s.includes('buyer-delivery.mjs:'))?.split('mjs:').pop(),
          event:expected.includes(url.searchParams.get('en'))?url.searchParams.get('en'):'batch'});
        return dry ? route.fulfill({status:204}) : route.abort();
      }
    }
    blocked.push({reason:'destination',host:url.hostname,type:req.resourceType()});
    return route.abort();
  });
  page.on('response',res=>{ for(const row of reports.get(res.request()) ?? []) row.status=res.status(); });
  await page.goto(qa.origin+guide);
  await page.addScriptTag({content:outputFiles[0].text});
  const messages = await page.evaluate(({names,guide,finder})=>{
    const layer = window.dataLayer=[];
    const probe = () => buyerQA.sendBuyerEvent('cta_clicked',{measurement_version:2,state_slug:'alabama'});
    probe();
    window.vpcsAnalyticsConsent='denied';
    probe();
    if (layer.length) throw Error('Pre-grant event');
    window.vpcsAnalyticsConsent='granted';
    if (!buyerQA.beginBuyerVisit()) throw Error('No synthetic identity');
    for(const name of names) {
      const action=name.slice(5);
      const path = action.startsWith('form_')?'/contact-agent'
        : action.startsWith('directory_')?'/alabama'
        : /^(map_|installation_)/.test(action)?finder
        : action==='bah_calculator_used'?'/bah-calculator'
        : action.startsWith('va_')?'/va-loan-calculator'
        : /^(moving_bonus|calculator_)/.test(action)?'/pcs-resources':guide;
      history.replaceState(null,'',path);
      const data={source_page_path:path,measurement_version:2,event_id:'canary-'+name,
        state_slug:'alabama',email:'canary',submission_id:'canary',amount:123456,
        ...(action==='article_engagement'?{active_seconds:15,max_depth_percent:40,end_visible:false}:{}),
        ...(action==='article_link_clicked'?{destination_path:'/alabama?test=canary',new_tab:false}:{}),
        ...(action.startsWith('cta_')?{partner_type:'agent',target_type:'named_contact',destination_state:'alabama',cta_position:'buyer_paths'}:{}),
        ...(action.startsWith('resource_')?{resource_type:'table',placement:'mdx_body'}:{}),
        ...(action==='installation_selected'?{action:'select',installation_id:'maxwell-afb',surface:'finder'}:{}),
        ...(action.startsWith('directory_')?{results_available:true,partner_type:'agent'}:{}),
        ...(action.startsWith('form_')?{partner_type:'agent'}:{}),
        ...(action==='form_attempt_status'?{outcome:'dispatched'}:{}),
        ...(action==='form_submission_failed'?{failure_stage:'server_submission'}:{}),
        ...(action==='form_validation_failed'?{failure_stage:'client_validation'}:{}),
      };
      buyerQA.sendBuyerEvent(action,data);
      buyerQA.sendBuyerEvent(action,data);
    }
    for (const role of ['agent','lender']) {
      history.replaceState(null,'','/contact-'+role);
      for(let i=0;i<2;i++) buyerQA.trackContactResponse(role,null,'canary-'+role,'AL');
    }
    history.replaceState(null,'',guide);
    window.vpcsAnalyticsConsent='denied';
    probe();
    window.dataLayer=[];
    return layer;
  },{names,guide,finder});
  assert.deepEqual(messages.map(m=>m.event),[...names,...responses]);
  for (const {event,buyer,...values} of messages) {
    if (buyer) assert.equal(values._clear, true, 'GTM must replace the previous buyer payload');
    assert.doesNotMatch(JSON.stringify(buyer??values),/canary|123456|[?#]/);
    rows.set(event,buyer??values);
  }
  if(online) {
    await page.evaluate(()=>{
      window.vpcsAnalyticsConsent='granted';
      function gtag(){ window.dataLayer.push(arguments); }
      gtag('consent','default',{analytics_storage:'granted',ad_storage:'denied',ad_user_data:'denied',ad_personalization:'denied'});
      // Set defaults before loading GTM as well as on the Google tag. The
      // approved QA trigger owns the first view, including on a cold load.
      gtag('set',{debug_mode:true, send_page_view:false, allow_google_signals:false, allow_ad_personalization_signals:false,
        cookie_expires:7776000, page_referrer:location.origin+'/'});
      window.dataLayer.push({'gtm.start':Date.now(),event:'gtm.js',qa_permission:'denied'});
    });
    await page.addScriptTag({url:google+'/gtm.js?id='+qa.publicId});
    await page.evaluate(()=>{
      window.dataLayer.push({event:'vpcs_qa_start'});
      window.dataLayer.push({event:'vpcs_qa_page'});
    });
    await page.waitForTimeout(500);
    assert.deepEqual(scripts,['/gtm.js']);
    await page.evaluate(()=>window.dataLayer.push({event:'vpcs_qa_start',qa_permission:'granted'}));
    await page.waitForTimeout(2500);
    await page.evaluate(()=>window.dataLayer.push({event:'vpcs_qa_page'}));
    for (const m of messages) {
      await page.evaluate(message=>{
        history.replaceState(null,'',message.buyer?.source_page_path ?? '/contact-'+message.partner_type);
        window.dataLayer.push(message);
      },m);
      await page.waitForTimeout(180);
    }
    await page.evaluate(()=>{
      window.dataLayer.push({qa_permission:'denied',event:'vpcs_qa_page'});
    });
    // Google sends batches on its own timer. Wait for the last response too,
    // including when a slow endpoint has received the hit but has yet to reply.
    const until=Date.now()+30_000;
    while (Date.now()<until && !blocked.length &&
      (observed.length!==expected.length || observed.some(row=>!row.status))) {
      await page.waitForTimeout(250);
    }
    await page.waitForTimeout(1500);
  }
  console.log(JSON.stringify({mode:dry?'intercepted':online?'QA':'offline',at:new Date().toISOString(),browser:browser.version(),
    messages:messages.map(m=>m.event),scripts,observed,blocked,diagnostics},null,2));
  assert.equal(blocked.length,0);
  if(online){
    assert.deepEqual(observed.map(m=>m.name).sort(),[...expected].sort());
    assert.ok(observed.every(m=>m.status>=200 && m.status<300));
  }
} finally { await browser.close(); }
