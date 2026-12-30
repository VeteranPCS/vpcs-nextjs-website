import { expect, test, type Locator, type Page } from '@playwright/test';
import { assertNoOverflow, interceptTelemetry } from './helpers';

test.skip(process.env.E2E_BUYER_MARKETS !== '1', 'Requires isolated geographic rollout fixture');
test.beforeEach(async ({ page }) => {
  await interceptTelemetry(page);
});

test('directory links reach both roles and long agent names stay inside the card', async ({ page }) => {
  await page.goto('/colorado#lenders');
  await expect(page.locator('#lenders')).toBeInViewport();
  for (const role of ['agent', 'lender']) {
    await page.locator(`[data-journey-id="directory_jump_${role}"]`).click();
    await expect(page).toHaveURL(url => url.hash === '#' + role + 's');
    await expect(page.locator('#' + role + 's')).toBeInViewport();
  }

  const name = page.locator('[data-journey-id="state_agent_card_contact"][data-journey-position="card_heading"] h3').first();
  await expect(name).toBeVisible();
  await name.evaluate(el => { el.textContent = 'Avery VeryLongUnbrokenFamilyNameForWrapping'; });
  for (const width of [320, 360, 1024]) {
    await page.setViewportSize({ width, height: 800 });
    await expect.poll(() => name.evaluate(el => {
      const card = el.closest('div.flex');
      return !!card && el.scrollWidth <= el.clientWidth + 1 &&
        el.getBoundingClientRect().right <= card.getBoundingClientRect().right + 1;
    })).toBe(true);
    await assertNoOverflow(page);
  }
});

test('each comparison preserves its headers, final value and image on small screens', async ({ page }, info) => {
  for (const slug of ['alabama-military-bases', 'army-bases-in-alabama']) {
    await page.goto('/blog/' + slug);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    const table = page.locator('article table[data-comparison="records"]').first();
    const photo = page.locator('main header > img');
    for (const width of [320, 390, 767, 768, 769, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(table).toBeVisible();
      await expect(table).toHaveAccessibleName(/\S/);
      await expect(table.getByRole('columnheader')).toHaveCount(3);
      await expect(table.getByRole('rowheader').first()).toBeVisible();
      const label = table.locator('tbody tr:first-child td:last-child > [aria-hidden="true"]');
      await expect(label).toHaveText((await table.getByRole('columnheader').last().innerText()).trim());
      if (width <= 390) await expect(label).toBeVisible();
      else await expect(label).toBeHidden();
      await expect.poll(() => table.evaluate(el => {
        const viewport = el.parentElement!;
        return viewport.scrollWidth <= viewport.clientWidth + 1 && viewport.tabIndex < 0;
      })).toBe(true);
      await expect.poll(() => photo.evaluate((img: HTMLImageElement) => {
        const ratio = img.naturalWidth / img.naturalHeight;
        return Math.abs(img.clientWidth / img.clientHeight - ratio) < 0.03;
      })).toBe(true);
      await assertNoOverflow(page);
      if (width === 320) {
        await table.screenshot({ path: info.outputPath(slug + '-320.png'), caret: 'initial' });
      }
    }
  }
});

test('a rate grid shows the scroll cue only when needed and is keyboard accessible', async ({ page }, info) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto('/blog/air-force-bases-in-alaska');
  const table = page.locator('article table[data-comparison="grid"]').filter({ hasText: 'AK404' });
  const viewport = table.locator('..');
  await expect(viewport).toHaveAttribute('tabindex', '0');
  await expect(viewport).toHaveAccessibleName(/\S/);
  await expect(viewport).toHaveAccessibleDescription(/arrow keys/);
  await page.getByRole('link', { name: 'DTMO BAH rate lookup', exact: true }).first().focus();
  await page.keyboard.press('Tab');
  await expect(viewport).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => viewport.evaluate(el => el.scrollLeft)).toBeGreaterThan(0);
  const last = table.locator('tbody tr:first-child td:last-child');
  // Advance by keyboard until the entire last column is visible.
  await expect.poll(async () => {
    await page.keyboard.press('ArrowRight');
    return last.evaluate(cell =>
      cell.getBoundingClientRect().right <= cell.closest('table')!.parentElement!.getBoundingClientRect().right + 1
    );
  }, { intervals: [100, 200] }).toBe(true);
  // Verify the last value is actually visible, even under the floating chat
  // launcher and sticky action bar after native keyboard focus has scrolled.
  await expect.poll(() => last.evaluate(cell => {
    const box = cell.getBoundingClientRect();
    return [0.25, 0.75].every(y => [0.25, 0.75].every(x =>
      cell.contains(document.elementFromPoint(box.x + x * box.width, box.y + y * box.height))
    ));
  })).toBe(true);
  await viewport.screenshot({ path: info.outputPath('rate-grid-last-column.png') });
  await page.keyboard.press('Tab');
  await expect(viewport).not.toBeFocused();
  await assertNoOverflow(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(viewport).not.toHaveAttribute('tabindex', '0');
  await expect(page.getByText(/Swipe or use arrow keys/)).toHaveCount(0);
});

test('the embedded Fort Bliss rate snapshot exposes the final value and a legible title', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto('/blog/pcs-to-fort-bliss-el-paso-2026-guide');
  const table = page.getByRole('table', { name: /Fort Bliss BAH Rates .*2025/ });
  await expect(table.getByRole('columnheader').last()).toHaveText('Difference');
  await expect(table.getByRole('rowheader').first()).toHaveText('E-5');
  await expect(table.getByRole('cell').last()).toHaveText('$348');
  await expect(page.locator('[data-rate-banner] h3')).toHaveCSS('color', 'rgb(255, 255, 255)');
  await expect(page.locator('[data-rate-banner] p')).toHaveCSS('color', 'rgb(255, 255, 255)');
  const viewport = table.locator('..');
  await expect(viewport).toHaveAccessibleDescription(/arrow keys/);
  await expect(viewport).toHaveAttribute('tabindex', '0');
  await viewport.focus();
  await expect(viewport).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => viewport.evaluate(el => el.scrollLeft)).toBeGreaterThan(0);
  await page.keyboard.press('ArrowLeft');
  await expect.poll(() => viewport.evaluate(el => el.scrollLeft)).toBe(0);
  await assertNoOverflow(page);
});

test('the contact footer never conceals a focused share control on a short screen', async ({ page, browserName }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto('/blog/alabama-military-bases');
  const header = page.locator('[data-reader-layout] header');
  await header.locator('nav a').last().focus();
  const links = header.locator('a[aria-label^="Share by"]');
  await expect(links).toHaveCount(5);
  // macOS WebKit's default Tab mode skips links. Option+Tab includes them.
  const next = browserName === 'webkit' && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab';
  for (const link of await links.all()) {
    await page.keyboard.press(next);
    await expect(link).toBeFocused();
    await expect.poll(() => link.evaluate(el => {
      const box = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
    })).toBe(true);
  }
});

const launcherSelector = 'button[aria-label="Open chat with VeteranPCS concierge"]';

async function expectImageLoaded(image: Locator) {
  await expect.poll(() => image.evaluate(img =>
    img instanceof HTMLImageElement && img.complete && img.naturalWidth > 0)).toBe(true);
}

async function checkImageClearance(page: Page, image: Locator) {
  const launcher = page.locator(launcherSelector);
  await expect(image).toBeVisible();
  await expect(launcher).toBeAttached();
  await expectImageLoaded(image);
  await page.evaluate(() => document.fonts.ready);
  // Prove the image actually intersects the launcher's footprint. A hidden
  // button elsewhere (or an absent button) is not evidence of clearance.
  await expect.poll(() => image.evaluate((img, selector) => {
    const photo = img.getBoundingClientRect();
    const box = document.querySelector(selector)!.getBoundingClientRect();
    return box.left < photo.right && box.right > photo.left && box.top < photo.bottom && box.bottom > photo.top;
  }, launcherSelector)).toBe(true);
  await expect(launcher).toBeHidden();
  await expect(launcher).toHaveAttribute('data-clear-buyer-controls', '');
  return launcher;
}

async function checkDirectory(page: Page, state: string, width: number) {
  await page.setViewportSize({ width, height: 844 });
  await page.goto('/' + state);
  // The map already intersects the launcher on entry. An extra scrollIntoView
  // here can restore that offset in Firefox after the menu has been positioned.
  const map = page.locator(`[data-directory-journey="${state}"] [data-directory-map]`);
  const launcher = await checkImageClearance(page, map);
  const guides = page.locator('[data-buyer-guides]');
  await expect(guides).toHaveAccessibleName('PCS guides');
  await guides.locator('..').evaluate(el => {
    const bottom = window.scrollY + el.getBoundingClientRect().bottom;
    window.scrollTo({ top: bottom - innerHeight + 40, behavior: 'instant' });
  });
  await expect(guides).toBeInViewport();
  // Font metrics decide whether the links wrap at 430px. Measure the same
  // 6px clearance used by ConciergeWidget. At 454px even the widest tested
  // row fits and the narrowest row reaches the launcher’s hit area.
  const geometry = await guides.evaluate((link, selector) => {
    const guide = link.getBoundingClientRect();
    const box = document.querySelector(selector)!.getBoundingClientRect();
    const x = guide.right - 4;
    const y = guide.top + guide.height / 2;
    return {
      guide: [guide.left, guide.top, guide.right, guide.bottom],
      launcher: [box.left, box.top, box.right, box.bottom],
      needsClearance: guide.right >= box.left - 6 && guide.left <= box.right + 6 &&
        guide.bottom >= box.top - 6 && guide.top <= box.bottom + 6,
      directHit: x > box.left && x < box.right && y > box.top && y < box.bottom,
    };
  }, launcherSelector);
  if (state === 'alabama') console.log('Directory overlap', test.info().project.name, width, JSON.stringify(geometry));
  if (width === 454) expect(geometry.directHit).toBe(true);
  if (geometry.needsClearance) {
    await expect(launcher).toBeHidden();
    await expect(launcher).toHaveAttribute('data-clear-buyer-controls', '');
  } else {
    await expect(launcher).toBeVisible();
  }
  await expect.poll(() => guides.evaluate(el => {
    const rect = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(rect.right - 4, rect.top + rect.height / 2));
  })).toBe(true);
  // Click the exact point without letting Playwright reposition the link.
  const point = await guides.evaluate(el => {
    const rect = el.getBoundingClientRect();
    return { x: rect.right - 4, y: rect.top + rect.height / 2 };
  });
  await page.mouse.click(point.x, point.y);
  await expect(page).toHaveURL(new RegExp('/' + state + '#pcs-guides$'));
  if (width >= 768) {
    // The lazy CTA icon precedes the target. Loading it must not move the heading away.
    await expectImageLoaded(page.locator('[data-directory-journey] img[src*="userplus.svg"]'));
  }
  const heading = page.locator('#pcs-guides');
  await expect(heading).toBeInViewport();
  await expect.poll(() => heading.evaluate(el => {
    const rect = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
  })).toBe(true);
  await page.evaluate(() => window.scrollTo({ top: document.body.scrollHeight, behavior: 'instant' }));
  await expect(launcher).toBeVisible();
  await assertNoOverflow(page);
}

// Wrapped link, wrap boundary, direct launcher overlap and tablet layout.
for (const [state, width] of [['georgia', 390], ['alabama', 430], ['alabama', 454], ['florida', 768]] as const) {
  test(`the launcher clears the ${state} map and its PCS guides link works at ${width}px`, async ({ page, browserName }) => {
    // On Linux the old Firefox sequence snapped back on 7 of 30 visits.
    // All ten fresh visits per Firefox project must pass. No failure is retried.
    const visits = browserName === 'firefox' && state === 'georgia' ? 10 : 1;
    for (let i = 0; i < visits; i++) {
      if (i) await page.goto('about:blank');
      await test.step(`Visit ${i + 1}`, () => checkDirectory(page, state, width));
    }
  });
}

test('an ordinary article clears the launcher over its photo without directory controls', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/blog/compare-va-loan-estimates');
  await expect(page.locator('[data-directory-journey], [data-directory-map], [data-buyer-guides]')).toHaveCount(0);
  const photo = page.locator('[data-steph-article] header > img');
  await photo.evaluate(img => img.scrollIntoView({ block: 'end', behavior: 'instant' }));
  const launcher = await checkImageClearance(page, photo);
  await page.evaluate(() => window.scrollTo({ top: document.body.scrollHeight, behavior: 'instant' }));
  await expect(launcher).toBeVisible();
  await assertNoOverflow(page);
});

test('short viewports keep the contact action in the page flow', async ({ page }) => {
  await page.setViewportSize({width: 320, height: 228});
  await page.goto('/blog/alabama-military-bases');
  const action = page.locator('[data-buyer-footer]');
  await expect(action).toHaveCSS('position', 'static');
  await assertNoOverflow(page);
  await page.setViewportSize({width: 1280, height: 400});
  await expect(action).toBeHidden();
});
