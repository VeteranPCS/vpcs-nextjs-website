// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { captureAnalyticsEvent } from '../client';
import { trackContactResponse } from '../contact-success';
import { measureForm } from '../form-measurement';
import { bindView, committedView, fields } from '../measurement';
import { observeJourney } from '../observe-journey';

const sdk = vi.hoisted(() => ({ capture: vi.fn(), has_opted_out_capturing: vi.fn(() => false) }));
vi.mock('posthog-js', () => ({ default: sdk }));
const layer: { event: string; buyer?: Record<string, unknown> }[] = [];
let cleanup: (() => void) | undefined;
let observer: IntersectionObserverCallback;

function visible(el: Element) {
  observer([{ target: el, isIntersecting: true, intersectionRatio: 0.5 } as IntersectionObserverEntry],
    {} as IntersectionObserver);
}
function click(el: Element) {
  const event = new MouseEvent('click', { bubbles: true, cancelable: true });
  event.preventDefault();
  el.dispatchEvent(event);
}
const sent = (name: string) => layer.filter(row => row.event === 'vpcs_' + name);
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv('NEXT_PUBLIC_VPCS_ANALYTICS_ENABLED', '1');
  vi.stubEnv('NEXT_PUBLIC_POSTHOG_ENABLE_LOCAL_CAPTURE', '1');
  vi.stubEnv('NEXT_PUBLIC_BUYER_MARKETS', 'alabama');
  vi.stubGlobal('dataLayer', layer);
  vi.stubGlobal('IntersectionObserver', class {
    constructor(cb: IntersectionObserverCallback) { observer = cb; }
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
  window.vpcsAnalyticsConsent = 'granted';
  sdk.has_opted_out_capturing.mockReturnValue(false);
  sdk.capture.mockReset();
  layer.length = 0;
  history.replaceState(null, '', '/alabama');
});
afterEach(() => {
  cleanup?.();
  cleanup = undefined;
  delete window.vpcsAnalyticsConsent;
  document.body.innerHTML = '';
  history.replaceState(null, '', '/');
  committedView();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('backup buyer events', () => {
  it('keeps the outgoing legacy observer off a newly activated directory', async () => {
    history.replaceState(null, '', '/georgia');
    document.body.innerHTML = Array.from({length:105}, (_,i) =>
      '<a data-journey-id="state_agent_card_contact" href="/contact-agent?id=old'+i+'&state=georgia"></a>').join('');
    const previous = observeJourney(document, committedView()!, 'georgia');
    try {
      sdk.capture.mockClear();
      history.pushState(null, '', '/alabama');
      document.body.innerHTML = '<div data-directory-journey="alabama">' +
        '<a data-journey-id="directory_agent_match" href="/contact-agent?state=alabama">Help</a></div>';
      await Promise.resolve();
      expect(sdk.capture).not.toHaveBeenCalled();
      cleanup = observeJourney(document.querySelector('div')!, committedView()!, 'alabama');
      expect(sent('directory_ready')).toHaveLength(2);
      expect(sent('cta_rendered')).toHaveLength(1);
    } finally { previous(); }
  });

  it('counts availability immediately and defers long lists until intersection or activation', () => {
    document.body.innerHTML =
      '<a data-journey-id="directory_agent_match" href="/contact-agent?state=alabama">Help</a>' +
      Array.from({length:120}, (_,i) => '<a data-journey-id="state_agent_card_contact" href="/contact-agent?id=sample'+i+'&state=alabama"></a>').join('') +
      '<details><summary>Guides</summary><a data-journey-id="state_related_guide" href="/blog/alabama-military-bases"></a></details>';
    const view = committedView()!;
    view.context = {state_slug:'alabama'};
    cleanup = observeJourney(document, view, 'alabama');
    expect(sent('directory_ready').map(e => e.buyer?.results_available)).toEqual([1,0]);
    expect(sent('cta_rendered')).toHaveLength(1);
    expect(sdk.capture.mock.calls.filter(([event]) => event === 'directory_ready')).toHaveLength(2);
    const first = document.querySelectorAll('a')[1]!;
    visible(first);
    expect(sent('cta_rendered')).toHaveLength(2);
    expect(sent('cta_visible')).toHaveLength(0);
    vi.advanceTimersByTime(1000);
    expect(sent('cta_visible')).toHaveLength(1);
    click(first);
    const guide = document.querySelector('details a')!;
    click(guide);
    visible(guide);
    expect(sent('cta_rendered')).toHaveLength(3);
    expect(JSON.stringify(layer)).not.toContain('sample');
  });

  it('reports real section visibility independently for each role, even with PostHog unavailable', () => {
    sdk.has_opted_out_capturing.mockImplementation(() => { throw Error('offline'); });
    document.body.innerHTML = '<h2 data-directory-section="agent">Agents</h2><h2 data-directory-section="lender">Lenders</h2>';
    cleanup = observeJourney(document, committedView()!, 'alabama');
    expect(sent('directory_ready')).toHaveLength(2);
    const [agents, lenders] = document.querySelectorAll('h2');
    visible(lenders!);
    vi.advanceTimersByTime(999);
    expect(sent('directory_section_visible')).toHaveLength(0);
    vi.advanceTimersByTime(1);
    visible(agents!);
    visible(lenders!);
    vi.advanceTimersByTime(1000);
    expect(sent('directory_section_visible').map(e => e.buyer?.partner_type)).toEqual(['lender', 'agent']);
    expect(sdk.capture).not.toHaveBeenCalled();
  });

  it('distinguishes fragment destinations and pairs exposure without identifying a professional', () => {
    history.replaceState(null, '', '/blog/alabama-military-bases');
    document.body.innerHTML = '<a href="/alabama#agents"></a><a href="/alabama#lenders"></a>' +
      '<a href="/contact-lender?id=secret&name=private&state=AL"></a>';
    const view = committedView()!;
    view.context = { state_slug: 'alabama', content_revision: 'a'.repeat(40) };
    cleanup = observeJourney(document, view);
    const links = document.querySelectorAll('a');
    links.forEach(visible);
    vi.advanceTimersByTime(1000);
    links.forEach(click);
    expect(sent('cta_visible')).toHaveLength(3);
    expect(sent('cta_clicked').map(e => e.buyer?.partner_type)).toEqual(['agent', 'lender', 'lender']);
    expect(sent('cta_clicked')[2]!.buyer).toMatchObject({ target_type: 'named_contact', destination_state: 'alabama' });
    expect(JSON.stringify(layer)).not.toMatch(/secret|private|professional_key|visitor_id|view_id|instance_id|[?#]/);
    expect(sdk.capture).toHaveBeenCalledWith('article_view_ready', expect.objectContaining({ buyer_consent: true }));
  });

  it('fails closed on missing consent, a veto, disabled releases and unlaunched states', () => {
    const send = () => captureAnalyticsEvent('cta_clicked', fields(committedView()!, { partner_type: 'agent' }));
    delete window.vpcsAnalyticsConsent;
    send();
    window.vpcsAnalyticsConsent = 'granted';
    vi.stubEnv('NEXT_PUBLIC_BUYER_MARKETS', '');
    send();
    vi.stubEnv('NEXT_PUBLIC_BUYER_MARKETS', 'florida');
    send();
    vi.stubEnv('NEXT_PUBLIC_BUYER_MARKETS', 'alabama');
    sdk.has_opted_out_capturing.mockReturnValue(true);
    expect(committedView()).toBeUndefined();
    sdk.has_opted_out_capturing.mockReturnValue(false);
    window.vpcsAnalyticsConsent = 'denied';
    expect(committedView()).toBeUndefined();
    trackContactResponse('lender', 'AL', 'secret');
    expect(layer).toEqual([]);
    expect(JSON.stringify(sdk.capture.mock.calls)).not.toContain('buyer_consent');
  });

  it('drops the former view reading sample when consent changes from unknown to granted', () => {
    delete window.vpcsAnalyticsConsent;
    history.replaceState(null,'','/blog/alabama-military-bases');
    document.body.innerHTML = '<article><div data-article-body>Read here</div></article>';
    cleanup = bindView(view => {
      view.context={state_slug:'alabama'};
      return observeJourney(document.querySelector('article')!, view);
    });
    window.dispatchEvent(new Event('wheel'));
    vi.advanceTimersByTime(4000);
    window.vpcsAnalyticsConsent='granted';
    window.dispatchEvent(new Event('vpcs:analytics-consent'));
    expect(sent('article_view_ready')).toHaveLength(1);
    expect(sent('article_engagement')).toEqual([]);
    expect(sdk.capture.mock.calls.filter(call=>call[0]==='article_engagement')).toEqual([]);
    window.dispatchEvent(new Event('wheel'));
    vi.advanceTimersByTime(15000);
    expect(sent('article_engagement')).toHaveLength(1);
  });

  it('does not replay clicks before a consent grant or after withdrawal', () => {
    window.vpcsAnalyticsConsent = 'denied';
    cleanup = bindView(view => observeJourney(document, view, 'alabama'));
    expect(layer).toHaveLength(0);
    window.vpcsAnalyticsConsent = 'granted';
    window.dispatchEvent(new Event('vpcs:analytics-consent'));
    expect(sent('directory_ready')).toHaveLength(2);
    window.vpcsAnalyticsConsent = 'denied';
    window.dispatchEvent(new Event('vpcs:analytics-consent'));
    expect(sent('directory_ready')).toHaveLength(2);
    expect(committedView()).toBeUndefined();
  });

  it('keeps each provider independent, deduplicates retries and drops unsafe fields', () => {
    const props = fields(committedView()!, {
      source_page_path: '/alabama?email=name@example.com', destination_path: '/unknown?secret=1',
      partner_type: 'lender', cta_position: 'secret', professional_key: 'secret', amount: 500000,
      state_slug: 'secret', installation_id: 'secret', search_query: 'secret', email: 'private',
    });
    sdk.capture.mockImplementation(() => { throw Error('blocked'); });
    captureAnalyticsEvent('cta_clicked', props);
    captureAnalyticsEvent('cta_clicked', props);
    expect(sent('cta_clicked')).toEqual([{ event: 'vpcs_cta_clicked', buyer: {
      source_page_path: '/alabama', measurement_version: 2, state_slug: 'alabama', partner_type: 'lender',
    } }]);
    vi.stubGlobal('dataLayer', { push() { throw Error('blocked'); } });
    sdk.capture.mockReset();
    captureAnalyticsEvent('cta_visible', fields(committedView()!));
    expect(sdk.capture).toHaveBeenCalledTimes(1);
  });

  it.each(['agent', 'lender'] as const)('keeps %s starts and acceptances unique and drops recovery attempts', role => {
    history.replaceState(null, '', '/contact-' + role + '?state=AL&id=secret');
    const meter = measureForm(committedView()!, role === 'agent' ? 'contact_agent' : 'contact_lender')!;
    meter.start();
    meter.start();
    meter.attempt(false)!.status('dispatched');
    meter.attempt(true)!.status('dispatched');
    trackContactResponse(role, 'AL', 'secret');
    trackContactResponse(role, 'AL', 'secret');
    expect(sent('form_input_started')).toHaveLength(1);
    expect(sent('form_attempt_status')).toHaveLength(1);
    expect(layer.filter(e => e.event === 'conversion_contact_' + role)).toHaveLength(1);
    expect(JSON.stringify(layer)).not.toMatch(/secret|attempt_id|submission_id|instance_id|visitor_id|agent_id/);
  });

  it('does not deliver new buyer controls to either provider without consent', () => {
    delete window.vpcsAnalyticsConsent;
    for (const cta_id of ['buyer_directory_agent', 'directory_jump_lender', 'directory_agent_match']) {
      captureAnalyticsEvent('cta_clicked', {cta_id});
      captureAnalyticsEvent('cta_rendered', fields(committedView()!, {cta_id}));
    }
    expect(sdk.capture).not.toHaveBeenCalled();
    expect(layer).toEqual([]);
  });

  it('tracks a real city selection without the label and keeps the failure and installation keys', () => {
    document.body.innerHTML = '<select data-buyer-area-select><option value="secret">Private</option></select>';
    const view = committedView()!;
    cleanup = observeJourney(document, view, 'alabama');
    document.querySelector('select')!.dispatchEvent(new Event('change', {bubbles:true}));
    expect(sent('resource_action')[0]!.buyer).toMatchObject({resource_type:'agent_area', placement:'state_hero'});
    captureAnalyticsEvent('installation_selected', fields(view, {action:'select',surface:'map',installation_id:'muscatatuck'}));
    captureAnalyticsEvent('form_submission_failed', fields(view, {failure_stage:'server_submission'}));
    expect(sent('installation_selected')[0]!.buyer?.installation_id).toBe('muscatatuck');
    expect(sent('form_submission_failed')[0]!.buyer?.failure_stage).toBe('server_submission');
    expect(JSON.stringify(layer)).not.toMatch(/secret|Private/);
  });

  it('records area and guide jumps without sending a city or counting another page', () => {
    document.body.innerHTML = '<a data-buyer-area href="#private-city">Area</a><a data-buyer-guides href="#pcs-guides">Guides</a>';
    cleanup = observeJourney(document, committedView()!, 'alabama');
    document.querySelectorAll('a').forEach(click);
    expect(sent('resource_action').map(e => e.buyer?.resource_type)).toEqual(['agent_area', 'state_guides']);
    expect(JSON.stringify(layer)).not.toMatch(/private-city|page_view/);
  });

  it('measures deliberate finder use without counting hidden listings or sending search input', () => {
    vi.stubEnv('NEXT_PUBLIC_BUYER_MARKETS', 'all');
    history.replaceState(null, '', '/blog/military-bases-near-me-how-to-find-bases-by-state');
    document.body.innerHTML = '<div data-buyer-finder="true"><a data-buyer-link="installation" ' +
      'data-installation-id="maxwell-afb" href="/blog/pcs-to-maxwell-afb-montgomery-2026-guide"></a></div>';
    cleanup = observeJourney(document, committedView()!);
    document.querySelector('div')!.dispatchEvent(new CustomEvent('vpcs:finder-filter',
      { bubbles: true, detail: { filter: 'search', query: 'secret' } }));
    click(document.querySelector('a')!);
    expect(sent('cta_rendered')).toHaveLength(0);
    expect(sent('resource_action')).toHaveLength(1);
    expect(sent('installation_selected')).toHaveLength(1);
    expect(sent('installation_selected')[0]?.buyer?.installation_id).toBe('maxwell-afb');
    expect(JSON.stringify(layer)).not.toContain('secret');
  });
});
