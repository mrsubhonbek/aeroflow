import { expect, test } from '@playwright/test';
import type { SimulationEvent } from '@aeroflow/shared';

test('airside summary matches the simulation frame, including stand occupants and vehicle activity', async ({ page }) => {
  const events: SimulationEvent[] = [];
  page.on('websocket', socket => {
    if (socket.url().endsWith('/ws/simulation')) {
      socket.on('framereceived', ({ payload }) => events.push(JSON.parse(payload.toString())));
    }
  });
  await page.goto('/');
  const summary = page.getByRole('region', { name: 'Airside activity' });
  await expect(summary.getByText('Live')).toBeVisible();
  const snapshot = events[0];
  if (snapshot.type !== 'snapshot') throw new Error('Missing airport snapshot');
  const { airport } = snapshot;
  const read = async () => summary.evaluate(node => ({
    stamp: node.querySelector('.model-stamp')!.textContent!,
    metrics: Array.from(node.querySelectorAll('.metrics dd'), el => el.textContent),
    stands: Array.from(node.querySelectorAll('.stand-strip dd'), el => el.textContent),
  }));
  const first = await read();
  await expect.poll(async () => (await read()).stamp).not.toBe(first.stamp);
  const current = await read();
  const frame = events.find(e => current.stamp.includes(e.modelTime.slice(0, 19).replace('T', ' ')))!;
  const active = frame.resources.filter(r => r.flightId !== null);
  const fuel = active.filter(r => r.resourceId.startsWith('FUEL-')).length;
  expect(current.metrics).toEqual([
    `${frame.flights.filter(f => f.phase !== 'airborne').length} / 8`,
    `${frame.stands.filter(s => s.occupiedBy).length} / 8`,
    `${fuel} / 8`, `${active.length - fuel} / 8`,
  ]);
  expect(current.stands).toEqual(frame.stands.map(s => {
    const rotation = airport.flights.find(f => f.id === s.occupiedBy);
    return rotation ? `${rotation.inbound} / ${rotation.outbound}` : 'Available';
  }));
});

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
