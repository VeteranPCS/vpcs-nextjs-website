import markets from '../lib/blog/referral-markets.json';
import {test, expect, type Page, type TestInfo} from '@playwright/test';
import {interceptTelemetry, type CapturedEvent} from './helpers';
import {MOCK_AGENT_ID, MOCK_LENDER_ID} from '../lib/salesforce/partner-fixture-assets';

const article = '/blog/pcs-to-maxwell-afb-montgomery-2026-guide';
const scope = process.env.E2E_BUYER_MARKETS;
const roster = process.env.E2E_MAXWELL_ROSTER === '1';
const available = (state: string, role: string) => roster || (state === 'florida' && role === 'lender');
const regional = scope === Object.keys(markets).join(',');
const enhanced = regional || scope === 'alabama' || scope === '1';
const expanded = scope === '1' && process.env.E2E_BUYER_MEASUREMENT !== '0';
type Role = 'agent'|'lender';
type Consent = 'granted'|'denied'|undefined;
test.skip((!regional && !['0','alabama','1'].includes(scope ?? '')) || process.env.E2E_POSTHOG_LOCAL_CAPTURE !== '1',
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

async function start(page: Page, consent: Consent = expanded ? 'granted' : undefined, entry = article) {
  if (consent) await page.addInitScript(choice => {
    window.vpcsAnalyticsConsent = choice;
  }, consent);
  const capture = await interceptTelemetry(page);
  await page.goto(entry);
  await expect(page.locator('#buyer-help')).toHaveCount(enhanced ? 1 : 0);
  if (regional && consent !== 'denied' && entry !== article) {
    await page.waitForFunction(() => (window as unknown as {dataLayer?: {maxwell?: {action: string}}[]})
      .dataLayer?.some(m => m.maxwell?.action === 'article_view_ready'));
  } else if (consent !== 'denied') await expect.poll(() => capture.events.filter(e => e.event === 'article_view_ready').length).toBe(1);
  return capture;
}
async function openDirectory(page: Page, role: Role, panel: boolean, state = 'alabama') {
  const host = panel ? '#buyer-help' : '[data-article-body]';
  await page.locator(host+' a[href="/'+state+'#'+role+'s"]').first().click();
  await expect(page.locator('#'+role+'s')).toBeInViewport();
  await expect(page.locator('[data-directory-journey]')).toHaveCount(enhanced ? 1 : 0);
  if (enhanced) {
    const nav = page.locator('[data-journey-id^="directory_jump_"]');
    expect(await nav.evaluateAll(links => links.map(link => link.getAttribute('href')))).toEqual(['#lenders', '#agents']);
    const headings = page.locator('[data-directory-section]');
    expect(await headings.evaluateAll(items => items.map(item => item.id))).toEqual(['lenders', 'agents']);
    expect(await headings.evaluateAll(([first, second]) =>
      !!first && !!second && first.getBoundingClientRect().bottom <= second.getBoundingClientRect().top)).toBe(true);
  }
}
function contact(page: Page, role: Role, named: boolean, panel: boolean) {
  return page.locator(named ? '[data-journey-id="state_'+role+'_card_contact"][data-journey-position="card_button"]'
    : panel ? '[data-journey-id="directory_'+role+'_match"]' : '[data-journey-id="state_page_'+role+'_cta"]').first();
}
async function form(page: Page, role: Role, named: boolean, state = 'alabama') {
  await expect(page).toHaveURL(url => url.pathname === '/contact-'+role && url.searchParams.get('form') === role
    && url.searchParams.get('state') === state && url.searchParams.get('id') ===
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
async function referralMessages(page: Page) {
  return page.evaluate(() => {
    type Message = {event?: string; maxwell?: Record<string, unknown>};
    const layer = (window as unknown as {dataLayer?: Message[]}).dataLayer ?? [];
    return {
      messages: layer.filter(m => m.event === 'vpcs_maxwell_referral' || m.maxwell),
      footer: layer.filter(m => m.event === 'blog_to_state_cta_click'),
    };
  });
}

// Compare the entire queued envelope. Extra fields (including IDs or form
// values), duplicate messages and data carried over from a prior step fail.
function expectedReferral(entry = article, state = 'alabama', subject = state, panel = false) {
  const step = (action: string, path: string, fields = {}) => ({
    event: 'vpcs_maxwell_referral', _clear: true,
    maxwell: {schema:'maxwell_v1', action, source_page_path:path, blog_slug:entry.slice(6), state_slug:state, ...fields},
  });
  return {
    ready: step('article_view_ready', entry, {state_slug:subject}),
    browse: (role: Role, position = 'mdx_body', newTab = false) => step('cta_clicked', entry, {
      partner_type:role, target_type:'directory', destination_path:'/'+state, cta_position:position, new_tab:Number(newTab),
    }),
    directory: ['agent','lender'].map(partner_type => step('directory_ready', '/'+state, {
      partner_type, results_available:Number(available(state,partner_type)),
    })),
    choice: (role: Role, named: boolean, direct: boolean, directPosition = 'blog_final_contact') => {
      const route = '/contact-'+role;
      const selection = {partner_type:role, target_type:named ? 'named_contact' : 'contact'};
      return [
        step('cta_clicked', direct ? entry : '/'+state, {
          ...selection, destination_path:route, new_tab:0,
          cta_position:direct ? directPosition : named ? 'card_button' : panel ? role+'_heading' : 'state_cta_band',
        }),
        step('form_ready', route, selection),
        step('form_input_started', route, selection),
      ];
    },
  };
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
                      clicks: string[], {direct = false, entryPath = article, browseRole = role, state = 'alabama', subject = state}:
                      {direct?: boolean; entryPath?: string; browseRole?: Role; state?: string; subject?: string} = {}) {
  const {events,decodeFailures}=capture;
  await expect.poll(()=>select(capture,'form_input_started').length).toBe(1);
  expect(decodeFailures).toEqual([]);
  const target = {partner_type:role, target_type:named?'named_contact':'contact', destination_state:state};
  const panel = clicks[0] === 'buyer_directory_'+browseRole;
  expect(select(capture,'article_view_ready').map(r=>r.properties)).toMatchObject([
    {content_slug:entryPath.slice(6), state_slug:subject, template_version:enhanced ? 'buyers-1' : 'recovery-1'},
  ]);
  if (!direct) {
    expect(select(capture,'directory_ready').map(r => r.properties)).toMatchObject(
      ['agent','lender'].map(partner_type => ({
        partner_type, directory_id:state, state_slug:state, results_available:available(state,partner_type),
      })));
  }
  const route = '/contact-'+role;
  const entries = select(capture,'$pageview');
  expect(entries.map(row=>row.properties.$pathname)).toEqual(direct ? [entryPath,route] : [entryPath,'/'+state,route]);
  const entry = entries[0]?.properties;
  expect(entry?.$session_id).toBeTruthy();
  expect(entry?.$window_id).toBeTruthy();
  const selected = select(capture,'cta_clicked');
  expect(selected.map(row=>row.properties.cta_id)).toEqual(clicks);
  for (const {properties} of selected) {
    const browse=properties.cta_id==='blog_mdx_directory' || properties.cta_id==='buyer_directory_'+browseRole;
    expect(properties).toMatchObject({
      new_tab:false, destination_state:state,
      destination_path:browse ? '/'+state : route,
    });
    if (browse) expect(properties.partner_type).toBe(browseRole);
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
    if (!expanded) expect(p).not.toHaveProperty('buyer_consent');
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
  const {messages,footer} = await referralMessages(page);
  expect(footer).toEqual([]);
  const expected = expectedReferral(entryPath,state,subject,panel);
  if (expanded) expect(messages).toEqual([]); // Only the existing buyer stream owns these events.
  else if (direct) {
    const position = clicks[0] === 'blog_author_fallback_contact' ? 'author_card' : 'blog_final_contact';
    expect(messages).toEqual([expected.ready, ...expected.choice(role,named,true,position)]);
  }
  else expect(messages).toEqual([expected.ready, expected.browse(browseRole, panel ? 'article_lookup' : 'mdx_body'),
    ...expected.directory, ...expected.choice(role,named,false)]);
  await info.attach('referral', {body:JSON.stringify({posthog:summary(events),gtm:secondary,maxwell:messages},null,2),contentType:'application/json'});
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
        const clicks = panel ? ['buyer_directory_'+role] : ['blog_mdx_directory'];
        if (named) clicks.push('state_'+role+'_card_contact');
        else if (!panel) clicks.push('state_page_'+role+'_cta');
        else clicks.push('directory_'+role+'_match');
        await verify(page,info,capture,role,named,clicks);
      });
    }
  }
}
test('Maxwell direct agent shortcut', async ({page},info)=>{
  const capture=await start(page);
  await page.locator('[data-journey-id="blog_final_contact"]').click();
  await form(page,'agent',false);
  await verify(page,info,capture,'agent',false,['blog_final_contact'],{direct:true});
});
test('Maxwell switches from agent to a general lender match', async ({page},info)=>{
  const capture=await start(page);
  await openDirectory(page,'agent',false);
  await expect.poll(()=>select(capture,'directory_ready').length).toBe(2);
  await contact(page,'lender',false,false).click();
  await form(page,'lender',false);
  await verify(page,info,capture,'lender',false,['blog_mdx_directory','state_page_lender_cta'],{browseRole:'agent'});
});
if (scope === '0') {
  for (const [entryPath,role,named] of [
    ['/blog/buying-a-home-montgomery-alabama-va-loan','lender',false],
    ['/blog/prattville-millbrook-wetumpka-maxwell-afb','agent',roster],
    ['/blog/air-university-maxwell-afb-rent-or-buy','lender',roster],
  ] as const) {
    test('Maxwell referral from '+entryPath, async ({page},info)=>{
      const capture=await start(page,undefined,entryPath);
      await openDirectory(page,role,false);
      await expect.poll(()=>select(capture,'directory_ready').length).toBe(2);
      await contact(page,role,named,false).click();
      await form(page,role,named);
      await verify(page,info,capture,role,named,
        ['blog_mdx_directory', named ? 'state_'+role+'_card_contact' : 'state_page_'+role+'_cta'],{entryPath});
    });
  }
  test('Maxwell footer sends one legacy click alongside the referral', async ({page})=>{
    const capture=await start(page);
    await page.locator('[data-journey-id="blog_find_agent_in_state"]').click();
    await expect(page).toHaveURL(url => url.pathname === '/alabama');
    await expect.poll(()=>select(capture,'directory_ready').length).toBe(2);
    expect(select(capture,'cta_clicked').map(e=>e.properties.cta_id)).toEqual(['blog_find_agent_in_state']);
    const expected=expectedReferral();
    expect(await referralMessages(page)).toEqual({
      messages:[expected.ready, expected.browse('agent','after_testimonial'), ...expected.directory],
      footer:[{event:'blog_to_state_cta_click', state:'alabama', blog_slug:article.slice(6), position:'after_testimonial'}],
    });
    expect(await buyerMessages(page)).toEqual([]);
  });
  test('Alabama directory and form without a Maxwell referral stay out of the backup', async ({page})=>{
    const capture=await interceptTelemetry(page);
    await page.goto('/alabama');
    await expect.poll(()=>select(capture,'directory_ready').length).toBe(2);
    await contact(page,'agent',false,false).click();
    await form(page,'agent',false);
    await expect.poll(()=>select(capture,'form_input_started').length).toBe(1);
    expect(await referralMessages(page)).toEqual({messages:[],footer:[]});
  });
  test('Maxwell withdrawal on directory stops further referral events', async ({page})=>{
    const capture=await start(page);
    await openDirectory(page,'agent',false);
    await expect.poll(()=>select(capture,'directory_ready').length).toBe(2);
    const expected=expectedReferral();
    const messages=[expected.ready, expected.browse('agent'), ...expected.directory];
    expect((await referralMessages(page)).messages).toEqual(messages);
    await page.evaluate(()=>{
      window.vpcsAnalyticsConsent='denied';
      window.dispatchEvent(new Event('vpcs:analytics-consent'));
    });
    await contact(page,'agent',false,false).click();
    await form(page,'agent',false);
    expect((await referralMessages(page)).messages).toEqual(messages);
    expect(await buyerMessages(page)).toEqual([]);
  });
  test('The Google opt-out preserves the primary Maxwell journey only', async ({page})=>{
    await page.addInitScript(()=>{Object.assign(window,{'ga-disable-G-G98TNDRRM0':true});});
    const capture=await start(page);
    await openDirectory(page,'lender',false);
    await expect.poll(()=>select(capture,'directory_ready').length).toBe(2);
    await contact(page,'lender',false,false).click();
    await form(page,'lender',false);
    await expect.poll(()=>select(capture,'form_input_started').length).toBe(1);
    expect(await referralMessages(page)).toEqual({messages:[],footer:[]});
    expect(await buyerMessages(page)).toEqual([]);
  });
}
test('Maxwell remains usable with consent denied', async ({page})=>{
  const capture=await start(page,'denied');
  await openDirectory(page,'agent',enhanced);
  await contact(page,'agent',false,enhanced).click();
  await form(page,'agent',false);
  await expect(page.locator('input[name=firstName]')).toHaveValue('MaxwellTestInput');
  expect(capture.decodeFailures).toEqual([]);
  expect(capture.events).toEqual([]);
  expect(await buyerMessages(page)).toEqual([]);
  expect(await referralMessages(page)).toEqual({messages:[],footer:[]});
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
    const expected = expectedReferral();
    expect((await referralMessages(page)).messages).toEqual(expanded ? [] : [expected.ready, expected.browse('agent','mdx_body',true)]);
    expect((await referralMessages(directory)).messages).toEqual([]);
    await info.attach('referral',{body:JSON.stringify({posthog:summary(capture.events),gtm:secondary}),contentType:'application/json'});
  } finally { await directory.close(); }
});


// The regular six-market suite includes both property states on all shared guides.
// Opt in to every article × destination × role × choice on the same mock server.
if (regional) {
  test('Benning back navigation resets the property choice and a section jump switches roles', async ({page})=>{
    const entry = '/blog/pcs-to-fort-benning-2026-guide';
    const capture = await start(page,undefined,entry);
    const first = expectedReferral(entry,'alabama','georgia',true);
    const next = expectedReferral(entry,'georgia','georgia',true);
    await openDirectory(page,'agent',true,'alabama');
    await expect.poll(()=>select(capture,'directory_ready').length).toBe(2);
    await page.goBack();
    await expect(page).toHaveURL(url=>url.pathname===entry);
    await expect.poll(()=>select(capture,'article_view_ready').length).toBe(2);
    await openDirectory(page,'agent',true,'georgia');
    await expect.poll(()=>select(capture,'directory_ready').length).toBe(4);
    await page.locator('[data-journey-id="directory_jump_lender"]').click();
    await expect(page.locator('#lenders')).toBeInViewport();
    await contact(page,'lender',false,true).click();
    await form(page,'lender',false,'georgia');
    await expect.poll(()=>select(capture,'form_input_started').length).toBe(1);
    expect(select(capture,'$pageview').map(e=>e.properties.$pathname)).toEqual([
      entry,'/alabama',entry,'/georgia','/contact-lender',
    ]);
    expect(select(capture,'cta_clicked').map(e=>[e.properties.cta_id,e.properties.destination_state])).toEqual([
      ['buyer_directory_agent','alabama'],['buyer_directory_agent','georgia'],
      ['directory_jump_lender','georgia'],['directory_lender_match','georgia'],
    ]);
    const jump = next.browse('lender','below_hero');
    expect((await referralMessages(page)).messages).toEqual([
      first.ready,first.browse('agent','article_lookup'),...first.directory,
      next.ready,next.browse('agent','article_lookup'),...next.directory,
      {...jump,maxwell:{...jump.maxwell,source_page_path:'/georgia'}},
      ...next.choice('lender',false,false),
    ]);
    expect(await buyerMessages(page)).toEqual([]);
  });

  test('Missing Offutt professional keeps the Nebraska general agent path', async ({page},info)=>{
    const entryPath = '/blog/offutt-afb-pcs-guide-2025';
    const state = 'nebraska';
    const capture = await start(page,undefined,entryPath);
    const link = page.locator('[data-journey-id="blog_author_fallback_contact"]');
    await expect(link).toHaveAttribute('href','/contact-agent?form=agent&state=nebraska');
    await link.click();
    await form(page,'agent',false,state);
    await verify(page,info,capture,'agent',false,['blog_author_fallback_contact'],{entryPath,state,direct:true});
    const click = select(capture,'cta_clicked')[0]?.properties;
    expect(click).toMatchObject({cta_position:'author_card'});
    expect(click).not.toHaveProperty('professional_key');
    expect(click).not.toHaveProperty('partner_salesforce_id');
  });

  const anchors = [
    'alabama-military-bases', 'buying-a-home-near-coast-guard-mobile-alabama',
    'pcsing-to-eglin-hurlburt-field-northwest-florida-guide',
    'what-military-bases-are-in-georgia', 'what-military-bases-are-in-indiana',
    'pcs-to-barksdale-afb-bossier-city-2026-guide', 'offutt-afb-pcs-guide-2025',
  ];
  for (const [subject, slugs] of Object.entries(markets)) {
    for (const slug of slugs) {
      const border = slug.includes('fort-benning');
      if (process.env.E2E_REFERRAL_EXHAUSTIVE !== '1' && !border && !anchors.includes(slug)) continue;
      for (const state of border ? ['alabama','georgia'] : [subject]) {
        for (const role of ['agent','lender'] as const) {
          for (const named of available(state,role) ? [false,true] : [false]) {
            test(`Regional ${slug} to ${state} ${role} ${named ? 'named' : 'general'}`, async ({page},info)=>{
              const entryPath='/blog/'+slug;
              const capture=await start(page,undefined,entryPath);
              await openDirectory(page,role,true,state);
              await page.waitForFunction(() => (window as unknown as {dataLayer?: {maxwell?: {action: string}}[]})
                .dataLayer?.filter(m => m.maxwell?.action === 'directory_ready').length === 2);
              if (!available(state,role)) await expect(page.locator('[data-journey-id="state_'+role+'_card_contact"]')).toHaveCount(0);
              await contact(page,role,named,true).click();
              await form(page,role,named,state);
              await verify(page,info,capture,role,named,[
                'buyer_directory_'+role, named ? 'state_'+role+'_card_contact' : 'directory_'+role+'_match',
              ], {entryPath,state,subject});
            });
          }
        }
      }
    }
  }
}
