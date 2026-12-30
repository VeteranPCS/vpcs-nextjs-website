import { expect, test } from '@playwright/test';
import { assertNoOverflow, fixtureImpact } from './helpers';

// Run with matching E2E_BUYER_MARKETS on the loopback fixture and the runner.
// These two scopes must work independently of the all-market rehearsal.
const market = process.env.E2E_BUYER_MARKETS;
const alabama = market === 'alabama';
test.skip(market !== '0' && !alabama, 'Requires the default (0) or Alabama-only fixture');

test.beforeEach(async ({ page, baseURL }) => {
  if (!baseURL || !['127.0.0.1', 'localhost'].includes(new URL(baseURL).hostname)) throw new Error('Loopback only');
  await page.context().route('**/*', route => {
    const request = route.request();
    return new URL(request.url()).origin === new URL(baseURL).origin && ['GET', 'HEAD'].includes(request.method())
      ? route.continue()
      : route.abort();
  });
  await fixtureImpact(page);
});

test('Alabama comparison links fit before and after directory activation', async ({ page }) => {
  for (const slug of ['alabama-military-bases', 'army-bases-in-alabama']) {
    await page.goto('/blog/' + slug);
    await expect(page.locator('[data-reader-layout]')).toHaveCount(alabama ? 1 : 0);
    await expect(page.locator('#buyer-help')).toHaveCount(alabama ? 1 : 0);
    const table = page.locator('[data-article-body] table');
    await expect(table).toHaveAccessibleName(/\S/);
    await expect(table.getByRole('columnheader')).toHaveCount(3);
    for (const width of [320, 390, 768, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      await expect(table.getByRole('rowheader').first()).toBeVisible();
      const label = table.locator('tbody tr:first-child td:last-child > [aria-hidden="true"]');
      await expect(label).toBeVisible({ visible: width <= 390 });
      await expect.poll(() => table.evaluate(node => {
        const viewport = node.parentElement;
        if (!viewport || viewport.tabIndex >= 0 || viewport.scrollWidth > viewport.clientWidth + 1) return false;
        const { left, right } = viewport.getBoundingClientRect();
        return Array.from(node.querySelectorAll('tbody a')).every(link =>
          Array.from(link.getClientRects()).every(rect => rect.left >= left - 1 && rect.right <= right + 1));
      })).toBe(true);
      await assertNoOverflow(page);
    }
  }
});

test('directory anchors work without enabling national, Georgia or cross-border guides', async ({ page }) => {
  for (const role of ['agent', 'lender']) {
    await page.goto('/blog/alabama-military-bases');
    await page.locator('[data-article-body] a[href="/alabama#' + role + 's"]').first().click();
    await expect(page.locator('#' + role + 's')).toBeInViewport();
    await expect(page.locator('[data-directory-journey]')).toHaveCount(alabama ? 1 : 0);
  }
  for (const path of ['/georgia', '/blog/best-places-to-live-near-fort-benning',
    '/blog/military-bases-near-me-how-to-find-bases-by-state']) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
    await expect(page.locator('[data-directory-journey], [data-reader-layout], #buyer-help, #installation-finder')).toHaveCount(0);
  }
});
