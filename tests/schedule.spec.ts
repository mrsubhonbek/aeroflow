import { expect, test } from '@playwright/test';
import type { Schedule } from '@aeroflow/shared';

test('scrolls from the actual first arrival to the last forecast with a bounded DOM', async ({ page }) => {
  const response = page.waitForResponse('**/api/schedule');
  await page.goto('/#schedule');
  const schedule: Schedule = await (await response).json();
  const arrivals = schedule.rows.map(r => Date.parse(r.arrivalTime));
  const first = Math.min(...arrivals);
  const last = Math.max(...arrivals) + (100000 / arrivals.length - 1) * schedule.cycleSeconds * 1000;
  const table = page.getByRole('table');
  const pane = table.getByRole('rowgroup');
  const rows = pane.getByRole('row');
  await expect(table).toHaveAttribute('aria-rowcount', '100001'); // Includes the header.
  await expect(rows.first()).toContainText(schedule.rows[arrivals.indexOf(first)].inbound);
  await expect(rows.first()).toContainText('Operational');
  expect(await rows.count()).toBeLessThanOrEqual(25);
  await pane.evaluate(el => { el.scrollTop = el.scrollHeight / 2; });
  await expect(pane.locator('[aria-rowindex="50002"]')).toBeInViewport();
  expect(await rows.count()).toBeLessThanOrEqual(25);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(pane.locator('[aria-rowindex="50002"]')).toBeInViewport({ ratio: 0.99 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await pane.press('End');
  const final = pane.locator('[aria-rowindex="100001"]');
  await expect(final).toBeInViewport({ ratio: 0.99 });
  await expect(final).toContainText(new Date(last).toLocaleDateString('en-GB', {
    day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC',
  }));
  await expect(final).toContainText(new Date(last).toISOString().slice(11, 16));
  await expect(final).toContainText('Forecast');
  await expect(pane.getByRole('link')).toHaveCount(0);
  await pane.press('Home');
  await expect(pane.locator('[aria-rowindex="2"]')).toBeInViewport({ ratio: 0.99 });
});

test('worker filters and sorts the full data, latest input wins and operational links open the right lane', async ({ page }) => {
  await page.goto('/#schedule');
  const table = page.getByRole('table');
  await expect(table).toBeVisible();
  const workers = page.workers();
  expect(workers).toHaveLength(1);
  await workers[0].evaluate(() => {
    self.addEventListener('message', event => { Object.assign(self, { lastQuery: event.data.query }); });
  });
  const first = table.getByRole('rowgroup').getByRole('row').first();
  await page.getByRole('button', { name: 'Sort descending' }).click();
  await expect(first).toContainText('Forecast');
  await page.getByLabel('Sort by').selectOption('origin');
  await expect(first).toContainText('ZRH');
  await page.getByLabel('Rotation type').selectOption('forecast');
  await expect(table).toHaveAttribute('aria-rowcount', '99993');
  const search = page.getByRole('searchbox');
  await search.fill('BA284');
  await expect(page.getByText('No matching rotations.', { exact: false })).toBeVisible();
  await page.getByLabel('Rotation type').selectOption('all');
  await search.fill('FRA');
  await search.fill('lhr BA284');
  await expect(table).toHaveAttribute('aria-rowcount', '2');
  await expect(first).toContainText('G-AFBA');
  expect(await workers[0].evaluate(() => Reflect.get(self, 'lastQuery'))).toEqual({
    sort: 'origin', descending: true, scope: 'all', search: 'lhr BA284',
  });
  await first.getByRole('link', { name: /BA284 fuel:/ }).click();
  await expect(page.getByRole('button', { name: 'Fuel trucks' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: /BA284 \/ BA285/ }).first()).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => page.workers().length).toBe(0);
});
