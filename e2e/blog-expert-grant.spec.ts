import { expect, test } from '@playwright/test';
import { assertNoOverflow, fixtureImpact } from './helpers';


const guides = [
  {
    slug: 'va-loan-eligibility-requirements-how-to-know-if-you-qualify-for-the-va-loan',
    target: '/va-loan-help#va-expert-matching',
    clickId: 'blog_va_expert_matching',
    linkName: 'see how VeteranPCS matches you with a VA loan expert',
  },
  {
    slug: 'prepare-to-pcs-understanding-your-pcs-entitlements-and-benefits',
    target: '/how-it-works#how-the-veteranpcs-bonus-works',
    clickId: 'blog_relocation_grant_terms',
    linkName: 'Check the VeteranPCS bonus and relocation grant requirements',
  },
];

for (const guide of guides) {
  test(`Start here to ${guide.clickId}`, async ({ page }, info) => {
    await fixtureImpact(page);
    await page.goto('/blog');
    const articlePath = '/blog/' + guide.slug;
    const startHere = page.locator('section').filter({ has: page.getByRole('heading', { name: 'A confident move starts here.', exact: true }) });
    await startHere.locator(`a[href="${articlePath}"]`).click();
    await expect(page).toHaveURL(url => url.pathname === articlePath);
    const link = page.getByRole('link', { name: guide.linkName, exact: true });
    await expect(link).toHaveAttribute('href', guide.target);
    if (guide.clickId === 'blog_relocation_grant_terms') {
      const table = page.getByRole('table').filter({ hasText: 'VeteranPCS Relocation Grant' });
      await expect(table.getByRole('row')).toHaveCount(5);
      await table.evaluate(el => el.scrollIntoView({ block: 'start' }));
      await page.screenshot({ path: info.outputPath('grant-comparison.png') });
    }
    await assertNoOverflow(page);
    await link.click();
    const [path, anchor] = guide.target.split('#');
    await expect(page).toHaveURL(url => url.pathname === path && url.hash === '#' + anchor, { timeout: 30000 });
    const section = page.locator('#' + anchor);
    await expect(section).toBeVisible();
    await assertNoOverflow(page);
    if (path === '/va-loan-help') {
      await section.scrollIntoViewIfNeeded();
      await page.screenshot({ path: info.outputPath('expert-matching.png') });
      await section.getByRole('link', { name: 'Request a VA loan expert introduction' }).click();
      await expect(page).toHaveURL(url => url.pathname === '/contact-lender');
    }

  });
}
