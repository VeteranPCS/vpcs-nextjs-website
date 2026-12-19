import { expect, test } from '@playwright/test';
import { assertNoOverflow, fixtureImpact } from './helpers';
import pillars from '../content/_data/blog-pillars.json';

test('recommended guides, latest three featured posts and search stay connected', async ({ page }) => {
  await fixtureImpact(page);
  await page.clock.install();
  await page.goto('/blog');
  const picks = page.getByRole('region', { name: 'A confident move starts here.' });
  await expect(picks.getByRole('link')).toHaveCount(4);
  for (const slug of pillars.landing)
    await expect(picks.locator('a[href="/blog/' + slug + '"]')).toHaveCount(1);

  const carousel = page.getByRole('region', { name: 'Featured read' });
  const dots = carousel.getByRole('button', { name: /^Show / });
  const latest = page.locator('#latest-guides a[href^="/blog/"]');
  await expect(dots).toHaveCount(3);
  const featured = carousel.getByRole('link');
  await expect(featured).toHaveAttribute('href', (await latest.first().getAttribute('href')) ?? '');
  await page.clock.runFor(7100);
  await expect(dots.nth(1)).toHaveAttribute('aria-current', 'true');
  await expect(featured).toHaveAttribute('href', (await latest.nth(1).getAttribute('href')) ?? '');
  await dots.last().click();
  await expect(featured).toHaveAttribute('href', (await latest.nth(2).getAttribute('href')) ?? '');
  await page.clock.runFor(7200);
  await expect(dots.last()).toHaveAttribute('aria-current', 'true');
  await assertNoOverflow(page);

  await page.getByLabel('Search VeteranPCS guides', { exact: true }).first().fill('VA loan');
  await page.locator('#blog-hero-search-query').press('Enter');
  await expect(page).toHaveURL(/blog-search\?query=VA\+loan/);
});

test('the bonus estimator leads to eligibility, map and FAQ details', async ({ page }) => {
  await fixtureImpact(page);
  await page.goto('/');
  await page.getByRole('link', { name: 'Learn more about how it works' }).click();
  await expect(page).toHaveURL(/how-it-works$/);
  await page.getByRole('link', { name: 'Estimate my bonus' }).click();
  await expect(page).toHaveURL(/#estimate-bonus$/);
  await page.getByRole('spinbutton', { name: 'Home Price' }).fill('420000');
  await expect(page.locator('#estimate-bonus output')).toHaveText('$1,200');
  await expect(page.locator('#agent-map svg a')).toHaveCount(52);
  await expect(page.getByRole('heading', { name: 'Connecting with an agent' })).toBeVisible();
  const schema = JSON.parse(await page.locator('#json-ld-how-it-works-faq').innerText());
  for (const question of [
    'Is VeteranPCS free to use?',
    'Can I qualify if I already know the agent?',
    'What if the Bonus is unavailable in my state?',
  ]) {
    await expect(page.getByRole('heading', { name: question })).toBeVisible();
    expect(schema.mainEntity).toContainEqual(expect.objectContaining({ name: question }));
  }
  await assertNoOverflow(page);
});
