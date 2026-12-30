import {test, expect, type Page, type TestInfo} from '@playwright/test';
import {interceptTelemetry, type CapturedEvent} from './helpers';
import {MOCK_AGENT_ID, MOCK_LENDER_ID} from '../lib/salesforce/partner-fixture-assets';

const article = '/blog/pcs-to-maxwell-afb-montgomery-2026-guide';
const scope = process.env.E2E_BUYER_MARKETS;
const roster = process.env.E2E_MAXWELL_ROSTER === '1';
const enhanced = scope === 'alabama' || scope === '1';
const expanded = scope === '1' && process.env.E2E_BUYER_MEASUREMENT !== '0';
type Role = 'agent'|'lender';
type Consent = 'granted'|'denied'|undefined;
test.skip(!['0','alabama','1'].includes(scope ?? '') || process.env.E2E_POSTHOG_LOCAL_CAPTURE !== '1',
  'Requires a matching isolated Maxwell browser fixture');
// Use the same synthetic desktop profile as the buyer fixture suite.
test.describe.configure({mode:'parallel'});
test.use({serviceWorkers:'block',
  userAgent:'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36',
});

test.beforeEach(async ({page, baseURL})=>{
  if (!baseURL || new URL(baseURL).hostname !== '127.0.0.1' || process.env.E2E_LEAD_DRY_RUN !== '1') {
    throw Error('Use the dry-run mock fixture on IPv4 loopback');
  }
  const origin = new URL(baseURL).origin;
  await page.context().route('**/*', route => {
    const request = route.request();
    return new URL(request.url()).origin === origin && ['GET','HEAD'].includes(request.method())
      ? route.continue() : route.abort();
  });
  await page.context().routeWebSocket('**/*', socket => {
    const url = new URL(socket.url());
    if (url.origin === origin.replace('http:', 'ws:') && url.pathname.startsWith('/_next/')) {
      socket.connectToServer();
    } else {
      void socket.close();
    }
  });
});

async function start(page: Page, consent: Consent = expanded ? 'granted' : undefined) {
  if (consent) await page.addInitScript(choice => {
    window.vpcsAnalyticsConsent = choice;
  }, consent);
  const capture = await interceptTelemetry(page);
  await page.goto(article);
  await expect(page.locator('#buyer-help')).toHaveCount(enhanced ? 1 : 0);
  if (consent !== 'denied') await expect.poll(() => capture.events.filter(e => e.event === 'article_view_ready').length).toBe(1);
  return capture;
}
async function openDirectory(page: Page, role: Role, panel: boolean) {
  const host = panel ? '#buyer-help' : '[data-article-body]';
  await page.locator(host+' a[href="/alabama#'+role+'s"]').first().click();
  await expect(page.locator('#'+role+'s')).toBeInViewport();
  await expect(page.locator('[data-directory-journey]')).toHaveCount(enhanced ? 1 : 0);
}
function contact(page: Page, role: Role, named: boolean, panel: boolean) {
  return page.locator(named ? '[data-journey-id="state_'+role+'_card_contact"][data-journey-position="card_button"]'
    : panel ? '[data-journey-id="directory_'+role+'_match"]' : '[data-journey-id="state_page_'+role+'_cta"]').first();
}
async function form(page: Page, role: Role, named: boolean) {
  await expect(page).toHaveURL(url => url.pathname === '/contact-'+role && url.searchParams.get('form') === role
    && url.searchParams.get('state') === 'alabama' && url.searchParams.get('id') ===
      (named ? role === 'agent' ? MOCK_AGENT_ID : MOCK_LENDER_ID : null));
  await expect(page.locator('form h1').first()).toHaveText(named ? 'Contact Sample' : 'Contact Us');
  await expect(page.locator('form #state')).toHaveCount(0);
  await page.locator('form input[name=firstName]').fill('MaxwellTestInput');
}
async function buyerMessages(page: Page) {
  return page.evaluate(() => {
    type Message = {event?: string; buyer?: Record<string, unknown>};
    return ((window as unknown as {dataLayer?:Message[]}).dataLayer ?? [])
      .filter(m=>m.event?.startsWith('vpcs_') && m.buyer).map(m=>({event:m.event, properties:m.buyer}));
  });
}
function summary(events: CapturedEvent[]) {
  const keep = new Set(['$pathname','source_page_path','content_revision','content_slug','target_type','partner_type',
    'destination_state','state_slug','destination_path','form_id','cta_id','cta_position','measurement_version',
    'new_tab','results_available','buyer_consent','directory_id','placement','template_version']);
  const keys = new Set(['$session_id','$window_id','view_id','event_id','form_instance_id','cta_instance_id','professional_key']);
  const tokens = new Map<unknown, string>();
  const redact = (props: Record<string,unknown>) => {
    const out: Record<string,unknown> = {};
    for (const [key,value] of Object.entries(props)) {
      if (keep.has(key)) out[key] = value;
      if (!keys.has(key) || typeof value !== 'string' || !value) continue;
      if (!tokens.has(value)) tokens.set(value, '00000000-0000-4000-8000-'+String(tokens.size+1).padStart(12,'0'));
      out[key] = tokens.get(value);
    }
    return out;
  };
  return events.filter(r=>['$pageview','article_view_ready','cta_clicked','directory_ready','directory_section_visible',
    'form_ready','form_input_started'].includes(r.event)).map(({event,properties})=>({
    event, properties:redact(properties),
  }));
}
type Capture = Awaited<ReturnType<typeof interceptTelemetry>>;
const select = (capture: Capture, name: string) => capture.events.filter(r=>r.event === name);
async function verify(page: Page, info: TestInfo, capture: Capture, role: Role, named: boolean,
                      clicks: string[], direct = false) {
  const {events,decodeFailures}=capture;
  await expect.poll(()=>select(capture,'form_input_started').length).toBe(1);
  expect(decodeFailures).toEqual([]);
  const target = {partner_type:role, target_type:named?'named_contact':'contact', destination_state:'alabama'};
  const route = '/contact-'+role;
  const entries = select(capture,'$pageview');
  expect(entries.map(row=>row.properties.$pathname)).toEqual(direct ? [article,route] : [article,'/alabama',route]);
  const entry = entries[0]?.properties;
  expect(entry?.$session_id).toBeTruthy();
  expect(entry?.$window_id).toBeTruthy();
  const selected = select(capture,'cta_clicked');
  expect(selected.map(row=>row.properties.cta_id)).toEqual(clicks);
  for (const {properties} of selected) {
    const browse=properties.cta_id==='blog_mdx_directory' || properties.cta_id==='buyer_directory_'+role;
    expect(properties).toMatchObject({
      new_tab:false, destination_state:'alabama',
      destination_path:browse ? '/alabama' : route,
    });
    if (properties.target_type === 'named_contact') expect(properties.professional_key).toBeTruthy();
    if (!browse) expect(properties).toMatchObject(target);
  }
  for(const name of ['form_ready','form_input_started']) {
    const rows=select(capture,name);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.properties).toMatchObject({...target, form_id:'contact_'+role,source_page_path:route});
    expect(rows[0]?.properties).not.toHaveProperty('professional_key');
    expect(rows[0]?.properties).not.toHaveProperty('partner_salesforce_id');
  }
  for (const {properties:p} of events.filter(e=>['article_view_ready','cta_clicked','directory_ready','form_ready','form_input_started'].includes(e.event))) {
    const view=entries.find(e=>e.properties.$pathname===p.source_page_path)?.properties.view_id;
    expect(view).toBeTruthy();
    expect(p).toMatchObject({view_id:view,$session_id:entry?.$session_id,$window_id:entry?.$window_id});
  }
  const secondary=await buyerMessages(page);
  expect(JSON.stringify(secondary)).not.toMatch(/MaxwellTestInput|Sample|00100000000000[12]|[?]|&fn=|&id=|visitor_id|instance_id|professional_key/);
  expect(JSON.stringify(events.filter(e=>e.event.startsWith('form_')))).not.toMatch(/MaxwellTestInput|00100000000000[12]|[?]form=|&fn=|&id=/);
  if (expanded) {
    for (const name of ['form_ready','form_input_started']) {
      const forms=secondary.filter(x=>x.event==='vpcs_'+name);
      expect(forms).toHaveLength(1);
      expect(forms[0]?.properties).toMatchObject({...target,state_slug:'alabama',source_page_path:route});
    }
    expect(secondary.filter(x=>x.event==='vpcs_cta_clicked')).toHaveLength(clicks.length);
  } else expect(secondary).toEqual([]);
  await info.attach('referral', {body:JSON.stringify({posthog:summary(events),gtm:secondary},null,2),contentType:'application/json'});
}

for (const role of ['agent','lender'] as const) {
  for (const named of [false,true]) {
    if (named && !roster) continue;
    for (const panel of enhanced ? [false,true] : [false]) {
      test('Maxwell '+(panel?'panel':'inline')+' to '+role+(named?' named':' general'), async ({page},info)=>{
        const capture=await start(page);
        await openDirectory(page,role,panel);
        await expect.poll(()=>select(capture,'directory_ready').length).toBe(2);
        expect(select(capture,'directory_ready').find(e=>e.properties.partner_type===role)?.properties.results_available).toBe(roster);
        if (!roster) await expect(page.locator('[data-journey-id="state_'+role+'_card_contact"]')).toHaveCount(0);
        if (expanded) await expect.poll(()=>select(capture,'directory_section_visible').some(e=>e.properties.partner_type===role)).toBe(true);
        await contact(page,role,named,panel).click();
        await form(page,role,named);
        const clicks = panel ? (expanded ? ['buyer_directory_'+role] : []) : ['blog_mdx_directory'];
        if (named) clicks.push('state_'+role+'_card_contact');
        else if (!panel) clicks.push('state_page_'+role+'_cta');
        else if (expanded) clicks.push('directory_'+role+'_match');
        await verify(page,info,capture,role,named,clicks);
      });
    }
  }
}
test('Maxwell direct agent shortcut', async ({page},info)=>{
  const capture=await start(page);
  await page.locator('[data-journey-id="blog_final_contact"]').click();
  await form(page,'agent',false);
  await verify(page,info,capture,'agent',false,['blog_final_contact'],true);
});
test('Maxwell switches from agent to a general lender match', async ({page},info)=>{
  const capture=await start(page);
  await openDirectory(page,'agent',false);
  await expect.poll(()=>select(capture,'directory_ready').length).toBe(2);
  await contact(page,'lender',false,false).click();
  await form(page,'lender',false);
  await verify(page,info,capture,'lender',false,['blog_mdx_directory','state_page_lender_cta']);
});
test('Maxwell remains usable with consent denied', async ({page})=>{
  const capture=await start(page,'denied');
  await openDirectory(page,'agent',enhanced);
  await contact(page,'agent',false,enhanced).click();
  await form(page,'agent',false);
  await expect(page.locator('input[name=firstName]')).toHaveValue('MaxwellTestInput');
  expect(capture.decodeFailures).toEqual([]);
  expect(capture.events).toEqual([]);
  expect(await buyerMessages(page)).toEqual([]);
});

test('Maxwell middle click is a separate tab, not a same-tab referral', async ({page},info)=>{
  const capture=await start(page);
  const [directory]=await Promise.all([
    page.context().waitForEvent('page'),
    page.locator('[data-article-body] a[href="/alabama#agents"]').first().click({button:'middle'}),
  ]);
  try {
    await expect(directory.locator('#agents')).toBeInViewport();
    await expect.poll(()=>select(capture,'cta_clicked').length).toBe(1);
    expect(select(capture,'cta_clicked')[0]?.properties).toMatchObject({
      new_tab:true, cta_id:'blog_mdx_directory', partner_type:'agent', destination_state:'alabama',
    });
    await expect(page).toHaveURL(url=>url.pathname===article);
    const secondary=await buyerMessages(page);
    if (expanded) expect(secondary.filter(row=>row.event==='vpcs_cta_clicked').map(row=>row.properties?.new_tab)).toEqual([1]);
    else expect(secondary).toEqual([]);
    await info.attach('referral',{body:JSON.stringify({posthog:summary(capture.events),gtm:secondary}),contentType:'application/json'});
  } finally { await directory.close(); }
});
