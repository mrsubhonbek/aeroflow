import { expect, test } from '@playwright/test';

test('reports healthy services through the public endpoint', async ({ request }) => {
  const response = await request.get('/api/health');
  expect(response.status()).toBe(200);
  expect(response.headers()['cache-control']).toBe('no-store');
  const online = { available: true, durationMs: expect.any(Number) };
  expect(await response.json()).toEqual({ postgres: online, redis: online });
});

test('shows live health, navigates to details and back', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Operations overview' })).toBeVisible();
  await expect(page.getByRole('status')).toHaveText('All systems operational');
  await expect(page.getByText('Online', { exact: true })).toHaveCount(3);
  await page.getByRole('link', { name: 'View details' }).click();
  await expect(page.getByRole('heading', { name: 'System status' })).toBeVisible();
  await expect(page.getByText('SELECT 1')).toBeVisible();
  await page.reload();
  await expect(page.getByText('PING')).toBeVisible();
  await page.getByRole('link', { name: 'Overview' }).click();
  await expect(page.getByRole('region', { name: 'Airport clock' })).toBeVisible();
});

test('mobile: reports a failed request and recovers on refresh', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.route('**/api/health', route => route.abort());
  await page.goto('/');
  await expect(page.getByRole('status')).toHaveText('API unavailable');
  await expect(page.getByText('Unknown')).toHaveCount(2);
  await page.unrouteAll();
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.getByRole('status')).toHaveText('All systems operational');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
});
