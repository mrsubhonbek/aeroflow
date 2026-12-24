import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import type {
  Analytics, Booking, BookingChange, BookingEdit, Lane, Recording, Schedule, ScheduleRow, ScheduleSnapshot, SimulationEvent, SimulationFrame,
} from '@aeroflow/shared';

async function openMap(page: Page) {
  await page.goto('/');
  // Observe only the map's own socket, not the preceding Overview feed.
  await expect(page.getByText('Live', { exact: true })).toBeVisible();
  const events: SimulationEvent[] = [];
  page.on('websocket', socket => {
    if (socket.url().endsWith('/ws/simulation')) {
      socket.on('framereceived', ({ payload }) => events.push(JSON.parse(payload.toString())));
    }
  });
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

test('an empty surface keeps map controls and recovers when aircraft return', async ({ page }) => {
  let empty = true;
  await page.routeWebSocket('**/ws/simulation', client => {
    const server = client.connectToServer();
    server.onMessage(message => {
      if (!empty) return client.send(message);
      const event: SimulationEvent = JSON.parse(message.toString());
      event.flights = event.flights.map(f => ({ ...f, phase: 'airborne', position: null, heading: null }));
      client.send(JSON.stringify(event));
    });
  });
  await page.goto('/#map');
  const details = page.getByRole('region', { name: 'Flight details' });
  await expect(details).toContainText('On the ground 0');
  await expect(details).toContainText('No aircraft on the ground.');
  await expect(details.getByRole('button')).toHaveCount(0);
  await page.getByRole('button', { name: 'Zoom in' }).click();
  empty = false;
  await expect(details).toContainText('Position · m');
  await expect(page.getByLabel('Zoom level')).toHaveText('125%');
});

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

function currentBooking(schedule: Schedule, row: ScheduleRow, kind: Lane) {
  return schedule.day!.bookings.find(b =>
    b.flightId === row.flightId && b.originalArrival === Date.parse(row.arrivalTime) && b.kind === kind)!;
}

// Earlier operational rows may already be completed in a running simulation.
const recentRows = (schedule: Schedule) =>
  [...schedule.rows].sort((a, b) => b.arrivalTime.localeCompare(a.arrivalTime));

const card = (page: Page, booking: Booking) => page.locator(`[data-booking="${booking.id}"]`);
const lane = (page: Page, id: string) => page.locator(`[data-lane="${id}"] .lane-name`);
const revert = (booking: Booking, version: number): BookingChange => ({
  bookingId: booking.id, version, edit: { type: 'move', resourceId: booking.resourceId, steps: 0 },
});

async function restore(request: APIRequestContext, bookings: Booking[]) {
  for (const booking of bookings) {
    const state: Schedule = await (await request.get('/api/schedule')).json();
    if (state.day!.bookings.find(b => b.id === booking.id)?.resourceId === booking.resourceId) continue;
    const response = await request.patch('/api/schedule', { data: revert(booking, state.version) });
    expect(response.status()).toBe(200);
  }
}

// Keep writers in this file: the real simulation and plan are shared across tests.
test('a conflicting drop leaves the schedule intact; a corrected drop updates only the selected visit on the map', async ({ page, request }) => {
  const load = async (): Promise<Schedule> => (await request.get('/api/schedule')).json();
  const initial = await load();
  await page.goto('/#schedule');
  const parked = await page.evaluate(() => new Promise<string>(resolve => {
    const socket = new WebSocket('/ws/simulation');
    socket.onmessage = ({ data }) => {
      const event: SimulationEvent = JSON.parse(data);
      if (event.type !== 'snapshot') return;
      const arrivals = event.flights.filter(f => f.phase === 'servicing');
      resolve(arrivals.sort((a, b) => b.arrivalTime.localeCompare(a.arrivalTime))[0].flightId);
      socket.close();
    };
  }));
  const row = initial.rows.find(r => r.flightId === parked)!;
  const stands = initial.lanes.stand;
  const index = stands.indexOf(row.assignment.stand);
  const busy = stands[(index + 1) % stands.length];
  const free = stands[(index + 4) % stands.length];
  const stand = currentBooking(initial, row, 'stand');
  const truckBooking = currentBooking(initial, row, 'fuel');
  const bar = card(page, stand);
  const assignment = (kind: string, id: string) => page.getByRole('link', { name: `${row.inbound} ${kind}: ${id}` });
  try {
    const bulk = await request.patch('/api/schedule', {
      data: { flightId: parked, kind: 'stand', target: free, version: initial.version },
    });
    expect(bulk.status()).toBe(400);
    expect((await load()).day!.bookings).toEqual(initial.day!.bookings);
    await assignment('stand', stands[index]).click();
    await expect(bar).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.gantt-foot')).toContainText('Active');
    await bar.dragTo(lane(page, busy));
    await expect(page.getByRole('alert')).toContainText(`${busy} is reserved`);
    await expect(bar).toBeVisible();
    await expect(page.locator('.reservation.blocking')).toHaveCount(1);
    const blocker = initial.day!.bookings.find(b => b.resourceId === busy && b.start < stand.end && stand.start < b.end)!;
    await expect(card(page, blocker)).toHaveClass(/blocking/);
    await expect(page.getByRole('alert')).toContainText(new Date(blocker.start).toISOString().slice(11, 19));
    expect((await load()).version).toBe(initial.version);

    const write = page.waitForRequest(r => r.method() === 'PATCH');
    await bar.dragTo(lane(page, free));
    expect((await write).postDataJSON()).toEqual({
      bookingId: stand.id, version: initial.version, edit: { type: 'move', steps: 0, resourceId: free },
    });
    await expect(page.getByRole('status')).toContainText(`to ${free}`);
    await expect(bar).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('alert')).toHaveCount(0);
    const changed = await load();
    expect(changed.day!.bookings).toEqual(initial.day!.bookings.map(b => b.id === stand.id ? { ...b, resourceId: free } : b));
    const stale = await request.patch('/api/schedule', { data: revert(stand, initial.version) });
    expect(stale.status()).toBe(409);
    expect((await stale.json()).conflict.code).toBe('stale');
    await page.getByRole('link', { name: 'Flight Schedule' }).click();
    await expect(assignment('stand', free)).toBeVisible();
    await page.reload();
    await expect(assignment('stand', free)).toBeVisible();

    await assignment('fuel', row.assignment.fuel).click();
    const fuel = card(page, truckBooking);
    await expect(fuel).toHaveAttribute('aria-pressed', 'true');
    const truck = initial.lanes.fuel[(index + 4) % stands.length];
    await fuel.dragTo(lane(page, truck));
    await expect(page.getByRole('status')).toContainText(`to ${truck}`);
    await page.getByRole('link', { name: 'Flight Schedule' }).click();
    await expect(assignment('fuel', truck)).toBeVisible();
    expect((await load()).day!.bookings).toEqual(changed.day!.bookings.map(b =>
      b.id === truckBooking.id ? { ...b, resourceId: truck } : b));
    const { events, airport } = await openMap(page);
    await expect.poll(() => events.at(-1)?.plan?.version).toBe(initial.version + 2);
    const frame = events.at(-1)!;
    const position = airport.stands.find(s => s.id === free)!.position;
    expect(frame.plan!.assignments[parked]).toMatchObject({ stand: free, fuel: truck, routeId: `R-${free}` });
    expect(frame.flights.find(f => f.flightId === parked)!.position).toEqual(position);
    expect(frame.stands.find(s => s.standId === free)!.occupiedBy).toBe(parked);
    expect(frame.resources.find(r => r.resourceId === truck)).toMatchObject({
      flightId: parked, status: 'working', position: { x: position.x + 25, y: position.y },
    });
    await page.getByRole('button', { name: new RegExp(`${row.inbound}|${row.outbound}`) }).click();
    const details = page.getByRole('region', { name: 'Flight details' });
    await expect(details.getByText(free, { exact: true })).toBeVisible();
    await expect(details).toContainText(`${position.x}, ${position.y}`);
  } finally {
    await restore(request, [truckBooking, stand]);
  }
});

test('dispatchers race for one truck, see the rejection and converge after a correction', async ({
  page, browser, baseURL, request,
}) => {
  const other = await browser.newContext({ baseURL });
  const peer = await other.newPage();
  const read = async (): Promise<ScheduleSnapshot> => (await request.get('/api/schedule')).json();
  const initial = await read();
  const rotations = recentRows(initial).slice(0, 2);
  const bookings = rotations.map(r => currentBooking(initial, r, 'fuel'));
  const trucks = initial.lanes.fuel;
  const index = trucks.indexOf(bookings[0].resourceId);
  const truck = trucks[(index + 4) % trucks.length];
  const alternate = trucks[(index + 5) % trucks.length];
  try {
    const clients = [page, peer];
    let release!: () => void;
    const ready = new Promise<void>(resolve => { release = resolve; });
    const attempts: BookingChange[] = [];
    await Promise.all(clients.map(async (client, i) => {
      await client.goto('/#timeline');
      await client.getByRole('button', { name: 'Fuel trucks' }).click();
      // Hold both real PATCHes until each dispatcher has submitted the same version.
      await client.route('**/api/schedule', async route => {
        if (route.request().method() === 'PATCH') {
          attempts.push(route.request().postDataJSON());
          if (attempts.length === 2) release();
          await ready;
        }
        await route.continue();
      });
      const response = client.waitForResponse(r => r.request().method() === 'PATCH');
      await card(client, bookings[i]).dragTo(lane(client, truck));
      return response;
    })).then(results => expect(results.map(r => r.status()).sort()).toEqual([200, 409]));
    expect(attempts.map(m => m.version)).toEqual([initial.version, initial.version]);
    expect(attempts.map(m => m.bookingId).sort()).toEqual(bookings.map(b => b.id).sort());
    const current = await read();
    expect(current.version).toBe(initial.version + 1);
    expect(current.rejection?.conflict.code).toBe('stale');
    const assigned = current.day!.bookings.filter(b => b.resourceId === truck && bookings.some(original => original.id === b.id));
    expect(assigned).toHaveLength(1);
    const loser = rotations.find(r => r.flightId !== assigned[0].flightId)!;
    for (const client of clients) {
      await expect(client.getByRole('alert')).toContainText('schedule changed');
      await expect(card(client, assigned[0])).toHaveAccessibleName(new RegExp(`on ${truck}`));
    }

    await peer.getByRole('link', { name: 'Flight Schedule' }).click();
    await peer.getByRole('searchbox').fill(loser.inbound);
    await expect(peer.getByRole('table')).toHaveAttribute('aria-rowcount', '2');
    const bar = card(page, currentBooking(initial, loser, 'fuel'));
    await bar.dragTo(lane(page, truck));
    for (const client of clients) await expect(client.getByRole('alert')).toContainText(`${truck} is reserved`);
    await expect(card(page, assigned[0])).toHaveClass(/blocking/);
    await expect(page.locator('.reservation.blocking')).toHaveCount(1);
    expect((await read()).version).toBe(current.version);
    await bar.dragTo(lane(page, alternate));
    await expect(peer.getByRole('link', { name: `${loser.inbound} fuel: ${alternate}` })).toBeVisible();
    await expect(peer.getByRole('searchbox')).toHaveValue(loser.inbound);
    for (const client of clients) await expect(client.getByRole('alert')).toHaveCount(0);
    expect((await read()).version).toBe(initial.version + 2);
  } finally {
    await other.close();
    await restore(request, bookings);
  }
});

test('a dispatcher recovers missed changes on reconnect without losing the virtual viewport', async ({
  page, browser, baseURL, request,
}) => {
  const load = async (): Promise<Schedule> => (await request.get('/api/schedule')).json();
  const initial = await load();
  const row = recentRows(initial)[0];
  const stand = currentBooking(initial, row, 'stand');
  const tug = currentBooking(initial, row, 'tug');
  const { stand: stands, tug: tugs } = initial.lanes;
  const standTarget = stands[(stands.indexOf(stand.resourceId) + 4) % stands.length];
  const tugTarget = tugs[(tugs.indexOf(tug.resourceId) + 3) % tugs.length];
  const other = await browser.newContext({ baseURL });
  const peer = await other.newPage();
  let disconnect!: () => Promise<void>;
  let resume!: () => void;
  const paused = new Promise<void>(resolve => { resume = resolve; });
  let offline = false;
  await peer.routeWebSocket('**/ws/schedule', async client => {
    if (offline) await paused;
    const server = client.connectToServer();
    disconnect = async () => {
      offline = true;
      await Promise.all([client.close(), server.close()]);
    };
  });
  try {
    await Promise.all([page.goto('/#schedule'), peer.goto('/#schedule')]);
    await page.getByRole('link', { name: `${row.inbound} stand: ${stand.resourceId}` }).click();
    await expect(card(page, stand)).toHaveAttribute('aria-pressed', 'true');
    const pane = peer.getByRole('rowgroup');
    await pane.evaluate(el => { el.scrollTop = el.scrollHeight / 2; });
    const middle = pane.locator('[aria-rowindex="50002"]');
    await expect(middle).toBeInViewport();
    const worker = peer.workers()[0];
    await disconnect();
    await expect(peer.getByText('Reconnecting…')).toBeVisible();
    await page.getByLabel('Assigned to').selectOption(standTarget);
    await expect(page.getByRole('status')).toContainText(`to ${standTarget}`);
    await page.getByRole('button', { name: 'Tugs' }).click();
    await expect(card(page, tug)).toHaveAttribute('aria-pressed', 'true');
    await page.getByLabel('Assigned to').selectOption(tugTarget);
    await expect(page.getByRole('status')).toContainText(`to ${tugTarget}`);
    expect((await load()).day!.bookings).toEqual(initial.day!.bookings.map(b => {
      if (b.id === stand.id) return { ...b, resourceId: standTarget };
      if (b.id === tug.id) return { ...b, resourceId: tugTarget };
      return b;
    }));
    resume();
    await expect(peer.getByText('Reconnecting…')).toHaveCount(0);
    await expect(peer.locator('[aria-busy=false]')).toBeVisible();
    await expect(middle).toBeInViewport();
    expect(peer.workers()[0]).toBe(worker);
    await pane.press('Home');
    await expect(peer.getByRole('link', { name: `${row.inbound} stand: ${standTarget}` })).toBeVisible();
    await expect(peer.getByRole('link', { name: `${row.inbound} tug: ${tugTarget}` })).toBeVisible();
  } finally {
    resume();
    await other.close();
    await restore(request, [tug, stand]);
    await page.getByRole('button', { name: 'Stands' }).click();
    await expect(card(page, stand)).toHaveAccessibleName(new RegExp(`on ${stand.resourceId}`));
  }
});

test('recorded dispatches, utilization and playback stay independent of the live map', async ({
  page, browser, baseURL, request,
}) => {
  const { events, parked, airport } = await openMap(page);
  const flight = airport.flights.find(f => f.id === parked[0].flightId)!;
  const readPlan = async (): Promise<Schedule> => (await request.get('/api/schedule')).json();
  const initial = await readPlan();
  await expect.poll(() => events.at(-1)?.plan?.version).toBe(initial.version);
  const stand = currentBooking(initial, initial.rows.find(r => r.flightId === flight.id)!, 'stand');
  const origin = stand.resourceId;
  const index = airport.stands.findIndex(s => s.id === origin);
  const target = airport.stands[(index + 4) % airport.stands.length];
  const move = (resourceId: string, version: number) => request.patch('/api/schedule', {
    data: { bookingId: stand.id, version, edit: { type: 'move', steps: 0, resourceId } },
  });
  const context = await browser.newContext({ baseURL });
  const replay = await context.newPage();
  const writes: string[] = [];
  replay.on('websocket', socket => writes.push(socket.url()));
  replay.on('request', r => { if (r.method() !== 'GET') writes.push(r.url()); });
  try {
    expect((await move(airport.stands[(index + 1) % airport.stands.length].id, initial.version)).status()).toBe(409);
    expect((await move(target.id, initial.version)).status()).toBe(200);
    expect((await move(origin, initial.version)).status()).toBe(409);
    await expect.poll(() => events.at(-1)?.plan?.version).toBe(initial.version + 1);
    const changed = events.find(e => e.plan?.version === initial.version + 1)!;
    const before = changed.sequence - 1;
    expect(changed.plan!.assignments[flight.id].stand).toBe(target.id);
    expect(changed.plan!.bookingOverrides![stand.id].resourceId).toBe(target.id);
    expect(changed.stands.find(s => s.standId === target.id)!.occupiedBy).toBe(flight.id);
    expect(changed.flights.find(f => f.flightId === flight.id)!.position).toEqual(target.position);
    expect((await readPlan()).rows.find(r => r.flightId === flight.id)!.assignment.stand).toBe(origin);
    await page.getByRole('button', { name: new RegExp(`${flight.inbound}|${flight.outbound}`) }).click();
    const liveDetails = page.getByRole('region', { name: 'Flight details' });
    await expect(liveDetails).toContainText(flight.aircraftId);
    await expect(liveDetails.getByText(target.id, { exact: true })).toBeVisible();
    await expect(liveDetails).toContainText(`${target.position.x}, ${target.position.y}`);
    const frames: SimulationFrame[] = await (await request.get(`/api/replay/frames?from=${before}`)).json();
    expect(frames[0].plan?.assignments[flight.id].stand).toBe(origin);
    expect({ ...frames[1], type: 'tick' }).toEqual(changed);

    const recordingResponse = replay.waitForResponse('**/api/replay');
    await replay.goto('/#replay');
    const recording: Recording = await (await recordingResponse).json();
    expect(recording.actions.slice(-3)).toMatchObject([
      { version: initial.version, rejection: 'overlap' },
      {
        afterSequence: before, version: initial.version + 1, rejection: null, move: { bookingId: stand.id, target: target.id },
        before: stand, after: { ...stand, resourceId: target.id },
      },
      { version: initial.version + 1, rejection: 'stale' },
    ]);
    await expect(replay.getByRole('button', { name: 'Fit airport' })).toBeVisible();
    const time = replay.getByLabel('Jump to model time (UTC)');
    // A time between ticks selects the last committed frame, never the next one.
    await time.fill(new Date(Date.parse(changed.modelTime) - 1000).toISOString().slice(0, 19));
    await replay.getByRole('button', { name: 'Go' }).click();
    const log = replay.getByRole('region', { name: 'Dispatch log' });
    await expect(log).toContainText(`After frame ${before} ·`);
    await expect(log).toContainText(`Accepted · v${initial.version + 1}`);
    await expect(log).toContainText(`Booking ${stand.id}`);
    await expect(log).toContainText('Stand · Reassign');
    await expect(log).toContainText(`After: ${target.id}`);
    await replay.getByRole('button', { name: new RegExp(`${flight.inbound}|${flight.outbound}`) }).click();
    const details = replay.getByRole('region', { name: 'Flight details' });
    await expect(details.getByText(origin, { exact: true })).toBeVisible();
    await replay.getByRole('button', { name: 'Next frame' }).click();
    await expect(details.getByText(target.id, { exact: true })).toBeVisible();
    await expect(details).toContainText(`${target.position.x}, ${target.position.y}`);
    await expect(log).toContainText(`Frame plan v${initial.version + 1}`);

    const liveIndex = events.length;
    const slider = replay.getByRole('slider');
    await slider.press('Home');
    await expect(log).toContainText('After frame 0 ·');
    await replay.getByRole('button', { name: 'Play', exact: true }).click();
    await expect.poll(async () => Number(await slider.inputValue())).toBeGreaterThan(1);
    await replay.getByRole('button', { name: 'Pause' }).click();
    await expect.poll(() => events.length).toBeGreaterThan(liveIndex + 1);
    expect(events.slice(liveIndex).every((e, i) => e.sequence === events[liveIndex - 1].sequence + i + 1)).toBe(true);
    await slider.press('End');
    await expect(log).toContainText(`After frame ${recording.lastSequence} ·`);
    expect(events.at(-1)!.sequence).toBeGreaterThan(recording.lastSequence);
    expect((await readPlan()).version).toBe(initial.version + 1);

    const reportResponse = replay.waitForResponse('**/api/analytics');
    await replay.getByRole('link', { name: 'Analytics' }).click();
    const report: Analytics = await (await reportResponse).json();
    const actions = recording.actions.filter(a =>
      Date.parse(airport.startTime) + a.afterSequence * airport.stepSeconds * 1000 >= Date.parse(report.startTime));
    expect(report.accepted).toBe(actions.filter(a => !a.rejection).length);
    expect(report.rejected.overlap).toBe(actions.filter(a => a.rejection === 'overlap').length);
    expect(report.rejected.stale).toBe(actions.filter(a => a.rejection === 'stale').length);
    expect(report.rejected.infeasible).toBe(actions.filter(a => a.rejection === 'infeasible').length);
    const decisions = replay.getByRole('region', { name: 'Dispatch decisions' });
    await expect(decisions).toContainText(`Accepted ${report.accepted}`);
    await expect(decisions).toContainText(`Resource overlap ${report.rejected.overlap}`);
    await expect(decisions).toContainText(`Stale version ${report.rejected.stale}`);
    for (const name of ['Stands', 'Fuel trucks', 'Tugs']) {
      await expect(replay.getByRole('region', { name }).locator('.usage')).toHaveCount(8);
    }
    expect(writes).toEqual([]);
  } finally {
    await context.close();
    await restore(request, [stand]);
  }
});

test('replay keeps the exact interval of each move, rejected proposal and resize after a correction', async ({ page, request }) => {
  const initial: Schedule = await (await request.get('/api/schedule')).json();
  const day = initial.day!;
  const stand = day.bookings.find(b => b.kind === 'stand' && b.originalArrival > Date.parse(initial.modelTime!) + 3600000 &&
    b.end + 2 * day.stepMs < day.end)!;
  const shifted = { ...stand, start: stand.start + day.stepMs, end: stand.end + day.stepMs };
  const expanded = { ...shifted, end: shifted.end + day.stepMs };
  let version = initial.version;
  async function submit(edit: BookingEdit, status = 200) {
    const data: BookingChange = { bookingId: stand.id, edit, version };
    const response = await request.patch('/api/schedule', { data });
    expect(response.status()).toBe(status);
    if (status === 200) version++;
  }
  await submit({ type: 'move', steps: 1 });
  try {
    await submit({ type: 'resize', edge: 'start', steps: 1 }, 409);
    await submit({ type: 'resize', edge: 'end', steps: 1 });
  } finally {
    if (version === initial.version + 2) await submit({ type: 'resize', edge: 'end', steps: -1 });
    await submit({ type: 'move', steps: -1 });
  }
  const response = page.waitForResponse('**/api/replay');
  await page.goto('/#replay');
  const recording: Recording = await (await response).json();
  const actions = recording.actions.slice(-5);
  expect(actions).toMatchObject([
    { rejection: null, before: stand, after: shifted },
    { rejection: 'infeasible', before: shifted, proposed: { ...shifted, start: shifted.start + day.stepMs } },
    { rejection: null, before: shifted, after: expanded },
    { rejection: null, before: expanded, after: shifted },
    { rejection: null, before: shifted, after: stand },
  ]);
  expect(actions[1].after).toBeUndefined();
  const log = page.getByRole('region', { name: 'Dispatch log' });
  const clock = (ms: number) => new Date(ms).toISOString().slice(11, 19);
  for (const [i, label] of ['Move +5 min', 'Resize start +5 min', 'Resize end +5 min'].entries()) {
    const sequence = actions[i].afterSequence;
    const time = Date.parse(recording.airport.startTime) + sequence * recording.airport.stepSeconds * 1000;
    await page.getByLabel('Jump to model time (UTC)').fill(new Date(time).toISOString().slice(0, 19));
    await page.getByRole('button', { name: 'Go' }).click();
    await expect(log).toContainText(`After frame ${sequence} ·`);
    await expect(log).toContainText(`Booking ${stand.id}`);
    await expect(log).toContainText(label);
    if (i === 1) {
      await expect(log).toContainText('Rejected · Infeasible');
      await expect(log).toContainText(`Proposed: ${stand.resourceId}`);
    }
    if (i === 2) await expect(log).toContainText(`${clock(expanded.start)} – ${clock(expanded.end)} UTC`);
  }
  const analytics = page.waitForResponse('**/api/analytics');
  await page.getByRole('link', { name: 'Analytics' }).click();
  const report: Analytics = await (await analytics).json();
  const decisions = page.getByRole('region', { name: 'Dispatch decisions' });
  const { overlap, stale, infeasible } = report.rejected;
  expect(infeasible).toBeGreaterThan(0);
  await expect(decisions).toContainText(`Infeasible ${infeasible}`);
  const rejected = overlap + stale + infeasible;
  await expect(decisions).toContainText(`${report.accepted + rejected} attempts · ${rejected} rejected`);
});

test('two dispatchers follow the demo from the map to a recorded correction', async ({
  page, browser, baseURL, request,
}) => {
  const context = await browser.newContext({ baseURL });
  const peer = await context.newPage();
  const readPlan = async (): Promise<Schedule> => (await request.get('/api/schedule')).json();
  const initial = await readPlan();
  const row = recentRows(initial)[0];
  const stand = currentBooking(initial, row, 'stand');
  const stands = initial.lanes.stand;
  const index = stands.indexOf(stand.resourceId);
  const busy = stands[(index + 1) % stands.length];
  const free = stands[(index + 4) % stands.length];
  const assignment = (client: Page, id: string) => client.getByRole('link', { name: `${row.inbound} stand: ${id}` });
  try {
    await Promise.all([page.goto('/'), peer.goto('/#schedule')]);
    await page.getByRole('link', { name: 'Explore airfield' }).click();
    await expect(page.getByRole('button', { name: 'Fit airport' })).toBeVisible();
    await page.getByRole('link', { name: 'Flight Schedule' }).click();
    for (const client of [page, peer]) {
      await client.getByRole('searchbox').fill(row.inbound);
      await expect(assignment(client, stand.resourceId)).toBeVisible();
    }
    await assignment(page, stand.resourceId).click();
    const bar = card(page, stand);
    await expect(bar).toHaveAttribute('aria-pressed', 'true');
    await bar.dragTo(lane(page, busy));
    for (const client of [page, peer]) await expect(client.getByRole('alert')).toContainText(`${busy} is reserved`);
    await bar.dragTo(lane(page, free));
    await expect(page.getByRole('status')).toContainText(`to ${free}`);
    await expect(assignment(peer, free)).toBeVisible();
    await expect(peer.getByRole('alert')).toHaveCount(0);
    await page.getByRole('link', { name: 'Analytics' }).click();
    const decisions = page.getByRole('region', { name: 'Dispatch decisions' });
    await expect(decisions).toContainText(/Resource overlap [1-9]/);
    await expect(decisions).toContainText(/Accepted [1-9]/);
    const response = page.waitForResponse('**/api/replay');
    await page.getByRole('link', { name: 'Review dispatch history' }).click();
    const recording: Recording = await (await response).json();
    const correction = recording.actions.at(-1)!;
    expect(correction).toMatchObject({
      move: { bookingId: stand.id, target: free }, rejection: null, version: initial.version + 1,
    });
    const slider = page.getByRole('slider');
    await slider.press('End');
    if (correction.afterSequence < recording.lastSequence) {
      await page.getByRole('button', { name: 'Previous dispatch' }).click();
    }
    const log = page.getByRole('region', { name: 'Dispatch log' });
    await expect(log).toContainText(`${row.inbound} / ${row.outbound} → ${free}`);
    await expect(log).toContainText(`Accepted · v${correction.version}`);
    await slider.press('Home');
    await expect(log).toContainText('Frame plan v0');
    await expect(assignment(peer, free)).toBeVisible();
    expect((await readPlan()).version).toBe(correction.version);
  } finally {
    await context.close();
    await restore(request, [stand]);
  }
});

test('timeline moves and resizes one visit from exact edges after scrolling, or rolls back', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 1040 });
  const load = async (): Promise<Schedule> => (await request.get('/api/schedule')).json();
  const initial = await load();
  const all = initial.day!.bookings;
  const stand = all.find(b => b.kind === 'stand' && b.resourceId === 'A02' &&
    b.start > Date.parse(initial.modelTime!) + 3600000)!;
  const visit = all.filter(b => b.flightId === stand.flightId && b.originalArrival === stand.originalArrival);
  const fuel = visit.find(b => b.kind === 'fuel')!;
  const tug = visit.find(b => b.kind === 'tug')!;
  expect([stand, fuel, tug].map(b => (b.end - b.start) / 60000)).toEqual([32, 18, 4]);
  const expected = new Map(all.map(b => [b.id, { ...b }]));
  const patches: BookingChange[] = [];
  page.on('request', r => { if (r.method() === 'PATCH') patches.push(r.postDataJSON()); });
  await page.goto('/#timeline');
  const pane = page.getByRole('region', { name: 'Daily bookings' });
  let version = initial.version;

  async function gesture(
    b: Booking, zone: 'move' | 'start' | 'end', dx: number, rows = 0,
    result: 'ok' | 'noop' | 'cancel' | 'outside' | 'conflict' | 'scroll' = 'ok',
  ) {
    const bar = card(page, b);
    await bar.evaluate(el => el.scrollIntoView({ block: 'center', inline: 'center' }));
    await expect(bar).toBeInViewport({ ratio: 0.99 });
    const originalLabel = await bar.getAttribute('aria-label');
    const rect = (await bar.boundingBox())!;
    const tick = (await pane.locator('.time-scale span').first().boundingBox())!.width;
    const height = (await pane.locator('[data-lane]').first().boundingBox())!.height;
    await expect(bar.locator('svg')).toHaveCount(1);
    const icon = (await bar.locator('.booking-status .lucide-pencil').boundingBox())!;
    const byIcon = zone === 'move' && b.kind === 'tug';
    const x = byIcon ? icon.x + icon.width / 2
      : rect.x + (zone === 'start' ? 3 : zone === 'end' ? rect.width - 3 : rect.width / 2);
    const y = byIcon ? icon.y + icon.height / 2 : rect.y + rect.height / 2;
    const count = patches.length;
    await page.mouse.move(x, y);
    await expect(bar).toHaveCSS('cursor', zone === 'move' ? 'grab' : 'ew-resize');
    await expect(bar.locator('[class*="handle"], [data-handle]')).toHaveCount(0);
    await page.mouse.down();
    if (result === 'scroll') await pane.evaluate((el, delta) => { el.scrollLeft += delta; }, dx * tick);
    else await page.mouse.move(x + dx * tick, y + rows * height, { steps: 4 });
    if (result !== 'noop') {
      await expect(bar).toHaveClass(/dragging/);
      await expect(page.locator('.gantt-foot')).toContainText('Preview');
      const base = initial.visitTimes![`${stand.flightId}:${stand.originalArrival}`];
      const confirmed = expected.get(stand.id)!;
      const delta = b.kind === 'stand' ? dx * initial.day!.stepMs : 0;
      const arrival = base.arrival + confirmed.start - stand.start + (zone === 'end' ? 0 : delta);
      const departure = base.departure + confirmed.end - stand.end + (zone === 'start' ? 0 : delta);
      const info = await page.locator('.visit-info').innerText();
      for (const ms of [arrival, departure]) expect(info).toContain(`${new Date(ms).toISOString().slice(11, 19)} UTC`);
      const box = (await bar.boundingBox())!;
      const shift = result === 'scroll' || zone === 'end' ? 0 : dx * tick;
      expect(box.x).toBeCloseTo(rect.x + shift, 0);
      expect(box.y).toBeCloseTo(rect.y + (zone === 'move' ? rows * height : 0), 0);
      expect(box.width).toBeCloseTo(rect.width + (zone === 'move' ? 0 : zone === 'start' ? -dx : dx) * tick, 0);
    }
    expect(patches).toHaveLength(count);
    if (result === 'cancel') await page.keyboard.press('Escape');
    if (result === 'outside') await page.mouse.move(10, 10);
    if (result === 'cancel' || result === 'outside' || result === 'noop') {
      await page.mouse.up();
      await expect(bar).not.toHaveClass(/dragging/);
      await expect(bar).toHaveAttribute('aria-label', originalLabel!);
      await expect(page.locator('.gantt-foot')).not.toContainText('Preview');
      expect(patches).toHaveLength(count);
      return;
    }
    const response = page.waitForResponse(r => r.request().method() === 'PATCH');
    await page.mouse.up();
    expect((await response).status()).toBe(result === 'conflict' ? 409 : 200);
    const current = expected.get(b.id)!;
    const edit: BookingEdit = zone === 'move' ? { type: 'move', steps: dx } : { type: 'resize', edge: zone, steps: dx };
    if (edit.type === 'move' && rows) {
      const lanes = initial.lanes[b.kind];
      edit.resourceId = lanes[lanes.indexOf(current.resourceId) + rows];
    }
    expect(patches.slice(count)).toEqual([{ bookingId: b.id, version, edit }]);
    if (result === 'conflict') {
      await expect(page.getByRole('alert')).toContainText('reserved');
      expect((await bar.boundingBox())!.x).toBeCloseTo(rect.x, 0);
    } else {
      version++;
      if (edit.type === 'resize') current[edit.edge] += dx * 300000;
      else {
        current.resourceId = edit.resourceId ?? current.resourceId;
        for (const other of b.kind === 'stand' ? visit : [b]) {
          expected.get(other.id)!.start += dx * 300000;
          expected.get(other.id)!.end += dx * 300000;
        }
      }
      await expect(page.getByRole('status')).toBeVisible();
    }
    await expect(bar).toHaveAttribute('aria-pressed', 'true');
    const saved = await load();
    expect(saved.version).toBe(version);
    expect(new Map(saved.day!.bookings.map(item => [item.id, item]))).toEqual(expected);
  }

  await gesture(stand, 'move', 1, 0, 'cancel');
  await gesture(stand, 'move', 1, 0, 'outside');
  await gesture(stand, 'start', 1, 0, 'noop');
  await gesture(stand, 'end', -1, 0, 'noop');
  await gesture(stand, 'move', 1, 1, 'conflict');
  await gesture(stand, 'move', -1, 0, 'scroll');
  // The hint must not reflow the grid and turn horizontal input into a row change.
  await page.setViewportSize({ width: 690, height: 1040 });
  await gesture(stand, 'move', 1);
  await page.setViewportSize({ width: 1440, height: 1040 });
  await gesture(stand, 'move', 0, 4);
  await gesture(stand, 'move', 0, -4);
  await gesture(stand, 'move', 1, 4);
  await gesture(stand, 'move', -1, -4);
  await gesture(stand, 'start', -1, 1);
  await gesture(stand, 'end', 1);
  await page.getByRole('button', { name: 'Fuel trucks' }).click();
  await gesture(fuel, 'start', 1, 0, 'noop');
  await gesture(fuel, 'end', -1, 0, 'noop');
  await gesture(fuel, 'start', -1);
  await gesture(fuel, 'start', 1);
  await gesture(fuel, 'end', 1);
  await gesture(fuel, 'end', -1);
  await page.getByRole('button', { name: 'Tugs' }).click();
  await gesture(tug, 'start', 1, 0, 'noop');
  await gesture(tug, 'end', -1, 0, 'noop');
  await gesture(tug, 'move', -1);
  await gesture(tug, 'move', 1);
  await gesture(tug, 'start', -1);
  await gesture(tug, 'start', 1);
  await gesture(tug, 'end', 1);
  await gesture(tug, 'end', -1);
  await page.getByRole('button', { name: 'Stands' }).click();
  await gesture(stand, 'start', 1);
  await gesture(stand, 'end', -1);
  expect((await load()).day!.bookings).toEqual(all);
});

test('timeline keeps the grabbed version when another dispatcher reassigns that booking', async ({ page, request }) => {
  const initial: Schedule = await (await request.get('/api/schedule')).json();
  const stand = initial.day!.bookings.find(b => b.kind === 'stand' && b.resourceId === 'A02' &&
    b.start > Date.parse(initial.modelTime!) + 3600000)!;
  await page.goto('/#timeline');
  const bar = card(page, stand);
  await bar.evaluate(el => el.scrollIntoView({ block: 'center', inline: 'center' }));
  const box = (await bar.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 32, y);
  await expect(bar).toHaveClass(/dragging/);
  try {
    const data: BookingChange = {
      bookingId: stand.id, version: initial.version, edit: { type: 'move', resourceId: 'A06', steps: 0 },
    };
    expect((await request.patch('/api/schedule', { data })).status()).toBe(200);
    await expect(page.getByText(`Live · v${initial.version + 1}`)).toBeVisible();
    const response = page.waitForResponse(r => r.request().method() === 'PATCH');
    await page.mouse.up();
    const stale = await response;
    expect(stale.request().postDataJSON()).toEqual({ ...data, edit: { type: 'move', steps: 1 } });
    expect(stale.status()).toBe(409);
    await expect(page.getByRole('alert')).toContainText('schedule changed');
    await expect(bar).not.toHaveClass(/dragging/);
    await expect(page.getByLabel('Assigned to')).toHaveValue('A06');
    const current: Schedule = await (await request.get('/api/schedule')).json();
    expect(current.day!.bookings).toEqual(initial.day!.bookings.map(b => b.id === stand.id ? { ...b, resourceId: 'A06' } : b));
  } finally {
    await restore(request, [stand]);
  }
});

test.describe('touch timeline', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test('cancels a touch preview and moves a four-minute tug by touch without panning', async ({ page, request }) => {
    const initial: Schedule = await (await request.get('/api/schedule')).json();
    const tug = initial.day!.bookings.find(b => b.kind === 'tug' && b.resourceId === 'TUG-A03' &&
      b.start > Date.parse(initial.modelTime!) + 3600000)!;
    const patches: BookingChange[] = [];
    page.on('request', r => { if (r.method() === 'PATCH') patches.push(r.postDataJSON()); });
    await page.goto('/#timeline');
    await page.getByRole('button', { name: 'Tugs' }).click();
    const bar = card(page, tug);
    await bar.evaluate(el => el.scrollIntoView({ block: 'center', inline: 'center' }));
    await bar.tap();
    await expect(bar).toHaveAttribute('aria-pressed', 'true');
    const visit = initial.visitTimes![`${tug.flightId}:${tug.originalArrival}`];
    const info = page.locator('.visit-info');
    await expect(info).toContainText(`Arrival EK018 from DXB ${new Date(visit.arrival).toISOString().slice(11, 19)} UTC`);
    await expect(info).toContainText(`Departure EK019 to MAN ${new Date(visit.departure).toISOString().slice(11, 19)} UTC`);
    const selected = await info.innerText();
    expect(patches).toHaveLength(0);
    const pane = page.getByRole('region', { name: 'Daily bookings' });
    const left = await pane.evaluate(el => el.scrollLeft);
    const session = await page.context().newCDPSession(page);
    for (const action of ['cancel', 'left', 'right']) {
      const box = (await bar.boundingBox())!;
      const icon = (await bar.locator('.booking-status .lucide-pencil').boundingBox())!;
      const x = action === 'cancel' ? box.x + 4 : icon.x + icon.width / 2;
      const y = icon.y + icon.height / 2;
      const steps = action === 'right' ? 1 : -1;
      await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + 60 * steps, y }] });
      await expect(bar).toHaveClass(/dragging/);
      expect(await info.innerText()).toBe(selected);
      if (action === 'cancel') {
        expect((await bar.boundingBox())!.width).toBeCloseTo(box.width + 60, 0);
        await session.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
        await expect(bar).not.toHaveClass(/dragging/);
        expect(patches).toHaveLength(0);
      } else {
        const version = initial.version + patches.length;
        await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await expect(page.getByText(`Live · v${version + 1}`)).toBeVisible();
        expect(patches.at(-1)).toEqual({ bookingId: tug.id, version, edit: { type: 'move', steps } });
      }
      expect(await pane.evaluate(el => el.scrollLeft)).toBe(left);
      expect(await info.innerText()).toBe(selected);
    }
    await session.detach();
    expect(patches).toHaveLength(2);
    const final: Schedule = await (await request.get('/api/schedule')).json();
    expect(final.day!.bookings).toEqual(initial.day!.bookings);
  });
});

async function holdCard(client: Page, booking: Booking, steps: number) {
  const bar = card(client, booking);
  await bar.evaluate(el => el.scrollIntoView({ block: 'center', inline: 'center' }));
  await bar.click();
  const box = (await bar.boundingBox())!;
  const cell = (await client.locator('.time-scale span').first().boundingBox())!.width;
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await client.mouse.move(x, y);
  await client.mouse.down();
  if (steps) {
    await client.mouse.move(x + steps * cell, y);
    await expect(bar).toHaveClass(/dragging/);
  }
}

for (const [flight, start, steps] of [['F05', '19:55:10', -1], ['F04', '16:05:10', 0]] as const) {
  test(`peer overlap cannot change the held ${flight} tug drop`, async ({ page, browser, baseURL, request }) => {
    const load = async (): Promise<Schedule> => (await request.get('/api/schedule')).json();
    const initial = await load();
    const day = initial.day!;
    const tug = day.bookings.find(b => b.flightId === flight && b.kind === 'tug' &&
      new Date(b.start).toISOString().slice(11, 19) === start)!;
    const stand = day.bookings.find(b => b.flightId === 'F03' && b.kind === 'stand' &&
      b.start <= tug.start && b.end > tug.start)!;
    const context = await browser.newContext({ baseURL });
    const peer = await context.newPage();
    const writes: BookingChange[] = [];
    page.on('request', r => { if (r.method() === 'PATCH') writes.push(r.postDataJSON()); });
    try {
      await Promise.all([page.goto('/#timeline'), peer.goto('/#timeline')]);
      await page.getByRole('button', { name: 'Tugs' }).click();
      await holdCard(page, tug, steps);
      const bar = card(page, tug);
      const preview = await bar.getAttribute('aria-label');
      const grid = page.getByRole('region', { name: 'Daily bookings' });
      const rect = await grid.boundingBox();
      await expect(page.getByRole('alert')).toHaveCount(0);
      const rejected = peer.waitForResponse(r => r.request().method() === 'PATCH');
      await card(peer, stand).dragTo(lane(peer, 'A04'));
      expect((await rejected).status()).toBe(409);
      await expect(page.getByRole('alert')).toContainText('A04 is reserved');
      await expect(bar).toHaveAttribute('aria-label', preview!);
      const held = await grid.boundingBox();
      await page.mouse.up();
      if (steps) await expect(page.getByRole('status')).toBeVisible();
      const current = await load();
      expect(writes).toEqual(steps ? [{ bookingId: tug.id, version: initial.version, edit: { type: 'move', steps } }] : []);
      expect(held).toEqual(rect);
      expect(current.version).toBe(initial.version + (steps ? 1 : 0));
      expect(current.day!.bookings.find(b => b.id === tug.id)).toEqual({
        ...tug, start: tug.start + steps * day.stepMs, end: tug.end + steps * day.stepMs,
      });
      await expect(bar).toHaveAttribute('aria-label', preview!);
    } finally {
      await context.close();
      const state = await load();
      const saved = state.day!.bookings.find(b => b.id === tug.id)!;
      if (saved.start !== tug.start || saved.resourceId !== tug.resourceId) {
        const data = { bookingId: tug.id, version: state.version, edit: {
          type: 'move', steps: (tug.start - saved.start) / day.stepMs, resourceId: tug.resourceId,
        } };
        expect((await request.patch('/api/schedule', { data })).status()).toBe(200);
      }
    }
  });
}

test('stale tug notifications describe the captured proposal on both clients', async ({ page, browser, baseURL, request }) => {
  const initial: Schedule = await (await request.get('/api/schedule')).json();
  const tug = initial.day!.bookings.find(b => b.flightId === 'F02' && b.kind === 'tug' &&
    new Date(b.start).toISOString().slice(11, 19) === '17:45:10')!;
  const context = await browser.newContext({ baseURL });
  const peer = await context.newPage();
  try {
    for (const client of [page, peer]) {
      await client.goto('/#timeline');
      await client.getByRole('button', { name: 'Tugs' }).click();
    }
    await holdCard(page, tug, -1);
    const grid = page.getByRole('region', { name: 'Daily bookings' });
    const rect = await grid.boundingBox();
    await card(peer, tug).dragTo(lane(peer, 'TUG-A03'));
    await expect(page.getByText(`Live · v${initial.version + 1}`)).toBeVisible();
    expect(await grid.boundingBox()).toEqual(rect);
    await expect(card(page, tug)).toHaveAccessibleName(/on TUG-A02 · 17:40:10/);
    const dropped = page.waitForResponse(r => r.request().method() === 'PATCH');
    await page.mouse.up();
    const response = await dropped;
    expect(response.status()).toBe(409);
    const { schedule } = await response.json();
    expect(schedule.version).toBe(initial.version + 1);
    expect(schedule.rejection.move).toMatchObject({ bookingId: tug.id, version: initial.version, target: 'TUG-A02' });
    for (const client of [page, peer]) {
      await expect(client.getByRole('alert')).toContainText('17:40:10 UTC on TUG-A02 rejected');
      await expect(card(client, tug)).toHaveAccessibleName(/on TUG-A03 · 17:45:10/);
    }
    const recording: Recording = await (await request.get('/api/replay')).json();
    expect(recording.actions.at(-1)).toMatchObject({
      rejection: 'stale', move: { target: 'TUG-A02' }, proposed: { resourceId: 'TUG-A02', start: tug.start - 300000 },
    });
    const explicit = await request.patch('/api/schedule', { data: {
      bookingId: tug.id, version: initial.version, edit: { type: 'move', steps: -1, resourceId: 'TUG-A04' },
    } });
    expect(explicit.status()).toBe(409);
    for (const client of [page, peer]) await expect(client.getByRole('alert')).toContainText('on TUG-A04 rejected');
  } finally {
    await context.close();
    await restore(request, [tug]);
  }
});

test('a held tug drop is stale when another dispatcher moves its stand across midnight', async ({
  page, browser, baseURL, request,
}) => {
  const initial: Schedule = await (await request.get('/api/schedule')).json();
  const day = initial.day!;
  const tug = day.bookings.find(b => b.flightId === 'F06' && b.kind === 'tug' &&
    new Date(b.start).toISOString().slice(11, 19) === '23:45:10')!;
  const stand = day.bookings.find(b => b.flightId === tug.flightId && b.originalArrival === tug.originalArrival &&
    b.kind === 'stand')!;
  const replay = async (): Promise<Recording> => (await request.get('/api/replay')).json();
  const analytics = async (): Promise<Analytics> => (await request.get('/api/analytics')).json();
  const before = await analytics();
  const count = (await replay()).actions.length;
  const context = await browser.newContext({ baseURL });
  const peer = await context.newPage();
  const version = initial.version + 1;
  try {
    await Promise.all([page.goto('/#timeline'), peer.goto('/#timeline')]);
    await page.getByRole('button', { name: 'Tugs' }).click();
    await holdCard(page, tug, -1);
    await holdCard(peer, stand, 3);
    const accepted = peer.waitForResponse(r => r.request().method() === 'PATCH');
    await peer.mouse.up();
    expect((await accepted).status()).toBe(200);
    // The WebSocket update has reached A, but the pointer still owns the old card.
    await expect(page.getByText(`Live · v${version}`)).toBeVisible();
    await expect(card(page, tug)).toHaveClass(/dragging/);
    const dropped = page.waitForResponse(r => r.request().method() === 'PATCH');
    await page.mouse.up();
    const response = await dropped;
    const change = { bookingId: tug.id, version: initial.version, edit: { type: 'move', steps: -1 } };
    expect(response.request().postDataJSON()).toEqual(change);
    expect(response.status()).toBe(409);
    expect((await response.json()).conflict.code).toBe('stale');
    for (const client of [page, peer]) await expect(client.getByRole('alert')).toContainText('schedule changed');
    await expect(card(page, tug)).toHaveCount(0);
    for (const data of [
      { ...change, version }, { ...change, bookingId: `${tug.id}0` },
      { ...change, edit: { ...change.edit, resourceId: 'A01' } },
      { ...change, edit: { ...change.edit, steps: '-1' } },
    ]) expect((await request.patch('/api/schedule', { data })).status()).toBe(400);
    const current: ScheduleSnapshot = await (await request.get('/api/schedule')).json();
    expect(current.version).toBe(version);
    expect(current.day!.bookings.some(b => b.id === tug.id)).toBe(false);
    expect(current.rejection).toMatchObject({ move: change, conflict: { code: 'stale' } });
    expect((await replay()).actions.slice(count)).toMatchObject([
      { version, rejection: null, move: { bookingId: stand.id, edit: { steps: 3 } } },
      { version, rejection: 'stale', move: change, before: tug, proposed: { start: tug.start - day.stepMs } },
    ]);
    expect(await analytics()).toMatchObject({
      accepted: before.accepted + 1, rejected: { ...before.rejected, stale: before.rejected.stale + 1 },
    });
  } finally {
    await context.close();
  }
});
