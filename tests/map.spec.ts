import { expect, test, type Page } from '@playwright/test';
import type { Move, Schedule, SimulationEvent } from '@aeroflow/shared';

async function openMap(page: Page) {
  const events: SimulationEvent[] = [];
  page.on('websocket', socket => {
    if (socket.url().endsWith('/ws/simulation')) {
      socket.on('framereceived', ({ payload }) => events.push(JSON.parse(payload.toString())));
    }
  });
  await page.goto('/');
  await page.getByRole('link', { name: 'Live Map' }).click();
  await expect(page.getByRole('status')).toHaveText('Live');
  await expect(page.getByRole('button', { name: 'Fit airport' })).toBeVisible();
  const canvas = page.locator('canvas');
  await expect(canvas).toHaveCount(1);
  expect(await canvas.evaluate(node => node instanceof HTMLCanvasElement &&
    (!!node.getContext('webgl2') || !!node.getContext('webgl')))).toBe(true);
  const box = (await canvas.boundingBox())!;
  const snapshot = events[0];
  if (snapshot.type !== 'snapshot') throw new Error('Missing airport snapshot');
  const { airport } = snapshot;
  const width = Math.round(box.width);
  const height = Math.round(box.height);
  // Independent projection from the demo's runway endpoints, in CSS pixels.
  const { landing, takeoff } = airport.routes[0];
  const dx = landing[1].x - landing[0].x;
  const dy = takeoff[0].y - landing[0].y;
  const scale = Math.min(width / (dx + 340), (height - 110) / dy);
  function project(position: { x: number; y: number }, zoom = 1) {
    return {
      x: box.x + width / 2 + (position.x - landing[0].x - dx / 2) * scale * zoom,
      y: box.y + height / 2 + (position.y - landing[0].y - dy / 2) * scale * zoom,
    };
  }
  // Parked aircraft stay at known server coordinates while the camera moves.
  const parked = snapshot.flights.filter(f => f.phase === 'servicing' || f.phase === 'boarding')
    .sort((a, b) => b.arrivalTime.localeCompare(a.arrivalTime));
  return { events, canvas, project, box, airport, parked };
}

test('picks aircraft at server coordinates before and after zoom and drag while the map keeps moving', async ({ page }) => {
  const { events, canvas, project, box, airport, parked } = await openMap(page);
  const details = page.getByRole('region', { name: 'Flight details' });
  const first = project(parked[0].position!);
  await page.mouse.click(first.x, first.y);
  const firstFlight = airport.flights.find(f => f.id === parked[0].flightId)!;
  await expect(details).toContainText(firstFlight.aircraftId);
  const before = events.at(-1)!.sequence;
  await page.getByRole('button', { name: 'Zoom in' }).click();
  await expect(page.getByLabel('Zoom level')).toHaveText('125%');
  await page.mouse.move(box.x + 240, box.y + 120);
  await page.mouse.down();
  await page.mouse.move(box.x + 315, box.y + 160, { steps: 6 });
  await page.mouse.up();
  const second = project(parked[1].position!, 1.25);
  await page.mouse.click(second.x + 75, second.y + 40);
  const secondFlight = airport.flights.find(f => f.id === parked[1].flightId)!;
  await expect(details).toContainText(secondFlight.aircraftId);
  await expect(details).toContainText(secondFlight.standId);
  await page.getByRole('button', { name: 'Fit airport' }).click();
  await expect(page.getByLabel('Zoom level')).toHaveText('100%');
  const image = await canvas.screenshot();
  await expect.poll(() => events.at(-1)!.sequence).toBeGreaterThan(before + 1);
  await expect.poll(async () => image.equals(await canvas.screenshot())).toBe(false);
  await expect(details).toContainText(secondFlight.aircraftId);

  // The detail panel shows the latest committed position while the marker
  // interpolates to it. Match two distinct samples against the actual socket.
  const outbound = events.at(-1)!.flights.find(f => f.phase === 'pushback' || f.phase === 'taxiOut')!;
  const moving = airport.flights.find(f => f.id === outbound.flightId)!;
  await page.getByRole('button', { name: moving.outbound }).click();
  await expect(details).toContainText(moving.aircraftId);
  const samples = new Set<string>();
  await expect.poll(async () => {
    const text = await details.innerText();
    const point = events.at(-1)!.flights.find(f => f.flightId === moving.id)?.position;
    if (point) {
      const xy = `${Math.round(point.x)}, ${Math.round(point.y)}`;
      if (text.includes(xy)) samples.add(xy);
    }
    return samples.size;
  }).toBeGreaterThan(1);
});

test.describe('mobile map', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, deviceScaleFactor: 2 });
  test('selects by touch and fits the entire airfield', async ({ page }) => {
    const { project, airport, parked } = await openMap(page);
    const point = project(parked[1].position!);
    await page.touchscreen.tap(point.x, point.y);
    const flight = airport.flights.find(f => f.id === parked[1].flightId)!;
    await expect(page.getByRole('region', { name: 'Flight details' })).toContainText(flight.aircraftId);
    await page.getByRole('button', { name: 'Zoom in' }).tap();
    await expect(page.getByLabel('Zoom level')).toHaveText('125%');
    await page.getByRole('button', { name: 'Fit airport' }).tap();
    await expect(page.getByLabel('Zoom level')).toHaveText('100%');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });
});

// Run after the read-only map checks in this file: changing a stand moves
// the aircraft that those checks pick by its original screen coordinates.
test('a conflicting drop leaves the schedule intact; a corrected drop updates the table and map', async ({ page, request }) => {
  const load = async (): Promise<Schedule> => (await request.get('/api/schedule')).json();
  const initial = await load();
  await page.goto('/#schedule');
  const { parked, positions } = await page.evaluate(() => new Promise<{
    parked: string; positions: Record<string, { x: number; y: number }>;
  }>(resolve => {
    const socket = new WebSocket('/ws/simulation');
    socket.onmessage = ({ data }) => {
      const event: SimulationEvent = JSON.parse(data);
      if (event.type !== 'snapshot') return;
      const arrivals = event.flights.filter(f => f.phase === 'servicing');
      resolve({
        parked: arrivals.sort((a, b) => b.arrivalTime.localeCompare(a.arrivalTime))[0].flightId,
        positions: Object.fromEntries(event.airport.stands.map(s => [s.id, s.position])),
      });
      socket.close();
    };
  }));
  const row = initial.rows.find(r => r.flightId === parked)!;
  const stands = initial.lanes.stand;
  const index = stands.indexOf(row.assignment.stand);
  const busy = stands[(index + 1) % stands.length];
  const free = stands[(index + 4) % stands.length];
  const bar = page.getByRole('button', { name: `${row.inbound} / ${row.outbound} on ${stands[index]}` }).first();
  const lane = (id: string) => page.locator(`[data-lane="${id}"]`);
  const assignment = (kind: string, id: string) => page.getByRole('link', { name: `${row.inbound} ${kind}: ${id}` });
  const undo: Omit<Move, 'version'>[] = [];
  try {
    await assignment('stand', stands[index]).click();
    await bar.dragTo(lane(busy));
    await expect(page.getByRole('alert')).toContainText(`${busy} is reserved`);
    await expect(bar).toBeVisible();
    expect((await load()).version).toBe(initial.version);

    await bar.dragTo(lane(free));
    await expect(page.getByRole('status')).toContainText(`to ${free}`);
    undo.push({ kind: 'stand', flightId: parked, target: stands[index] });
    await expect(page.getByRole('alert')).toHaveCount(0);
    const stale = await request.patch('/api/schedule', { data: { ...undo[0], version: initial.version } });
    expect(stale.status()).toBe(409);
    expect((await stale.json()).conflict.code).toBe('stale');
    await page.getByRole('link', { name: 'Flight Schedule' }).click();
    await expect(assignment('stand', free)).toBeVisible();
    await page.reload();
    await expect(assignment('stand', free)).toBeVisible();

    await assignment('fuel', row.assignment.fuel).click();
    const fuel = page.getByRole('button', { name: `${row.inbound} / ${row.outbound} on ${row.assignment.fuel}` }).first();
    const truck = initial.lanes.fuel[(index + 4) % stands.length];
    await fuel.dragTo(lane(truck));
    await expect(page.getByRole('status')).toContainText(`to ${truck}`);
    undo.push({ kind: 'fuel', flightId: parked, target: row.assignment.fuel });
    await page.getByRole('link', { name: 'Flight Schedule' }).click();
    await expect(assignment('fuel', truck)).toBeVisible();

    await page.getByRole('link', { name: 'Live Map' }).click();
    await page.getByRole('button', { name: new RegExp(`${row.inbound}|${row.outbound}`) }).click();
    const details = page.getByRole('region', { name: 'Flight details' });
    await expect(details).toContainText(row.aircraftId);
    await expect(details.getByText(free, { exact: true })).toBeVisible();
    await expect(details).toContainText(`${positions[free].x}, ${positions[free].y}`);
  } finally {
    let version = initial.version + undo.length;
    for (const change of undo.reverse()) {
      const response = await request.patch('/api/schedule', { data: { ...change, version: version++ } });
      expect(response.status()).toBe(200);
    }
  }
});
