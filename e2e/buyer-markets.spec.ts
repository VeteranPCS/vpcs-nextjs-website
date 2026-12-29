import { test, expect, type Page } from '@playwright/test';
import { interceptTelemetry, assertNoOverflow } from './helpers';

const maxwell = '/blog/pcs-to-maxwell-afb-montgomery-2026-guide';
const border = '/blog/best-places-to-live-near-fort-benning';
const finder = '/blog/military-bases-near-me-how-to-find-bases-by-state';

test.skip(process.env.E2E_BUYER_MARKETS !== '1', 'Requires isolated geographic rollout fixture');
test.beforeEach(async ({page}) => {
  await page.addInitScript(() => {
    Object.assign(window, { vpcsAnalyticsConsent: 'granted' });
  });
});

async function buyerEvents(page: Page, event: string) {
  return page.evaluate(name => {
    type Message = {event?: string;buyer?: Record<string,unknown>};
    const layer = (window as unknown as {dataLayer?: Message[]}).dataLayer ?? [];
    return layer.filter(m=>m.event===name).map(m=>m.buyer);
  }, 'vpcs_'+event);
}

test('directory readiness reaches both destinations without unrelated navigation bursts', async ({page})=>{
  const {events}=await interceptTelemetry(page);
  const warnings:string[]=[];
  page.on('console', message=>{
    if (/rate.limit/i.test(message.text())) warnings.push(message.type());
  });
  await page.goto('/alabama');
  await expect.poll(()=>events.filter(e=>e.event==='directory_ready').length).toBe(2);
  await expect.poll(async()=> (await buyerEvents(page,'directory_ready')).length).toBe(2);
  const controls=events.filter(e=>e.event==='cta_rendered');
  expect(controls.length).toBeLessThan(20);
  expect(controls.filter(e=>/^(header_|footer_|state_related_guide)/.test(String(e.properties.cta_id)))).toHaveLength(0);
  expect(warnings).toHaveLength(0);
});

test('former name and empty searches return usable links without exposing text', async ({page})=>{
  const {events}=await interceptTelemetry(page);
  await page.goto(finder+'#installation-finder');
  const input=page.getByRole('searchbox',{name:'Installation or city'});
  await expect(input).toBeVisible();
  await expect(input).toBeEnabled();
  await input.fill('not a real destination');
  await input.press('Enter');
  await expect(page.locator('#installation-finder')).toContainText('0 installations');
  await page.getByRole('button',{name:'Clear filters'}).click();
  await input.fill('Fort Moore');
  await expect(page.locator('#installation-finder a').filter({hasText:'Fort Benning'}).first()).toBeVisible();
  await assertNoOverflow(page);
  expect(JSON.stringify(events)).not.toContain('not a real destination');
  expect(JSON.stringify(await buyerEvents(page,'resource_action'))).not.toContain('not a real destination');
});

test('property state and service survive a cross-border choice', async ({page})=>{
  await interceptTelemetry(page);
  await page.goto(border);
  const help=page.locator('#buyer-help');
  for(const state of ['alabama','georgia']) {
    for(const role of ['agent','lender']) {
      await expect(help.locator('a[href="/'+state+'#'+role+'s"]')).toHaveAttribute('data-destination-role',role);
      const label = role === 'agent' ? 'Browse agents' : 'Browse VA lenders';
      await expect(help.locator('a[href="/'+state+'#'+role+'s"]')).toHaveAccessibleName(
        label + ' in ' + (state === 'alabama' ? 'Alabama' : 'Georgia'));
    }
  }
  await assertNoOverflow(page);
  await help.locator('a[href="/alabama#lenders"]').click();
  await expect(page.locator('#lenders')).toBeInViewport();
  await page.goBack();
  await help.locator('a[href="/georgia#agents"]').click();
  await expect(page.locator('#agents')).toBeInViewport();
});

for (const role of ['agent','lender']) {
  test('Maxwell to '+role+' and matching contact form',async ({page})=>{
    const {events}=await interceptTelemetry(page);
    await page.goto(maxwell);
    await expect(page.locator('link[rel="alternate"][type="text/markdown"]')).toHaveAttribute('href', new RegExp(maxwell+'/page[.]md$'));
    await expect.poll(()=>events.some(e=>e.event==='article_view_ready' &&
      e.properties.buyer_consent===true && e.properties.template_version==='buyers-1' &&
      e.properties.content_slug===maxwell.slice(6) && typeof e.properties.vpcs_visitor_id==='string')).toBe(true);
    await expect.poll(async()=> (await buyerEvents(page,'article_view_ready')).length).toBe(1);
    const link=page.locator('#buyer-help a[data-destination-role="'+role+'"]');
    await expect(link).toHaveAttribute('href','/alabama#'+role+'s');
    await link.evaluate(el => el.scrollIntoView({block:'center',behavior:'instant'}));
    await assertNoOverflow(page);
    await expect.poll(async()=> (await buyerEvents(page,'cta_visible')).some(p=>p?.partner_type===role && p?.destination_path==='/alabama')).toBe(true);
    await link.click();
    const title=page.locator('[data-directory-section="'+role+'"]');
    await expect(title).toBeInViewport();
    await expect.poll(async()=> (await buyerEvents(page,'directory_section_visible')).some(p=>p?.partner_type===role)).toBe(true);
    await expect.poll(()=>events.some(e=>e.event==='directory_section_visible' && e.properties.partner_type===role)).toBe(true);
    await assertNoOverflow(page);
    await page.locator('[data-journey-id="directory_'+role+'_match"]').click();
    await expect(page).toHaveURL(new RegExp('/contact-'+role+'[?]form='+role+'&state=alabama'));
    await expect(page.locator('form').first()).toBeVisible();
    await assertNoOverflow(page);
  });
}

for (const [role, fixture] of [['agent','001000000000001'],['lender','001000000000002']]) {
  test('named Colorado '+role+' retains the current selection without sending IDs to GTM',async ({page})=>{
    await interceptTelemetry(page);
    await page.goto('/colorado#'+role+'s');
    const button=page.locator('[data-journey-id="state_'+role+'_card_contact"][data-journey-position="card_button"]').first();
    await expect(button).toHaveAttribute('href',new RegExp('id='+fixture+'&state=colorado'));
    await button.click();
    await expect(page).toHaveURL(new RegExp('/contact-'+role+'[?]form='+role+'&fn=Sample&id='+fixture+'&state=colorado'));
    await expect(page.locator('form').first()).toBeVisible();
    await expect.poll(async()=> (await buyerEvents(page,'form_ready')).some(p=>p?.partner_type===role)).toBe(true);
    expect(JSON.stringify(await buyerEvents(page,'cta_clicked'))).not.toContain(fixture);
    expect(JSON.stringify(await buyerEvents(page,'form_ready'))).not.toContain(fixture);
  });
}

test('destination index has crawlable links with JavaScript disabled', async ({browser,baseURL})=>{
  const context=await browser.newContext({ javaScriptEnabled:false, baseURL });
  try {
    const page=await context.newPage();
    await interceptTelemetry(page);
    await page.goto(finder);
    await expect(page.locator('link[rel="alternate"][type="text/markdown"]')).toHaveAttribute('href', new RegExp(finder+'/page[.]md$'));
    const list=page.locator('#installation-finder');
    // Browsers supporting the scripting media query hide the filter group.
    await expect(list.locator('input[type="search"]')).toBeDisabled();
    await list.locator('summary').filter({hasText:'installations'}).click();
    await expect(list.locator('a[href="'+maxwell+'"]').first()).toBeVisible();
    expect(await list.locator('a[href^="/blog/"]').count()).toBeGreaterThan(100);
  } finally { await context.close(); }
});
