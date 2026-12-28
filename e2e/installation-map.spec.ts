import { expect, test } from '@playwright/test';
import { assertNoOverflow, fixtureImpact, interceptTelemetry } from './helpers';

const pilots = { georgia: 9, indiana: 8, california: 8 };

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'installation maps' : 'installation maps without scripts', () => {
    test.use({ javaScriptEnabled });
    for (const [state, count] of Object.entries(pilots)) {
      test(`${state} communities and links`, async ({ page, baseURL }, info) => {
        const origin = new URL(baseURL!).origin;
        const slug = `what-military-bases-are-in-${state}`;
        const path = `/blog/${slug}`;
        await page.route('**/*', route => {
          const request = route.request();
          if (new URL(request.url()).origin !== origin) return route.abort();
          if (!['GET', 'HEAD'].includes(request.method())) return route.abort();
          return route.fallback();
        });
        await fixtureImpact(page);
        await interceptTelemetry(page);
        const result = await page.goto(path);
        expect(result?.status()).toBe(200);
        const map = page.locator(`[data-installation-map="${state}"]`);
        const pins = map.locator('a[href^="#"]');
        const entries = map.getByRole('listitem');
        await expect(map).toBeVisible();
        await expect(entries).toHaveCount(count);
        await expect(pins).toHaveCount(count);
        await assertNoOverflow(page);

        const points = await pins.evaluateAll(links => links.map(link => {
          const { x, y, width, height } = link.getBoundingClientRect();
          return { x, y, width, height, anchor: link.getAttribute("href")!, target: !!document.getElementById(link.getAttribute("href")!.slice(1)) };
        }));
        for (const [i, pt] of points.entries()) {
          expect(pt.target, pt.anchor).toBe(true);
          expect(pt.width).toBeGreaterThanOrEqual(24);
          expect(pt.height).toBeGreaterThanOrEqual(24);
          for (const other of points.slice(i + 1)) {
            expect(Math.hypot(pt.x - other.x, pt.y - other.y)).toBeGreaterThan(pt.width);
          }
        }
        const data = JSON.parse(await page.locator(`#json-ld-blog-${slug}`).textContent() ?? "{}");
        expect(data.datePublished).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z$/);
        expect(Date.parse(data.dateModified)).toBeGreaterThanOrEqual(Date.parse(data.datePublished));
        expect(data['@id']).toBe(await page.locator('link[rel=canonical]').getAttribute('href'));
        const md = await page.request.get(`${path}/page.md`);
        expect(md.status()).toBe(200);
        const text = await md.text();
        expect(text).toContain('U.S. Census Bureau');
        expect(text).not.toContain('<InstallationMap');
        for (const href of await map.locator('li a').evaluateAll(links => links.map(a => a.getAttribute('href')))) {
          expect(text).toContain(href);
        }

        // A full component capture scrolls a tall list behind the fixed navigation.
        // Capture a real viewport, with the controls and graphic visible simultaneously.
        await map.evaluate(element => {
          const header = document.querySelector('[data-site-header]')?.getBoundingClientRect().height ?? 0;
          const start = element.getBoundingClientRect().top;
          window.scrollBy({ top: start - header - 12, behavior: 'instant' });
        });
        await page.screenshot({ path: info.outputPath(`${state}-map.png`), animations: 'disabled' });
        const all = map.getByRole('radio', { name: 'All', exact: true });
        await all.focus();
        await page.keyboard.press('ArrowRight');
        await expect(map.getByRole('radio', { name: 'North' })).toBeChecked();
        const north = await map.locator('li[data-region="North"]').count();
        expect(north).toBeGreaterThan(0);
        expect(north).toBeLessThan(count);
        await expect(entries).toHaveCount(north);
        await expect(map.locator('a[href^="#"]:visible')).toHaveCount(north);
        await all.evaluate(element => element.scrollIntoView({ block: 'center', behavior: 'instant' }));
        await all.check({ timeout: 5000 });
        await expect(entries).toHaveCount(count);
        await pins.last().focus();
        await page.keyboard.press('Enter');
        await expect(entries.last()).toBeFocused();
        await expect.poll(() => entries.last().evaluate(entry => {
          const header = document.querySelector('[data-site-header]')?.getBoundingClientRect().bottom ?? 0;
          const top = entry.getBoundingClientRect().top;
          return top >= header && top < window.innerHeight - 70;
        })).toBe(true);
      });
    }
  });
}
