import { enabledForBuyer } from './buyer-gtm';
import { normalizeStateSlug } from '@/lib/states';
import { captureAnalyticsEvent, type AnalyticsEventName } from './client';
import { exposureTracker } from './exposure';
import { safeSessionEntryPath } from './journey-attribution';
import { fields, instance, canMeasureView, observedControls, type View } from './measurement';
import type { AnalyticsProperties } from './sanitizer';

type Properties = AnalyticsProperties;
const isNavigation = (cta: Properties) => /^(header_|footer_)/.test(String(cta.cta_id));
const token = (s?: string) => s && /^[a-z0-9_:-][a-z0-9_.:-]{0,149}$/i.test(s) ? s : undefined;
function destination(link: HTMLAnchorElement) {
  try {
    const url = new URL(link.href);
    const path = safeSessionEntryPath(url.origin === location.origin ? url.pathname : link.href);
    if (path === location.pathname && url.hash === '#buyer-help') return {
      destination_path: path, target_type: 'resource', partner_type: undefined,
    };
    const state = path && /^\/[a-z-]+$/.test(path) ? normalizeStateSlug(path.slice(1)) : null;
    const role = path === '/contact-agent' ? 'agent' : path === '/contact-lender' ? 'lender' : undefined;
    const slug = path && /^\/blog\/([a-z0-9-]+)$/.exec(path)?.[1];
    const targetState = state || (role && normalizeStateSlug(url.searchParams.get('state'))) || undefined;
    const directoryRole = url.hash === '#lenders' ? 'lender' : url.hash === '#agents' ? 'agent'
      : link.dataset.destinationRole === 'lender' ? 'lender' : 'agent';
    const named = role && Boolean(url.searchParams.get('id'));
    return {
      destination_path: path,
      target_type: state ? 'directory' : role ? named ? 'named_contact' : 'contact' : slug ? 'article' : 'resource',
      ...(targetState && { destination_state: targetState }),
      ...(role && { partner_type: role }),
      ...(state && { partner_type: directoryRole, directory_id: state }),
      ...(slug && { target_article_id: token(link.dataset.targetArticle) ?? 'blog:' + slug, target_slug: slug }),
    };
  } catch { return undefined; }
}

function mapContext(el: HTMLElement) {
  const region = el.closest<HTMLElement>('[data-map-surface]');
  if (!region) return;
  const { mapId, datasetVersion, mapSurface } = region.dataset;
  if (!token(mapId) || !token(datasetVersion) || !['map','list'].includes(mapSurface ?? '')) return;
  return { map_id: mapId, dataset_version: datasetVersion, surface: mapSurface };
}

function control(link: HTMLAnchorElement, view: View) {
  // Resolving a fragment produces the current article URL. Let the resource
  // observer measure section jumps, preserving explicitly tracked offers.
  const tracked = token(link.dataset.journeyId);
  if (!tracked && link.getAttribute('href')?.startsWith('#')) return;
  const target = destination(link);
  if (!target?.destination_path) return;
  if (!tracked && !['directory', 'article', 'contact','named_contact'].includes(target.target_type)) return;
  const id = tracked || 'blog_mdx_' + target.target_type;
  const position = token(link.dataset.journeyPosition) || 'mdx_body';
  // Use a view-local opaque key for the named control. Never export the query or CRM identity.
  const named = target.target_type === 'named_contact'
    ? instance(view, 'person:' + target.partner_type + ':' + new URL(link.href).searchParams.get('id')) : undefined;
  const key = [id, position, target.destination_path, target.partner_type, named, target.destination_state].join('|');
  return {
    cta_instance_id: instance(view, 'cta:' + key), cta_id: id, cta_position: position,
    cta_intent: token(link.dataset.journeyIntent) ?? (target.partner_type ? 'contact_' + target.partner_type : 'content_navigation'),
    ...target, ...(named && { professional_key: named }),
  };
}

function resource(el: HTMLElement, ordinal: number, view: View) {
  const href = el.getAttribute('href');
  const isToc = el.closest('nav[aria-label="Article contents"],nav[aria-label="Table of Contents"]');
  const calculator = token(el.dataset.calculatorResource);
  const external = el instanceof HTMLAnchorElement && /\.(gov|mil)$/i.test(el.hostname);
  const type = calculator ? 'calculator' : isToc ? 'toc' : href?.startsWith('#') ? 'anchor'
    : external ? 'official_source' : el.closest('table') && el.matches('button') ? 'table' : undefined;
  if (!type) return;
  const placement = isToc ? el.closest('details') ? 'mobile' : 'sidebar' : 'mdx_body';
  const id = calculator ?? type + '_' + ordinal;
  return {
    resource_type: type, resource_id: id, placement, destination_category: external ? 'official' : type,
    resource_instance_id: instance(view, 'resource:' + id + ':' + placement),
  };
}

type Emit = (name: AnalyticsEventName, props: Properties, key?: string) => void;

function watchReading(article: Element, emit: Emit) {
  const sections = Array.from(article.querySelectorAll('[data-article-body]'));
  if (!sections.length) return;
  const first = sections[0]!, last = sections[sections.length - 1]!;
  let lastSample = performance.now(), activeUntil = 0, elapsed = 0, maxDepth = 0, reachedEnd = false;
  let previous = '';
  const sample = () => {
    const now = performance.now();
    elapsed += Math.max(0, Math.min(now, activeUntil) - lastSample);
    lastSample = now;
    if (document.visibilityState !== 'visible') { activeUntil = 0; return; }
    const top = first.getBoundingClientRect().top, bottom = last.getBoundingClientRect().bottom;
    if (bottom <= top || top >= innerHeight || bottom <= 0) return;
    maxDepth = Math.max(maxDepth, Math.min(100, Math.floor(100 * (innerHeight - top) / (bottom - top))));
    if (bottom <= innerHeight) {
      const rect = last.getBoundingClientRect();
      const hit = document.elementFromPoint?.((rect.left + rect.right) / 2, Math.max(0, bottom - 2));
      reachedEnd ||= Boolean(hit && last.contains(hit));
    }
  };
  function interact() {
    sample();
    if (document.visibilityState === 'visible') activeUntil = lastSample + 30_000;
  }
  const flush = () => {
    sample();
    const props = { active_seconds: Math.floor(elapsed / 1000), max_depth_percent: maxDepth, end_visible: reachedEnd };
    const next = JSON.stringify(props);
    if (next !== previous) emit('article_engagement', props);
    previous = next;
  };
  const actions = ['pointerdown', 'keydown', 'wheel', 'touchmove'];
  actions.forEach(action => window.addEventListener(action, interact, { passive: true }));
  document.addEventListener('visibilitychange', flush);
  const timer = setInterval(flush, 15_000);
  sample();
  return () => {
    clearInterval(timer);
    actions.forEach(action => window.removeEventListener(action, interact));
    document.removeEventListener('visibilitychange', flush);
    if (elapsed > 0 || previous) flush();
  };
}

// The article and the state directory use this same observer. Delegation also
// covers asynchronously inserted links (e.g. a selected state in the picker).
export function observeJourney(root: ParentNode & EventTarget, view: View, state?: string) {
  const initialConsent = window.vpcsAnalyticsConsent;
  const emit: Emit = (name, props, key) => {
    // During a consent change the old reader is disposed after the new choice
    // has been recorded. Never re-label its elapsed time as newly consented.
    if (window.vpcsAnalyticsConsent !== initialConsent) return;
    if (!canMeasureView(view) || (key && view.seen.has(key))) return;
    if (key) view.seen.add(key);
    captureAnalyticsEvent(name, fields(view, props));
  };
  const buyerEnabled = () => enabledForBuyer(view.path, view.context);
  const controls = new Map<Element, Properties>();
  const resources = new Map<Element, Properties>();
  const pending = new Set<Element>();
  function rendered(el: Element) {
    if (!pending.delete(el)) return;
    const cta = controls.get(el);
    if (cta) emit('cta_rendered', cta, 'render:' + cta.cta_instance_id);
  }
  const exposed = exposureTracker(el => {
    const section = el.getAttribute('data-directory-section');
    if (state && buyerEnabled() && (section === 'agent' || section === 'lender')) {
      emit('directory_section_visible', {
        directory_id: state, state_slug: state, partner_type: section, placement: 'directory_heading',
      }, 'section:' + section);
    }
    const cta = controls.get(el), item = resources.get(el);
    if (cta) emit('cta_visible', cta, 'visible:' + cta.cta_instance_id);
    if (item) emit('resource_visible', item, 'resource:' + item.resource_instance_id);
    if (el instanceof HTMLElement && el.dataset.mapSurface) {
      const ctx = mapContext(el);
      if (ctx) emit('map_visible', ctx, 'map:' + ctx.map_id + ':' + ctx.surface);
    }
  }, rendered);
  const seen = new Set<HTMLElement>();
  let ordinal = 0;
  function scan() {
    for (const el of seen) {
      if (root.contains(el)) continue;
      seen.delete(el);
      pending.delete(el);
      controls.delete(el);
      resources.delete(el);
      observedControls.delete(el);
      exposed.remove(el);
    }
    const selector = state ? 'a[data-journey-id],[data-directory-section],[data-buyer-area],[data-buyer-area-select],[data-buyer-guides]' : 'a[href],table button,[data-buyer-finder],[data-calculator-resource],[data-map-surface]:not([data-map-owner])';
    for (const el of root.querySelectorAll<HTMLElement>(selector)) {
      if (seen.has(el)) continue;
      seen.add(el);
      if (state && el.hasAttribute('data-buyer-area-select') && buyerEnabled()) {
        resources.set(el, {resource_type:'agent_area', placement:'state_hero',
          resource_instance_id:instance(view, 'area-selector')});
        exposed.observe(el);
        continue;
      }
      if (state && el.dataset.directorySection && buyerEnabled()) exposed.observe(el);
      if (state && (el.hasAttribute('data-buyer-area') || el.hasAttribute('data-buyer-guides')) && buyerEnabled()) {
        const area = el.hasAttribute('data-buyer-area');
        resources.set(el, {
          resource_type: area ? 'agent_area' : 'state_guides', placement: area ? 'agent_heading' : 'below_hero',
          resource_instance_id: instance(view, 'directory-link:' + ordinal++),
        });
        exposed.observe(el);
        continue;
      }
      if (el.dataset.buyerFinder && buyerEnabled()) {
        resources.set(el, { resource_type: 'finder', placement: 'installation_finder',
          resource_instance_id: instance(view, 'finder') });
        // A long result list can never reach half visibility. Measure the controls.
        const finderControls = el.querySelector('[role="search"]') ?? el;
        resources.set(finderControls, resources.get(el)!);
        exposed.observe(finderControls);
      }
      // The finder can contain hundreds of destinations in closed disclosures.
      // Observe the finder as one resource, then measure actual selections below.
      if (el.dataset.buyerLink) continue;
      if (el.dataset.mapSurface && !el.hasAttribute('data-map-owner')) exposed.observe(el);
      if (el.dataset.mapAction) continue;
      if (el instanceof HTMLAnchorElement) {
        const props = control(el, view);
        if (props) {
          controls.set(el, props);
          observedControls.set(el, { view, props });
          // The legacy directory watches the document, including both copies
          // of the state menu. Preserve click fields and middle clicks, but
          // never charge these menus to the directory's exposure counts.
          if (state && isNavigation(props)) continue;
          // Repeated article loads can exhaust the SDK budget as easily as
          // long rosters. Defer editorial links and article resources too,
          // keeping directory and generic contact offers measurable at mount.
          if (props.target_type === 'named_contact' || props.cta_id === 'state_related_guide' ||
            (!state && (props.target_type === 'article' || props.target_type === 'resource'))) {
            pending.add(el);
          } else emit('cta_rendered', props, 'render:' + props.cta_instance_id);
          exposed.observe(el);
          continue;
        }
      }
      if (!state) {
        const item = resource(el, ordinal++, view);
        if (item) { resources.set(el, item); exposed.observe(el); }
      }
    }
  }
  function clicked(event: Event) {
    const mouse = event as MouseEvent;
    if (event.type === 'auxclick' && mouse.button !== 1) return;
    const el = event.target instanceof Element ? event.target.closest<HTMLElement>('a, button, [data-map-action]') : null;
    if (!el) return;
    rendered(el);
    const new_tab = Boolean(mouse.metaKey || mouse.ctrlKey || mouse.shiftKey || mouse.button === 1 || el.getAttribute('target') === '_blank');
    if (el instanceof HTMLAnchorElement && el.dataset.buyerLink && buyerEnabled()) {
      const target = destination(el);
      if (!target?.destination_path || target.target_type !== 'article') return;
      const installation = el.dataset.installationId;
      const selected = el.dataset.buyerLink === 'installation';
      if (selected && (!installation || !/^[a-z][a-z0-9-]{1,79}$/.test(installation))) return;
      emit(selected ? 'installation_selected' : 'article_link_clicked', {
        ...target, action: 'select', surface: 'finder', new_tab,
        ...(selected && { installation_id: installation }),
        cta_position: 'installation_finder', cta_id: selected ? 'buyer_installation' : 'buyer_state',
        cta_instance_id: instance(view, 'finder:' + target.destination_path + ':' + installation),
      });
      return;
    }
    const action = token(el.dataset.mapAction);
    if (action && ['select','filter','zoom','pan'].includes(action)) {
      const ctx = mapContext(el);
      if (!ctx) return;
      const key = ctx.map_id + ':' + ctx.surface;
      if (view.seen.has('map:' + key)) emit('map_engaged', { ...ctx, action }, 'engaged:' + key);
      const installation_id = token(el.dataset.installationId);
      if (installation_id && action === 'select') {
        emit('installation_selected', {
          ...ctx, action, installation_id, new_tab,
          ...(el instanceof HTMLAnchorElement && !el.getAttribute('href')?.startsWith('#') && destination(el)),
        });
      }
      return;
    }
    const item = resources.get(el);
    if (item && item.resource_type !== 'calculator') emit('resource_action', { ...item, action: 'activate', new_tab });
    const cta = controls.get(el);
    // Existing React click handlers send cta_clicked. Only send the missing
    // editorial link or middle-button click here, never both.
    if (cta && (!el.dataset.journeyId || mouse.button === 1)) {
      emit(cta.target_type === 'article' ? 'article_link_clicked' : 'cta_clicked', { ...cta, new_tab });
    }
  }
  function filter(event: Event) {
    if (!(event.target instanceof Element) || !buyerEnabled()) return;
    const finder = event.target.closest('[data-buyer-finder]');
    const item = finder && resources.get(finder);
    const action = (event as CustomEvent).detail?.filter;
    if (item && ['search', 'branch', 'state'].includes(action)) emit('resource_action', { ...item, action });
  }
  function areaChanged(event: Event) {
    if (!state || !(event.target instanceof HTMLSelectElement) || !buyerEnabled()) return;
    const item = resources.get(event.target);
    if (item?.resource_type === 'agent_area' && event.target.value) {
      emit('resource_action', { ...item, action: 'select' });
    }
  }
  function calculated(event: Event) {
    const item = event.target instanceof Element ? resources.get(event.target) : null;
    if (item?.resource_type === 'calculator') emit('resource_action', { ...item, action: 'calculate' });
  }
  scan();
  const watch = new MutationObserver(changes => {
    // A retained legacy directory observes the whole document. On a client
    // transition React may insert the next route before detaching this view.
    if (state && location.pathname !== view.path) return;
    for (const change of changes) {
      if (change.type !== 'attributes' || !(change.target instanceof HTMLElement)) continue;
      seen.delete(change.target);
      pending.delete(change.target);
      controls.delete(change.target);
      resources.delete(change.target);
      observedControls.delete(change.target);
      exposed.remove(change.target);
    }
    scan();
  });
  watch.observe(root, { subtree: true, childList: true, attributeFilter: ['href'] });
  root.addEventListener('change', areaChanged);
  root.addEventListener('vpcs:finder-filter', filter);
  root.addEventListener('vpcs:calculated', calculated);
  root.addEventListener('click', clicked, true);
  root.addEventListener('auxclick', clicked, true);
  let stopReading: (() => void) | undefined;
  if (state) {
    for (const role of ['agent','lender']) {
      const offered = Array.from(controls.values()).some(c =>
        !isNavigation(c) && c.partner_type === role && c.target_type === 'named_contact');
      emit('directory_ready', { directory_id: state, state_slug: state, partner_type: role, results_available: offered }, 'ready:' + role);
    }
  } else {
    emit('article_view_ready', {}, 'ready');
    stopReading = watchReading(root as Element, emit);
  }
  return () => {
    root.removeEventListener('change', areaChanged);
    root.removeEventListener('vpcs:finder-filter', filter);
    root.removeEventListener('vpcs:calculated', calculated);
    watch.disconnect();
    pending.clear();
    exposed.disconnect();
    seen.forEach(el => observedControls.delete(el));
    root.removeEventListener('click', clicked, true);
    root.removeEventListener('auxclick', clicked, true);
    stopReading?.();
  };
}
