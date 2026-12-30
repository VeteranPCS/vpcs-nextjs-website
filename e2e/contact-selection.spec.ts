import { expect, test } from '@playwright/test';
import { assertNoOverflow, fixtureImpact, leadTimingReady } from './helpers';

for (const role of ['agent', 'lender'] as const) {
  test(`only the validated ${role} selection reaches the local action`, async ({ page, baseURL }, testInfo) => {
    test.skip(process.env.E2E_LEAD_DRY_RUN !== '1', 'Requires the isolated mock server.');
    const posts: string[] = [];
    await page.route('**/*', route => {
      const request = route.request();
      if (new URL(request.url()).origin !== baseURL) return route.abort();
      if (request.method() === 'POST') {
        if (!request.headers()['next-action']) return route.abort();
        posts.push(request.postData() ?? '');
      }
      return route.continue();
    });
    await fixtureImpact(page);
    const path = `/contact-${role}?form=${role}`;
    await page.goto(`${path}&fn=Alpha&state=alabama&state=georgia`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Contact Alpha');
    const ready = leadTimingReady();
    for (const [field, value] of Object.entries({
      firstName: 'Synthetic', lastName: 'Selection', email: 'qa@example.test',
      currentBase: 'Fixture Base', destinationBase: 'Fixture Destination',
    })) await page.locator('#' + field).fill(value);
    await page.locator('#state').selectOption('AL');
    await ready;
    const submit = page.getByRole('button', { name: 'Submit', exact: true });
    await submit.click();
    await expect(page.getByText(/This contact link is invalid/)).toBeVisible();
    expect(posts).toHaveLength(0);
    await assertNoOverflow(page);
    await page.getByText(/This contact link is invalid/).scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath('selection-error.png') });

    // A same-page choice replaces the invalid link without clearing the form.
    const id = role === 'agent' ? '001000000000001' : '001000000000002';
    const next = `${path}&fn=Bravo&id=${id}&state=florida&token=ignored&email=private%40example.test&sid=caller`;
    await page.evaluate(url => window.history.pushState(null, '', url), next);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Contact Bravo');
    await expect(page.locator('#state')).toHaveCount(0);
    await expect(page.locator('#firstName')).toHaveValue('Synthetic');
    await submit.click();
    await expect(page).toHaveURL(/\/thank-you/);
    expect(posts).toHaveLength(1);
    expect(posts[0]).toContain(`?id=${id}&state=florida`);
    expect(posts[0]).not.toMatch(/fn=Bravo|token=ignored|private%40example|sid=caller/);
  });
}
