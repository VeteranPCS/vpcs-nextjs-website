import { test, expect } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fixtureImpact, interceptTelemetry } from './helpers';

// Run once in Chromium with the buyer fixture. Changing viewport within the
// same page also checks that state survives reflow and orientation changes.
const widths = [
  320, 360, 375, 390, 414, 423, 424, 425, 430, 639, 640, 641, 667,
  719, 720, 721, 767, 768, 769, 820, 844, 915, 1023, 1024, 1025, 1180,
  1199, 1200, 1201, 1279, 1280, 1281, 1366, 1440, 1535, 1536, 1537, 1920, 2560,
];
const heights: Record<number, number> = { 320: 568, 360: 800, 375: 667, 390: 844, 414: 896, 430: 932,
  667: 375, 768: 1024, 820: 1180, 844: 390, 915: 412, 1024: 768, 1180: 820, 1920: 1080, 2560: 1440 };
const finder = 'military-bases-near-me-how-to-find-bases-by-state';
const border = 'best-places-to-live-near-fort-benning';
const maxwell = 'pcs-to-maxwell-afb-montgomery-2026-guide';
const slugs = [
  'alabama-military-bases', 'army-bases-in-alabama', 'best-neighborhoods-redstone-arsenal-military',
  'buying-a-home-montgomery-alabama-va-loan', 'pcs-redstone-arsenal-huntsville-guide',
  'pcs-to-fort-rucker-2026-guide', maxwell, 'prattville-millbrook-wetumpka-maxwell-afb',
  'va-loan-huntsville-madison-county-2026', finder, border, 'alabama', 'georgia',
];

test.skip(process.env.E2E_BUYER_MARKETS !== '1', 'Requires local buyer fixture');
for (const slug of slugs) {
  test('buyer responsive layout ' + slug, async ({ page, browserName, baseURL }, info) => {
    test.skip(browserName !== 'chromium', 'Other browsers run the journey suite');
    if (!baseURL || !['127.0.0.1','localhost'].includes(new URL(baseURL).hostname)) throw new Error('Loopback only');
    const evidence = process.env.E2E_BUYER_LAYOUT_DIR ?? info.outputDir;
    mkdirSync(evidence, { recursive: true });
    const directory = slug === 'alabama' || slug === 'georgia';
    const path = directory ? '/' + slug : '/blog/' + slug;
    const target = directory ? '[data-buyer-guides]' : slug === finder ? '#installation-finder' : '#buyer-help';
    const errors: string[] = [];
    const blocked: string[] = [];
    page.on('pageerror', error => errors.push(error.message.slice(0, 140)));
    page.on('console', message => {
      if (message.type() === 'error' && !message.text().startsWith('Failed to load resource')) {
        errors.push(message.text().slice(0, 160));
      }
    });
    await page.context().route('**/*', route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== new URL(baseURL).origin) return route.abort();
      if (!['GET','HEAD'].includes(request.method())) {
        blocked.push(url.pathname);
        return route.abort();
      }
      return route.continue();
    });
    await interceptTelemetry(page);
    await page.addInitScript(() => { Object.assign(window, {vpcsAnalyticsConsent:'granted'}); });
    await fixtureImpact(page);
    await page.setViewportSize({width:320, height:568});
    const response = await page.goto(path, {waitUntil:'domcontentloaded'});
    expect(response?.status()).toBe(200);
    await expect(page.locator(target)).toBeVisible();
    await page.evaluate(() => document.fonts.ready.then(()=>true));
    if (slug === finder) {
      const input = page.getByRole('searchbox', { name: 'Installation or city' });
      await input.fill('Ft. Moore');
      await expect(page.locator('#installation-finder [data-installation-id=fort-benning]')).toBeVisible();
      await expect(page.locator('#installation-finder [data-buyer-link=installation]')).toHaveCount(1);
    } else if (directory) {
      await expect(page.locator('#agents')).toHaveCount(1);
      await expect(page.locator('#lenders')).toHaveCount(1);
      // The native disclosure is interactive before React hydrates. Wait for
      // the directory activation before toggling its native open attribute.
      await page.waitForFunction(() => window.dataLayer?.some(item =>
        (item as {event?:string}).event === 'vpcs_directory_ready'));
      const summary = page.locator('[aria-labelledby=pcs-guides] summary');
      if (await summary.count()) await summary.click();
      await expect(page.locator('[aria-labelledby=pcs-guides] a[href="/blog/' + (slug === 'alabama' ? 'alabama-military-bases' : 'what-military-bases-are-in-georgia') + '"]')).toBeVisible();
    } else {
      for (const state of slug === border ? ['georgia','alabama'] : ['alabama']) {
        for (const role of ['agent','lender']) {
          const link = page.locator('#buyer-help a[href="/' + state + '#' + role + 's"]');
          await expect(link).toHaveAttribute('data-destination-role', role);
        }
      }
    }
    const rows = [];
    const selector = directory ?
      '[data-directory-section], [data-buyer-guides], [data-buyer-area], a[data-destination-role], [aria-labelledby=pcs-guides] a, [data-journey-id^=directory_]' :
      '#buyer-help a, #installation-finder :is(input, select, button, summary), #installation-finder [data-buyer-link=installation]';
    for (const width of widths) {
      const height = heights[width] ?? 900;
      await page.setViewportSize({width,height});
      await page.locator(target).evaluate(el => el.scrollIntoView({block:'center', behavior:'instant'}));
      if (!directory && width < 1024) {
        const footer = page.locator('[data-buyer-footer]');
        if (height <= 420) await expect(footer).toHaveCSS('position', 'static');
        else await expect(footer).toBeHidden();
      }
      const result = await page.evaluate(async css => {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const controls = Array.from(document.querySelectorAll<HTMLElement>(css));
        const issues: string[] = [];
        const root = document.documentElement;
        const overflow = root.scrollWidth-root.clientWidth;
        if (overflow > 1) issues.push('page overflow ' + overflow);
        if (!controls.length) issues.push('missing controls');
        for (const control of controls) {
          const rect = control.getBoundingClientRect();
          const label = (control.getAttribute('aria-label') ?? control.textContent ?? control.tagName).trim().slice(0, 38);
          if (rect.left < -1 || rect.right > innerWidth + 1 || rect.width === 0) issues.push('clipped ' + label);
          if (control.matches('a, button, input, select, summary') && (rect.height < 43.9 || rect.width < 43.9)) {
            issues.push('small target ' + label + ' ' + Math.round(rect.width) + '×' + Math.round(rect.height));
          }
          if (!control.matches('input, select') && control.scrollWidth > control.clientWidth + 1) issues.push('text overflow ' + label);
        }
        const launcher = document.querySelector<HTMLElement>('button[aria-label="Open chat with VeteranPCS concierge"]');
        const articleSection = document.querySelector('#buyer-help, #installation-finder');
        const collides = () => {
          const box = launcher?.getBoundingClientRect();
          const section = articleSection?.getBoundingClientRect();
          return box && section && box.bottom > section.top && box.top < section.bottom &&
            box.right > section.left && box.left < section.right;
        };
        // Native IntersectionObserver delivery can follow the first paint
        // after a scroll or orientation change. Fail persistent obstruction.
        const start = performance.now();
        while (launcher && collides() && getComputedStyle(launcher).visibility === 'visible'
            && performance.now() - start < 500) {
          await new Promise(resolve => requestAnimationFrame(resolve));
        }
        const overlap = collides();
        if (overlap && launcher && getComputedStyle(launcher).visibility === 'visible') {
          issues.push('concierge overlaps choice');
        }
        return {overflow, controls: controls.length, issues, launcherWouldOverlap: !!overlap};
      }, selector);
      rows.push({width, height, ...result});
      if ([finder, border, maxwell, 'alabama'].includes(slug) && [320, 844, 1440].includes(width)) {
        await page.screenshot({path:join(evidence, slug + '-' + width + '.png'), animations:'disabled', caret:'initial'});
      }
    }
    if (slug === finder) {
      for (const width of [390,1440]) {
        await page.setViewportSize({width, height:900});
        await page.evaluate(() => window.scrollTo({top:document.body.scrollHeight,behavior:'instant'}));
        await expect(page.getByRole('button', {name:'Open chat with VeteranPCS concierge'})).toBeVisible();
        await page.evaluate(() => window.scrollTo({top:0,behavior:'instant'}));
        if (width === 390) await page.getByRole('button', {name:'Open navigation'}).click();
        await page.getByRole('button', {name:'PCS Resources', exact:true}).click();
        const link = page.getByRole('link', {name:'Find your duty station', exact:true});
        await expect(link).toHaveAttribute('href', path+'#installation-finder');
        await link.scrollIntoViewIfNeeded();
        await expect(link).toBeInViewport();
        await page.keyboard.press('Escape');
      }
    }
    writeFileSync(join(evidence, slug + '.json'), JSON.stringify({ path, browserName, rows, errors, blocked }, null, 2));
    expect(errors).toEqual([]);
    expect(blocked).toEqual([]);
    expect(rows.filter(row => row.issues.length)).toEqual([]);
  });
}
