// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { bindMaxwellRoute, sendMaxwellEvent } from '../maxwell-gtm';

const sdk = vi.hoisted(() => vi.fn<() => boolean | undefined>());
vi.mock('posthog-js', () => ({ default: { has_opted_out_capturing: sdk } }));
const slug = 'air-university-maxwell-afb-rent-or-buy';
const article = '/blog/' + slug;
const target = '/contact-lender';
const queue: unknown[] = [];
let unbind: () => void;
let sequence = 0;
const disabled = 'ga-disable-G-G98TNDRRM0';
function visit(path: string) {
  unbind?.();
  const env = globalThis as typeof globalThis & { jsdom: { reconfigure(c: {url:string}): void } };
  env.jsdom.reconfigure({url:'https://www.veteranpcs.com' + path + '?fn=private&id=secret#hidden'});
  unbind = bindMaxwellRoute(path);
}
function send(action: string, props = {}) {
  sendMaxwellEvent(action, { source_page_path:location.pathname, measurement_version:2,
    event_id:'private-' + ++sequence, professional_key:'private', email:'private', ...props });
}
const open = () => send('article_view_ready', { content_slug:slug, event_id:'private-ready' });
const click = { cta_id:'blog_final_contact', partner_type:'lender', target_type:'contact',
  destination_path:target, destination_state:'alabama', new_tab:false, cta_position:'blog_final_contact' };
const form = {form_id:'contact_lender', partner_type:'lender', destination_state:'alabama',
  form_instance_id:'private-instance', target_type:'contact'};

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_VPCS_ANALYTICS_ENABLED','1');
  vi.stubEnv('NEXT_PUBLIC_BUYER_MEASUREMENT_ENABLED','0');
  vi.stubGlobal('dataLayer',queue);
  sdk.mockReturnValue(false);
  visit(article);
});
afterEach(() => {
  window.dispatchEvent(new Event('pagehide'));
  unbind();
  delete window.vpcsAnalyticsConsent;
  queue.length = 0;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it.each([undefined, 'granted'] as const)('uses standard eligibility (%s) without creating a grant or including arbitrary fields', choice => {
  if (choice) window.vpcsAnalyticsConsent = choice;
  open(); open();
  send('cta_clicked',click);
  visit(target);
  send('form_ready',form);
  send('form_input_started',{...form,form_instance_id:'different'});
  expect(queue).toHaveLength(3);
  send('form_input_started',form);
  send('form_input_started',form);
  expect(queue).toHaveLength(4);
  expect(JSON.stringify(queue)).not.toMatch(/private|secret|hidden|fn=|buyer_consent|email|event_id|professional_key/);
  expect(window.vpcsAnalyticsConsent).toBe(choice);
});

it('rejects ineligible clicks, actions, paths, recovery, and unrelated or malformed inputs', () => {
  send('article_view_ready',{content_slug:'other'});
  send('article_view_ready',{content_slug:slug,source_page_path:article+'?email=private'});
  send('article_view_ready',{content_slug:slug,recovery:true});
  send('article_view_ready',{content_slug:slug,measurement_version:1});
  expect(queue).toEqual([]);
  open();
  for (const override of [{cta_id:'header'}, {cta_position:'private'}, {destination_state:'texas'},
    {partner_type:'agent'}, {new_tab:undefined}, {destination_path:target+'?id=private'}]) {
    send('cta_clicked',{...click,...override});
  }
  send('form_submit_attempted',form);
  visit(target);
  send('form_ready',form);
  expect(queue).toHaveLength(1);
});

it.each(['denied','sdk veto','unavailable','ga disabled','cookies disabled','storage blocked','buyer rollout','site off'])('fails closed for %s', reason => {
  if (reason === 'denied') window.vpcsAnalyticsConsent='denied';
  if (reason === 'sdk veto') sdk.mockReturnValue(true);
  if (reason === 'unavailable') sdk.mockReturnValue(undefined);
  if (reason === 'ga disabled') vi.stubGlobal(disabled,true);
  if (reason === 'cookies disabled') vi.spyOn(navigator,'cookieEnabled','get').mockReturnValue(false);
  if (reason === 'storage blocked') vi.spyOn(window,'sessionStorage','get').mockImplementation(()=>{ throw Error(); });
  if (reason === 'site off') vi.stubEnv('NEXT_PUBLIC_VPCS_ANALYTICS_ENABLED','0');
  if (reason === 'buyer rollout') {
    window.vpcsAnalyticsConsent='granted';
    vi.stubEnv('NEXT_PUBLIC_BUYER_MEASUREMENT_ENABLED','1');
    vi.stubEnv('NEXT_PUBLIC_BUYER_MARKETS','alabama');
    vi.stubEnv('NEXT_PUBLIC_BUYER_IDENTITY_ROLLOUT','sitewide');
  }
  open();
  expect(queue).toEqual([]);
});

it.each(['pagehide','vpcs:visitor-reset','vpcs:analytics-consent','timeout','detour','other tab'])('does not resume after %s', reason => {
  vi.useFakeTimers();
  open();
  send('cta_clicked',{...click,new_tab:reason==='other tab'});
  if (reason==='detour') visit('/texas');
  if (reason==='timeout') vi.advanceTimersByTime(30*60_000);
  if (reason==='vpcs:analytics-consent') window.vpcsAnalyticsConsent='denied';
  window.dispatchEvent(new Event(reason));
  delete window.vpcsAnalyticsConsent;
  visit(target);
  send('form_ready',form);
  expect(queue).toHaveLength(2);
});

it('recognizes a named byline shortcut without sharing the person or crediting a general form', () => {
  open();
  send('cta_clicked',{...click,cta_id:'blog_author_contact',partner_type:'agent',
    target_type:'named_contact',destination_path:'/contact-agent',cta_position:'author_card'});
  visit('/contact-agent');
  const agent = {...form,partner_type:'agent',form_id:'contact_agent'};
  send('form_ready',agent);
  expect(queue).toHaveLength(2);
  send('form_ready',{...agent,target_type:'named_contact'});
  expect(queue).toHaveLength(3);
  expect(queue[2]).toMatchObject({maxwell:{partner_type:'agent',target_type:'named_contact'}});
  expect(JSON.stringify(queue)).not.toContain('private');
});

const shared = 'pcs-to-fort-benning-2026-guide';
const panel = {
  content_slug:shared, state_slug:'georgia', cta_id:'buyer_directory_lender', cta_position:'article_lookup',
  view_id:'private', cta_instance_id:'private', partner_type:'lender', target_type:'directory',
  destination_path:'/alabama', directory_id:'alabama', destination_state:'alabama', new_tab:false,
};

it('uses the selected property state for a paired guide without carrying a prior tab or role through', () => {
  vi.stubEnv('NEXT_PUBLIC_BUYER_MARKETS','alabama,georgia,florida');
  visit('/blog/' + shared);
  send('article_view_ready',{content_slug:shared,state_slug:'georgia'});
  for (const invalid of [{cta_id:'buyer_directory_agent'}, {cta_position:'mdx_body'}, {directory_id:'georgia'},
    {cta_instance_id:undefined}, {destination_path:'/florida',destination_state:'florida',directory_id:'florida'}]) {
    send('cta_clicked',{...panel,...invalid});
  }
  expect(queue).toHaveLength(1);
  send('cta_clicked',{...panel,new_tab:true,destination_state:'georgia',directory_id:'georgia',destination_path:'/georgia'});
  send('cta_clicked',panel);
  visit('/alabama');
  const directory = {state_slug:'alabama',directory_id:'alabama',partner_type:'lender',results_available:false};
  send('directory_ready',{...directory,state_slug:'georgia'});
  send('directory_ready',directory);
  send('directory_ready',directory);
  send('cta_clicked',{...click,cta_position:'card_button',cta_id:'state_lender_card_contact',target_type:'named_contact'});
  const select = {...panel,...click,state_slug:'alabama',cta_id:'directory_lender_match',cta_position:'lender_heading'};
  send('cta_clicked',{...select,cta_position:'agent_heading'});
  send('cta_clicked',select);
  visit(target);
  send('form_ready',{...form,destination_state:'georgia'});
  send('form_ready',form);
  send('form_input_started',form);
  expect(queue.map(row => (row as {maxwell:unknown}).maxwell)).toMatchObject([
    {action:'article_view_ready',state_slug:'georgia'},
    {action:'cta_clicked',state_slug:'georgia',new_tab:1},
    {action:'cta_clicked',state_slug:'alabama',new_tab:0},
    {action:'directory_ready',state_slug:'alabama',results_available:0},
    {action:'cta_clicked',state_slug:'alabama',target_type:'contact'},
    {action:'form_ready',state_slug:'alabama',partner_type:'lender'},
    {action:'form_input_started',state_slug:'alabama',partner_type:'lender'},
  ]);
  expect(JSON.stringify(queue)).not.toMatch(/private|secret|hidden|buyer_consent|view_id|instance_id/);
});

it('does not arm a partial border, an unrelated directory, or a contact from another state', () => {
  vi.stubEnv('NEXT_PUBLIC_BUYER_MARKETS','georgia');
  visit('/blog/'+shared);
  send('article_view_ready',{content_slug:shared});
  send('cta_clicked',panel);
  expect(queue).toEqual([]);
  vi.stubEnv('NEXT_PUBLIC_BUYER_MARKETS','alabama,georgia');
  send('article_view_ready',{content_slug:shared});
  send('cta_clicked',panel);
  visit('/georgia');
  send('directory_ready',{directory_id:'georgia',state_slug:'georgia',partner_type:'lender',results_available:true});
  send('cta_clicked',{...click,destination_state:'georgia',cta_id:'state_page_lender_cta'});
  visit(target);
  send('form_ready',{...form,destination_state:'georgia'});
  expect(queue).toHaveLength(2);
});
