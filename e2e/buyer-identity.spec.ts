import { expect, test } from '@playwright/test';
import { interceptTelemetry } from './helpers';

test.skip(process.env.E2E_BUYER_MARKETS !== '1', 'Requires isolated geographic rollout fixture');

test('SDK uses one rolling ID and retires it in an open tab on expiry and withdrawal', async ({ page }) => {
  const { events, decodeFailures } = await interceptTelemetry(page);
  const requests: string[] = [];
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.pathname.startsWith('/ingest') || /(^|\.)posthog\.com$/.test(url.hostname)) requests.push(url.pathname);
  });
  const decide = (value: 'granted' | 'denied') => page.evaluate(consent => {
    window.vpcsAnalyticsConsent = consent;
    window.dispatchEvent(new Event('vpcs:analytics-consent'));
  }, value);
  const visit = () => page.evaluate(() => localStorage.getItem('vpcs_visitor_id'));
  const ready = () => events.filter(event => event.event === 'directory_ready');
  const backup = () => page.evaluate(() => {
    const layer = (window as unknown as { dataLayer?: { event?: string }[] }).dataLayer ?? [];
    return layer.filter(event => event.event === 'vpcs_directory_ready').length;
  });
  const verifyIdentity = async (previous: string | null, count: number) => {
    const id = await visit();
    expect(id).toMatch(/^vpcs_[a-f0-9-]{36}$/);
    expect(id).not.toBe(previous);
    await expect.poll(() => ready().length).toBe(count);
    await expect.poll(backup).toBe(count);
    for (const event of ready().slice(-2)) {
      expect(event.properties).toMatchObject({ distinct_id: id, $device_id: id, vpcs_visitor_id: id });
    }
    return id;
  };

  await page.goto('/alabama');
  await expect(page.locator('[data-directory-section="agent"]')).toBeAttached();
  const legacy = await visit();
  await page.keyboard.press('Escape');
  expect(requests).toEqual([]);
  expect(await backup()).toBe(0);
  expect(ready()).toHaveLength(0);
  await decide('granted');
  const first = await verifyIdentity(legacy, 2);
  const viewId = ready()[0]?.properties.view_id;
  expect(viewId).toBeTruthy();
  await decide('granted');
  expect(await backup()).toBe(2);
  expect(ready().map(event => event.properties.view_id)).toEqual([viewId, viewId]);
  // Simulate an idle tab using the same cookie and storage as a prior visit.
  await page.evaluate(() => {
    const id = localStorage.getItem('vpcs_visitor_id');
    const at = Date.now() - 90 * 86_400_000;
    localStorage.setItem('vpcs_last_eligible_visit', JSON.stringify({ id, at }));
    window.dispatchEvent(new Event('pointerdown'));
  });
  const second = await verifyIdentity(first, 4);
  await decide('denied');
  expect(await visit()).toBeNull();
  await page.keyboard.press('Escape');
  expect(await visit()).toBeNull();
  await decide('granted');
  await verifyIdentity(second, 6);
  expect(decodeFailures).toEqual([]);
});
