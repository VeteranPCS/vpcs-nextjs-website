// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bindView, clickFields, committedView, measurementEnabled } from '../measurement';
import { measureForm } from '../form-measurement';
import { observeJourney } from '../observe-journey';
import { buildLeadConversionProperties } from '../server';

const sdk = vi.hoisted(() => ({ has_opted_out_capturing: vi.fn(() => false), capture: vi.fn() }));
vi.mock('posthog-js', () => ({ default: sdk }));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/posthog-server', () => ({ captureServerEvent: vi.fn() }));
vi.mock('@/services/loggingService', () => ({ logError: vi.fn() }));

let intersection: IntersectionObserverCallback;
let cleanup: (() => void) | undefined;
function threshold(element: Element, ratio: number) {
  intersection([{ target: element, intersectionRatio: ratio, isIntersecting: ratio > 0 } as IntersectionObserverEntry],
    {} as IntersectionObserver);
}
function visibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
}
function events(name: string) {
  return sdk.capture.mock.calls.filter(c => c[0] === name).map(c => c[1]);
}
function click(el: Element) {
  const event = new MouseEvent('click', { bubbles: true, cancelable: true });
  event.preventDefault();
  el.dispatchEvent(event);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv('NEXT_PUBLIC_VPCS_ANALYTICS_ENABLED', '1');
  vi.stubEnv('NEXT_PUBLIC_POSTHOG_ENABLE_LOCAL_CAPTURE', '1');
  vi.stubGlobal('IntersectionObserver', class {
    constructor(cb: IntersectionObserverCallback) { intersection = cb; }
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  sdk.has_opted_out_capturing.mockReturnValue(false);
  sdk.capture.mockClear();
  visibility('visible');
  history.replaceState(null, '', '/blog/what-military-bases-are-in-georgia');
  document.body.innerHTML = '<main></main>';
});
afterEach(() => {
  cleanup?.();
  cleanup = undefined;
  history.replaceState(null, '', '/');
  committedView();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe('reader measurement v2', () => {
  it('requires continuous 50% visibility for one second and one exposure per activation', () => {
    const view = committedView()!;
    const root = document.querySelector('main')!;
    root.innerHTML = '<a data-journey-id="browse" data-journey-position="after_testimonial" href="/georgia?private=12345">Browse</a>';
    const link = root.querySelector('a')!;
    cleanup = observeJourney(root, view);
    expect(events('cta_rendered')).toHaveLength(1);
    threshold(link, .49);
    vi.advanceTimersByTime(1500);
    threshold(link, .5);
    vi.advanceTimersByTime(999);
    visibility('hidden');
    vi.advanceTimersByTime(1000);
    visibility('visible');
    vi.advanceTimersByTime(999);
    expect(events('cta_visible')).toHaveLength(0);
    vi.advanceTimersByTime(1);
    const data = clickFields({ currentTarget: link, metaKey: false, ctrlKey: true, shiftKey: false, button: 0 });
    expect(data).toMatchObject({ cta_instance_id: events('cta_visible')[0].cta_instance_id, new_tab: true,
      target_type: 'directory', destination_path: '/georgia', cta_position: 'after_testimonial' });
    expect(JSON.stringify(data)).not.toContain('private');
    cleanup();
    cleanup = observeJourney(root, view);
    threshold(link, 1);
    vi.advanceTimersByTime(1000);
    expect(events('cta_rendered')).toHaveLength(1);
    expect(events('cta_visible')).toHaveLength(1);
    expect(events('article_view_ready')).toHaveLength(1);
  });

  it('rotates view IDs for navigation and page cache restore, but keeps hash and query changes', () => {
    const ids: string[] = [];
    cleanup = bindView(view => { ids.push(view.id); });
    history.pushState(null, '', '?foo=bar#title');
    expect(committedView()?.id).toBe(ids[0]);
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    expect(ids[1]).toBeDefined();
    expect(ids[1]).not.toBe(ids[0]);
    history.replaceState(null, '', '/georgia');
    expect(committedView()?.id).not.toBe(ids[1]);
    history.replaceState(null, '', '/private/unknown');
    expect(committedView()).toBeUndefined();
  });

  it('pairs a click with its real source and omits raw fields of editorial and official links', () => {
    const root = document.querySelector('main')!;
    root.innerHTML = '<a href="/blog/army-bases-in-georgia?name=secret">Read</a><a href="https://example.gov/private?name=secret">Go</a>';
    const view = committedView()!;
    view.context = { article_id: 'blog:source', content_slug: 'source' };
    cleanup = observeJourney(root, view);
    root.querySelectorAll('a').forEach(link => { threshold(link, 1); });
    vi.advanceTimersByTime(1000);
    root.querySelectorAll('a').forEach(click);
    expect(events('article_link_clicked')).toMatchObject([{ article_id: 'blog:source',
      target_article_id: 'blog:army-bases-in-georgia', content_slug: 'source' }]);
    expect(events('cta_clicked')).toHaveLength(0);
    expect(events('resource_action')).toMatchObject([{ resource_type: 'official_source' }]);
    expect(JSON.stringify(sdk.capture.mock.calls)).not.toMatch(/secret|private/);
  });

  it('keeps desktop and mobile contents links and plain section jumps out of cross-article clicks', () => {
    const root = document.querySelector('main')!;
    root.innerHTML =
      '<nav aria-label="Table of Contents"><a href="#private-heading">Read</a></nav>' +
      '<details open><nav aria-label="Article contents"><a href="#private-heading">Read</a></nav></details>' +
      '<a href="#private-heading">Skip to details</a>';
    const view = committedView()!;
    cleanup = observeJourney(root, view);
    root.querySelectorAll('a').forEach(link => threshold(link, 1));
    vi.advanceTimersByTime(1000);
    root.querySelectorAll('a').forEach(click);
    const items = [
      { resource_type: 'toc', placement: 'sidebar' },
      { resource_type: 'toc', placement: 'mobile' },
      { resource_type: 'anchor', placement: 'mdx_body' },
    ];
    expect(events('resource_action')).toMatchObject(items);
    expect(events('resource_visible')).toMatchObject(items);
    expect(events('article_link_clicked')).toHaveLength(0);
    expect(events('cta_rendered')).toHaveLength(0);
    expect(events('article_view_ready')).toHaveLength(1);
    expect(JSON.stringify(sdk.capture.mock.calls)).not.toContain('private-heading');
  });

  it('tracks only deliberate map activity and keeps text list exposure separate', () => {
    const root = document.querySelector('main')!;
    root.innerHTML = ['map','list'].map(surface =>
      '<div data-map-id="ga" data-dataset-version="1" data-map-surface="' + surface +
      '"><button data-map-action="select" data-installation-id="stewart">Select</button></div>').join('');
    cleanup = observeJourney(root, committedView()!);
    root.querySelectorAll('div').forEach(el => threshold(el, 1));
    vi.advanceTimersByTime(1000);
    expect(events('map_visible')).toHaveLength(2);
    expect(events('map_engaged')).toHaveLength(0);
    root.querySelectorAll('button').forEach(click);
    click(root.querySelector('button')!);
    expect(events('map_engaged')).toHaveLength(2);
    expect(events('installation_selected')).toHaveLength(3);
  });

  it('reports real directory availability, separate generic contacts and opaque targets', () => {
    history.replaceState(null, '', '/georgia');
    document.body.innerHTML = '<a data-journey-id="state_agent_card_contact" href="/contact-agent?id=hidden&fn=private">Contact</a>' +
      '<a data-journey-id="state_page_lender_cta" href="/contact-lender">Help</a>';
    cleanup = observeJourney(document, committedView()!, 'georgia');
    expect(events('directory_ready')).toMatchObject([
      { partner_type: 'agent', results_available: true }, { partner_type: 'lender', results_available: false },
    ]);
    expect(events('cta_rendered')).toMatchObject([{ target_type: 'contact' }]);
    threshold(document.querySelector('a')!, .5);
    expect(events('cta_rendered')[1]).toMatchObject({ target_type: 'named_contact', professional_key: expect.any(String) });
    expect(JSON.stringify(sdk.capture.mock.calls)).not.toMatch(/hidden|private/);
  });

  it('keeps navigation and long rosters out of the initial legacy directory burst without losing clicks', async () => {
    vi.stubEnv('NEXT_PUBLIC_BUYER_MARKETS', '');
    history.replaceState(null, '', '/colorado');
    document.body.innerHTML =
      '<a data-journey-id="header_desktop_find_agent" href="/contact-agent?id=selection">Agent</a>' +
      ['mobile', 'desktop'].map(position => ['alabama', 'georgia', 'colorado'].map(state =>
        '<a data-journey-id="footer_location_state" data-journey-position="footer_locations_' + position +
        '" href="/' + state + '">State</a>').join('')).join('') +
      Array.from({ length: 150 }, (_, i) =>
        '<a data-journey-id="state_lender_card_contact" href="/contact-lender?id=sample' + i + '">Contact</a>').join('') +
      '<a data-journey-id="state_related_guide" href="/blog/alabama-military-bases">Guide</a>';
    cleanup = observeJourney(document, committedView()!, 'colorado');
    expect(events('directory_ready')).toMatchObject([
      { partner_type: 'agent', results_available: false }, { partner_type: 'lender', results_available: true },
    ]);
    expect(events('cta_rendered')).toHaveLength(0);
    const menu = document.querySelector<HTMLAnchorElement>('[data-journey-id="footer_location_state"]')!;
    expect(clickFields({ currentTarget: menu, metaKey: false, ctrlKey: false, shiftKey: false, button: 0 }))
      .toMatchObject({ cta_id: 'footer_location_state', destination_path: '/alabama' });
    const middle = new MouseEvent('auxclick', { button: 1, bubbles: true, cancelable: true });
    middle.preventDefault();
    menu.dispatchEvent(middle);
    expect(events('cta_clicked')).toMatchObject([{ cta_id: 'footer_location_state', new_tab: true }]);
    const card = document.querySelector('[data-journey-id="state_lender_card_contact"]')!;
    click(card);
    threshold(card, 1);
    vi.advanceTimersByTime(1000);
    expect(events('cta_rendered')).toMatchObject([{ cta_id: 'state_lender_card_contact' }]);
    expect(events('cta_visible')).toHaveLength(1);
    expect(JSON.stringify(sdk.capture.mock.calls)).not.toMatch(/selection|sample/);
    history.pushState(null, '', '/contact-lender');
    document.body.innerHTML = '<a data-journey-id="next_route" href="/alabama">Next</a>';
    await Promise.resolve();
    expect(events('cta_rendered')).toHaveLength(1);
  });

  it('defers article lists while preserving instant offers, keyboard clicks, jumps and visibility', () => {
    const root = document.querySelector('main')!;
    root.innerHTML =
      '<a href="/georgia#agents">Browse</a><a href="/contact-agent">Contact</a>' +
      '<a href="/contact-lender?id=private">Lender</a>' +
      '<a data-journey-id="blog_jump" href="#buyer-help">Jump</a>' +
      '<a href="/blog/army-bases-in-georgia">Read</a>' +
      Array.from({ length: 150 }, (_, i) =>
        '<a data-journey-id="guide_' + i + '" href="/blog/alabama-military-bases">Read</a>').join('');
    cleanup = observeJourney(root, committedView()!);
    expect(events('cta_rendered')).toMatchObject([{ target_type: 'directory' }, { target_type: 'contact' }]);
    const [, , lender, jump, guide] = root.querySelectorAll('a');
    // Keyboard activation is a click with detail zero, possibly before the
    // first intersection callback. Delegation must still report the render.
    click(guide!);
    threshold(guide!, .1);
    expect(events('article_link_clicked')).toMatchObject([{
      cta_instance_id: events('cta_rendered')[2].cta_instance_id, destination_path: '/blog/army-bases-in-georgia',
    }]);
    const middle = new MouseEvent('auxclick', { button: 1, bubbles: true, cancelable: true });
    middle.preventDefault();
    jump!.dispatchEvent(middle);
    threshold(jump!, .1);
    expect(events('cta_clicked')).toMatchObject([{
      cta_instance_id: events('cta_rendered')[3].cta_instance_id, target_type: 'resource', new_tab: true,
    }]);
    threshold(lender!, .49);
    vi.advanceTimersByTime(1000);
    expect(events('cta_visible')).toHaveLength(0);
    threshold(lender!, .5);
    vi.advanceTimersByTime(1000);
    expect(events('cta_visible')).toMatchObject([{
      cta_instance_id: events('cta_rendered')[4].cta_instance_id, target_type: 'named_contact',
    }]);
    expect(events('cta_rendered')).toHaveLength(5);
    expect(JSON.stringify(sdk.capture.mock.calls)).not.toContain('private');
  });

  it('pauses active seconds after idle or tab hide', () => {
    const root = document.querySelector('main')!;
    root.innerHTML = '<article><div data-article-body></div></article>';
    cleanup = observeJourney(root, committedView()!);
    window.dispatchEvent(new Event('keydown'));
    vi.advanceTimersByTime(48000);
    expect(events('article_engagement').at(-1).active_seconds).toBe(30);
    window.dispatchEvent(new Event('pointerdown'));
    vi.advanceTimersByTime(3000);
    visibility('hidden');
    vi.advanceTimersByTime(20000);
    expect(events('article_engagement').at(-1).active_seconds).toBe(33);
  });
});

describe('optional form bridge', () => {
  it.each(['agent', 'lender'] as const)('records only validated %s state and choice per step', role => {
    const path = '/contact-' + role;
    const name = role === 'agent' ? 'contact_agent' : 'contact_lender';
    history.replaceState(null, '', path + '/?state=AL&id=001AA0000000001&fn=Sample');
    const view = committedView()!;
    const meter = measureForm(view, name)!;
    expect(events('form_ready')[0]).toMatchObject({
      partner_type: role, destination_state: 'alabama', target_type: 'named_contact',
    });
    expect(JSON.stringify(events('form_ready'))).not.toMatch(/001AA|Sample|[?]|&id=/);
    history.replaceState(null, '', path + '?state=invalid');
    meter.start();
    expect(events('form_input_started')).toHaveLength(0);
    history.replaceState(null, '', path + '?state=Georgia');
    measureForm(view, name)?.start();
    meter.start();
    expect(events('form_ready')).toHaveLength(1);
    expect(events('form_input_started')).toHaveLength(1);
    expect(events('form_input_started')[0]).toMatchObject({
      destination_state: 'georgia', target_type: 'contact', form_instance_id: events('form_ready')[0].form_instance_id,
    });
  });

  it('does not copy a prior address, infer a state or accept stale form callbacks', () => {
    history.replaceState(null, '', '/contact-agent');
    const meter = measureForm(committedView()!, 'contact_agent')!;
    expect(events('form_ready')[0]).not.toHaveProperty('destination_state');
    history.replaceState(null, '', '/contact-lender?state=AL');
    meter.start();
    expect(events('form_input_started')).toHaveLength(0);
  });

  it.each(['contact_agent','contact_lender'] as const)('keeps one %s instance and distinct attempts until confirmed', formId => {
    history.replaceState(null, '', '/' + formId.replace('_','-'));
    const meter = measureForm(committedView()!, formId)!;
    expect(events('form_ready')).toHaveLength(1);
    expect(events('form_input_started')).toHaveLength(0);
    meter.start();
    const first = meter.attempt(false)!.bridge();
    const retry = meter.attempt(false)!.bridge();
    expect(events('form_input_started')).toHaveLength(1);
    expect(retry.form_instance_id).toBe(first.form_instance_id);
    expect(retry.attempt_id).not.toBe(first.attempt_id);
    const input = { formId, formData: { ...retry, vpcs_visitor_id: 'vpcs_test_visitor' },
      submissionId: crypto.randomUUID(), leadSource: 'Customer' };
    const receipt = buildLeadConversionProperties(input);
    expect(receipt).toMatchObject({ ...retry, submission_id: input.submissionId });
    expect(receipt).not.toHaveProperty('$session_id');
    expect(buildLeadConversionProperties({ ...input, formData: { ...input.formData, attempt_id: 'invalid' } })).not.toHaveProperty('form_instance_id');
    expect(buildLeadConversionProperties({ ...input, formId: 'other' })).not.toHaveProperty('form_instance_id');
    expect(meter.attempt(true)!.bridge()).toEqual({});
  });

  it('respects denied consent both at entry and between attempts', () => {
    history.replaceState(null, '', '/contact-agent');
    const meter = measureForm(committedView()!, 'contact_agent')!;
    const attempt = meter.attempt(false)!;
    sdk.has_opted_out_capturing.mockReturnValue(true);
    expect(measurementEnabled()).toBe(false);
    expect(attempt.bridge()).toEqual({});
    expect(meter.attempt(false)).toBeUndefined();
    expect(committedView()).toBeUndefined();
  });
});
