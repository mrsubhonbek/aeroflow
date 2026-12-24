import { expect, test, type Route } from '@playwright/test';
import type { Schedule, ScheduleSnapshot } from '@aeroflow/shared';

const clock = (ms: number) => new Date(ms).toISOString().slice(11, 19);

test('timeline shows the selected visit, not the current rotation or booking times', async ({ page }) => {
  const writes: string[] = [];
  page.on('request', r => { if (r.method() === 'PATCH') writes.push(r.url()); });
  let send!: (schedule: Schedule) => void;
  await page.routeWebSocket('**/ws/schedule', socket => {
    send = schedule => socket.send(JSON.stringify(schedule));
  });
  const response = page.waitForResponse('**/api/schedule');
  await page.goto('/#timeline');
  const schedule: Schedule = await (await response).json();
  const day = schedule.day!;
  const arrival = day.start + (7 * 3600 + 58 * 60 + 10) * 1000;
  const stand = (time: number) => page.locator(`[data-booking="F01:stand:${time}"]`);
  const current = stand(arrival);
  const next = stand(arrival + schedule.cycleSeconds * 1000);
  const foot = page.locator('.gantt-foot');
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await current.evaluate(el => el.scrollIntoView({ block: 'center', inline: 'center' }));
    await current.click();
    const text = (await current.innerText()).replace(/\s+/g, ' ');
    expect(text).toBe('ARR BA284 LHR 07:58:10 DEP BA285 JFK 08:46:10');
    await expect(foot).toContainText('Arrival BA284 from LHR 07:58:10 UTC');
    await expect(foot).toContainText('Departure BA285 to JFK 08:46:10 UTC');
    await expect(foot).toContainText('Booking 08:06:10 – 08:38:10 UTC');
    await expect(foot).toContainText('Status');
    await next.press('Enter');
    await expect(next).toHaveAttribute('aria-pressed', 'true');
    await expect(foot).toContainText('Arrival BA284 from LHR 09:18:10 UTC');
    await expect(foot).toContainText('Departure BA285 to JFK 10:06:10 UTC');
    await current.press('Space');
    for (const [name, text, interval] of [
      ['Fuel trucks', 'BA284 LHR BA285 JFK', '08:05:10 – 08:23:10'],
      ['Tugs', 'BA285', '08:35:10 – 08:39:10'],
    ]) {
      await page.getByRole('button', { name }).click();
      const selected = page.locator('[data-booking][aria-pressed=true]');
      expect((await selected.innerText()).replace(/\s+/g, ' ')).toBe(text);
      await expect(foot).toContainText('Arrival BA284 from LHR 07:58:10 UTC');
      await expect(foot).toContainText('Departure BA285 to JFK 08:46:10 UTC');
      await expect(foot).toContainText(`Booking ${interval} UTC`);
      await expect(selected).toHaveAccessibleName(/Arrival BA284 from LHR 07:58:10 UTC · Departure BA285 to JFK 08:46:10 UTC/);
    }
    await page.getByRole('button', { name: 'Stands' }).click();
  }
  const visitTimes = { ...schedule.visitTimes };
  delete visitTimes[`F01:${arrival}`];
  send({ ...schedule, version: schedule.version + 1, visitTimes });
  await expect(foot).toContainText('Arrival BA284 from LHR Time unavailable');
  await expect(foot).toContainText('Departure BA285 to JFK Time unavailable');
  await expect(current).toHaveAccessibleName(/Arrival BA284 from LHR Time unavailable/);
  await expect(foot).toContainText('Booking 08:06:10 – 08:38:10 UTC');
  expect(writes).toEqual([]);
});

test('a visit spanning midnight shows the day offset relative to the displayed UTC grid', async ({ page }) => {
  let send!: (schedule: Schedule) => void;
  await page.routeWebSocket('**/ws/schedule', socket => {
    send = schedule => socket.send(JSON.stringify(schedule));
  });
  const response = page.waitForResponse('**/api/schedule');
  await page.goto('/#timeline');
  const schedule: Schedule = await (await response).json();
  const day = schedule.day!;
  const ms = day.end - day.start;
  const late = day.bookings.find(b => b.kind === 'stand' && b.end > day.end)!;
  const key = `${late.flightId}:${late.originalArrival}`;
  const times = schedule.visitTimes![key];
  const card = page.locator(`[data-booking="${late.id}"]`);
  const foot = page.locator('.visit-info');
  await card.click();
  await expect(foot).toContainText(`${clock(times.departure)} (+1d) UTC`);
  await expect(card).toHaveAccessibleName(/\(\+1d\) UTC/);
  // The next day's first clipped booking is the same visit, not the next rotation.
  const bookings = day.bookings.filter(b => b.end > day.end);
  const visitTimes = Object.fromEntries(bookings.map(b => {
    const key = `${b.flightId}:${b.originalArrival}`;
    return [key, schedule.visitTimes![key]];
  }));
  send({ ...schedule, modelTime: new Date(day.end).toISOString(), visitTimes,
    day: { ...day, start: day.end, end: day.end + ms, bookings } });
  await expect(foot).toContainText(`${clock(times.arrival)} (−1d) UTC`);
  await expect(foot).toContainText(`${clock(times.departure)} UTC`);
  await expect(card).toHaveAccessibleName(/Arrival .* \(−1d\) UTC · Departure/);
  await expect(page.locator('.booking-range')).toContainText(`${clock(late.start)} (−1d) – ${clock(late.end)} UTC`);
});

test('a clock update cancels a held diagonal drag instead of silently reassigning an active booking', async ({ page }) => {
  const writes: string[] = [];
  page.on('request', r => { if (r.method() === 'PATCH') writes.push(r.url()); });
  let send!: (schedule: Schedule) => void;
  let disconnect!: () => Promise<void>;
  await page.routeWebSocket('**/ws/schedule', socket => {
    send = schedule => socket.send(JSON.stringify(schedule));
    disconnect = () => socket.close();
  });
  const response = page.waitForResponse('**/api/schedule');
  await page.goto('/#timeline');
  const schedule: Schedule = await (await response).json();
  const day = schedule.day!;
  const stand = day.bookings.find(b => b.kind === 'stand' && b.resourceId === 'A02' &&
    b.start > Date.parse(schedule.modelTime!) + 600000)!;
  const bar = page.locator(`[data-booking="${stand.id}"]`);
  await bar.evaluate(el => el.scrollIntoView({ block: 'center', inline: 'center' }));
  await bar.click();
  const icon = bar.locator('.booking-status svg');
  await expect(icon).toHaveClass(/lucide-pencil/);
  await expect(bar).toHaveAccessibleName(/Upcoming — Move or resize$/);
  const box = (await bar.boundingBox())!;
  const dy = (await page.locator('[data-lane]').first().boundingBox())!.height;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 32, y + dy);
  await expect(bar).toHaveClass(/dragging/);
  send({ ...schedule, modelTime: new Date(stand.start).toISOString() });
  await expect(bar).not.toHaveClass(/dragging/);
  await page.mouse.up();
  await expect(page.locator('.gantt-foot')).toContainText('Active');
  await expect(icon).toHaveClass(/lucide-move-vertical/);
  await expect(bar).toHaveAccessibleName(/Active — Change resource only$/);
  await expect(page.getByLabel('Assigned to')).toHaveValue(stand.resourceId);
  const cell = (await page.locator('.time-scale span').first().boundingBox())!.width;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + cell, y);
  await expect(bar).not.toHaveClass(/dragging/);
  await page.mouse.up();
  expect(writes).toEqual([]);
  send({ ...schedule, modelTime: new Date(stand.end).toISOString() });
  await expect(page.getByLabel('Assigned to')).toBeDisabled();
  await expect(page.locator('.gantt-foot')).toContainText('Completed');
  await expect(icon).toHaveClass(/lucide-lock/);
  await expect(bar).toHaveAccessibleName(/Completed — Read-only$/);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + cell, y + dy);
  await expect(bar).not.toHaveClass(/dragging/);
  await page.mouse.up();
  send(schedule);
  await expect(bar).toHaveAttribute('data-editable', 'false');
  const next = day.bookings.find(b => b.kind === 'stand' && b.start > stand.end)!;
  const upcoming = page.locator(`[data-booking="${next.id}"]`);
  await expect(upcoming).toHaveAttribute('data-editable', 'true');
  await disconnect();
  await expect(page.locator('[data-booking][data-editable=true]')).toHaveCount(0);
  await expect(page.locator('.booking-status .lucide-lock')).toHaveCount(day.bookings.filter(b => b.kind === 'stand').length);
  await expect(upcoming).toHaveAccessibleName(/Editing paused until reconnected$/);
  await expect(upcoming).toHaveAttribute('data-editable', 'true');
  await expect(upcoming.locator('.booking-status svg')).toHaveClass(/lucide-pencil/);
  await expect(upcoming).toHaveAccessibleName(/Upcoming — Move or resize$/);
  expect(writes).toEqual([]);
});

test('timeline locks the cards while a booking is being saved', async ({ page }) => {
  await page.goto('/#timeline');
  const bar = page.locator('[data-booking][aria-label$="Upcoming — Move or resize"]').first();
  await bar.click();
  const selected = page.locator('[data-booking][aria-pressed=true]');
  const resource = page.getByLabel('Assigned to');
  const current = await resource.inputValue();
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/schedule', async route => {
    await pending;
    await route.abort();
  });
  try {
    await resource.selectOption(current === 'A01' ? 'A02' : 'A01');
    await expect(selected).toHaveAccessibleName(/Saving booking…$/);
    await expect(selected.locator('.booking-status svg')).toHaveClass(/lucide-lock/);
    await expect(page.locator('.booking-status svg:not(.lucide-lock)')).toHaveCount(0);
  } finally {
    release();
  }
  await expect(selected.locator('.booking-status svg')).toHaveClass(/lucide-pencil/);
  await expect(selected).toHaveAccessibleName(/Upcoming — Move or resize$/);
});

for (const [gesture, steps, rows, first] of [
  ['horizontal', 1, 0, 'HTTP'], ['vertical', 0, 4, 'WS'], ['diagonal', 1, 4, 'HTTP'],
  ['resize', -1, 0, 'WS'], ['resize end', 1, 0, 'HTTP'], ['overlap', 1, 1, '409'], ['offline', 1, 0, 'abort'],
] as const) {
  test(`timeline holds every frame until confirmation: ${gesture}, ${first} first`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1040 });
    let send!: (snapshot: Schedule) => void;
    await page.routeWebSocket('**/ws/schedule', socket => {
      send = snapshot => socket.send(JSON.stringify(snapshot));
    });
    const response = page.waitForResponse('**/api/schedule');
    await page.goto('/#timeline');
    const schedule: ScheduleSnapshot = await (await response).json();
    const day = schedule.day!;
    const stand = day.bookings.find(b => b.kind === 'stand' && b.resourceId === 'A02' &&
      b.start > Date.parse(schedule.modelTime!) + 3600000)!;
    const bar = page.locator(`[data-booking="${stand.id}"]`);
    await bar.evaluate(el => el.scrollIntoView({ block: 'center', inline: 'center' }));
    const patches: Route[] = [];
    await page.route('**/api/schedule', route => { patches.push(route); });
    const box = (await bar.boundingBox())!;
    const tick = (await page.locator('.time-scale span').first().boundingBox())!.width;
    const height = (await page.locator('[data-lane]').first().boundingBox())!.height;
    const edge = gesture === 'resize' ? 'start' : gesture === 'resize end' ? 'end' : undefined;
    const x = box.x + (edge === 'start' ? 3 : edge === 'end' ? box.width - 3 : box.width / 2);
    const y = box.y + box.height / 2;
    const key = `${stand.flightId}:${stand.originalArrival}`;
    const times = schedule.visitTimes![key];
    const delta = steps * day.stepMs;
    const start = stand.start + (edge === 'end' ? 0 : delta);
    const end = stand.end + (edge === 'start' ? 0 : delta);
    const updated = { arrival: times.arrival + (start - stand.start), departure: times.departure + (end - stand.end) };
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + steps * tick, y + rows * height);
    await expect(bar).toHaveClass(/dragging/);

    // Sample from the very first paint after release. Notices can move the whole
    // grid, and moving to another lane can replace the original DOM node.
    const capture = await page.evaluateHandle(id => {
      const read = () => {
        const grid = document.querySelector('.gantt-scroll')!.getBoundingClientRect();
        const card = document.querySelector<HTMLElement>(`[data-booking="${id}"]`)!;
        const rect = card.getBoundingClientRect();
        return {
          x: rect.x - grid.x, y: rect.y - grid.y, width: rect.width,
          time: document.querySelector('.gantt-foot .booking-range')!.textContent,
          visit: document.querySelector('.gantt-foot .visit-info')!.textContent,
          card: card.innerText,
          resource: document.querySelector<HTMLSelectElement>('.gantt-foot select')!.value,
        };
      };
      const version = document.querySelector('.sync-state')!.textContent;
      const frames: ReturnType<typeof read>[] = [];
      function sample() {
        if (document.querySelector('.sync-state')!.textContent !== version ||
          document.querySelector('.gantt-head p')!.textContent !== 'Saving booking…') return;
        frames.push(read());
        requestAnimationFrame(sample);
      }
      document.addEventListener('pointerup', () => requestAnimationFrame(sample), { once: true });
      return { preview: read(), frames, read };
    }, stand.id);
    await page.mouse.up();
    await expect.poll(() => patches.length).toBe(1);
    const resourceId = schedule.lanes.stand[schedule.lanes.stand.indexOf(stand.resourceId) + rows];
    const edit = edge ? { type: 'resize', edge, steps }
      : { type: 'move', steps, ...(rows ? { resourceId } : {}) };
    expect(patches[0].request().postDataJSON()).toEqual({ bookingId: stand.id, version: schedule.version, edit });
    await expect(bar).not.toHaveClass(/dragging/);
    await expect(bar.locator('.booking-status .lucide-lock')).toBeVisible();
    const ticked = { ...schedule, modelTime: new Date(Date.parse(schedule.modelTime!) + 10000).toISOString() };
    send(ticked);
    if (gesture === 'horizontal') {
      await page.mouse.down();
      await page.mouse.move(x + 2 * tick, y);
      await page.mouse.up();
    }
    await expect.poll(() => capture.evaluate(c => c.frames.length)).toBeGreaterThan(5);
    const preview = await capture.evaluate(c => c.preview);
    expect(preview.resource).toBe(resourceId);
    expect(preview.time).toContain(`${clock(start)} – ${clock(end)} UTC`);
    for (const time of [updated.arrival, updated.departure]) {
      expect(preview.visit).toContain(`${clock(time)} UTC`);
      expect(preview.card).toContain(clock(time));
    }

    const patch = patches[0];
    if (first === 'abort' || first === '409') {
      if (first === 'abort') await patch.abort();
      else {
        const conflict = { code: 'overlap', message: 'Already reserved' };
        const id = String(Number(schedule.rejection?.id ?? 0) + 1);
        const move = { ...patch.request().postDataJSON(), flightId: stand.flightId, kind: stand.kind, target: resourceId };
        await patch.fulfill({ status: 409, json: { conflict, schedule: { ...ticked, rejection: { id, conflict, move } } } });
      }
      await expect(page.getByRole('alert')).toContainText(first === 'abort' ? 'Could not confirm' : 'Already reserved');
      await expect(page.getByLabel('Assigned to')).toHaveValue(stand.resourceId);
      expect((await bar.boundingBox())!.x).toBeCloseTo(box.x, 1);
      for (const time of [times.arrival, times.departure]) {
        await expect(page.locator('.visit-info')).toContainText(`${clock(time)} UTC`);
        expect(await bar.innerText()).toContain(clock(time));
      }
    } else {
      const plan = (version: number, resourceId: string, shift = 0) => ({ ...ticked, version, rejection: undefined,
        visitTimes: { ...schedule.visitTimes, [key]: { arrival: updated.arrival + shift, departure: updated.departure + shift } },
        day: { ...day, bookings: day.bookings.map(b => b.id === stand.id
          ? { ...stand, resourceId, start: start + shift, end: end + shift } : b) } });
      const confirmed = plan(schedule.version + 1, resourceId);
      if (first === 'WS') send(confirmed);
      else await patch.fulfill({ json: { schedule: confirmed } });
      await expect(page.getByText(`Live · v${confirmed.version}`)).toBeVisible();
      expect(await capture.evaluate(c => c.read())).toEqual(preview);
      if (first === 'WS') {
        // A second dispatcher changes the same booking before our HTTP reply.
        send(plan(confirmed.version + 1, 'A07', day.stepMs));
        await expect(page.getByLabel('Assigned to')).toHaveValue('A07');
        await expect(page.locator('.visit-info')).toContainText(`${clock(updated.arrival + day.stepMs)} UTC`);
        await patch.fulfill({ json: { schedule: confirmed } });
      } else send(confirmed);
    }
    await expect(bar.locator('.booking-status .lucide-pencil')).toBeVisible();
    if (first === 'WS') {
      await expect(page.getByLabel('Assigned to')).toHaveValue('A07');
      for (const time of [updated.arrival, updated.departure]) {
        await expect(page.locator('.visit-info')).toContainText(`${clock(time + day.stepMs)} UTC`);
        expect(await bar.innerText()).toContain(clock(time + day.stepMs));
      }
    }
    for (const frame of await capture.evaluate(c => c.frames)) expect(frame).toEqual(preview);
    expect(patches).toHaveLength(1);
  });
}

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
  const response = page.waitForResponse('**/api/schedule');
  await page.goto('/#schedule');
  const schedule: Schedule = await (await response).json();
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
  const row = schedule.rows.find(r => r.inbound === 'BA284')!;
  const fuel = schedule.day!.bookings.find(b =>
    b.flightId === row.flightId && b.originalArrival === Date.parse(row.arrivalTime) && b.kind === 'fuel')!;
  const selected = page.locator(`[data-booking="${fuel.id}"]`);
  await expect(selected).toHaveAttribute('aria-pressed', 'true');
  await expect(selected).toHaveAccessibleName(/BA284 \/ BA285/);
  await expect(selected).toBeInViewport({ ratio: 0.99 });
  await expect(page.getByLabel('Assigned to')).toHaveValue(fuel.resourceId);
  await expect.poll(() => page.workers().length).toBe(0);
  await page.getByRole('link', { name: 'Flight Schedule' }).click();
  await expect(search).toHaveValue('lhr BA284');
  await expect(page.getByLabel('Sort by')).toHaveValue('origin');
  await expect(table).toHaveAttribute('aria-rowcount', '2');
  await search.fill('LHR');
  await page.getByLabel('Rotation type').selectOption('forecast');
  await expect(table).toHaveAttribute('aria-rowcount', '12500');
  const pane = table.getByRole('rowgroup');
  await pane.evaluate(el => { el.scrollTop = el.scrollHeight / 2; });
  const middle = pane.locator('[aria-rowindex="6252"]');
  await expect(middle).toBeInViewport();
  await page.getByRole('link', { name: 'Resource Timeline' }).click();
  await expect(selected).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('link', { name: 'Flight Schedule' }).click();
  await expect(search).toHaveValue('LHR');
  await expect(middle).toBeInViewport();
});

test('daily timeline covers 288 UTC cells, clips midnight and selects exact cards after scrolling', async ({ page }) => {
  // Keep the GET clock fixed without simulating a dead connection on a slow run.
  let heartbeat!: () => void;
  await page.routeWebSocket('**/ws/schedule', socket => {
    heartbeat = () => socket.send(JSON.stringify(schedule));
  });
  const response = page.waitForResponse('**/api/schedule');
  await page.goto('/#timeline');
  const schedule: Schedule = await (await response).json();
  const day = schedule.day!;
  const now = Date.parse(schedule.modelTime!);
  const pane = page.getByRole('region', { name: 'Daily bookings' });
  const ticks = pane.locator('.time-scale span');
  await expect(ticks).toHaveCount(288);
  expect(await ticks.evaluateAll(nodes => nodes.map(n => n.getAttribute('title')))).toEqual(
    Array.from({ length: 288 }, (_, i) => new Date(i * 300000).toISOString().slice(11, 16)));
  await expect(pane.getByText('24:00', { exact: true })).toBeVisible();
  const stands = day.bookings.filter(b => b.kind === 'stand');
  expect(stands.filter(b => b.start >= day.start)).toHaveLength(144);
  const before = stands.find(b => b.start < day.start)!;
  const noon = day.start + 12 * 3600000;
  const middle = stands.find(b => Math.abs((b.start + b.end) / 2 - noon) < 300000)!;
  const after = stands.find(b => b.end > day.end)!;
  const card = (id: string) => pane.locator(`[data-booking="${id}"]`);
  for (const width of [1440, 390]) {
    heartbeat();
    await page.setViewportSize({ width, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    for (const [part, booking] of [[0, before], [0.5, middle], [1, after]] as const) {
      await pane.evaluate((el, part) => { el.scrollLeft = (el.scrollWidth - el.clientWidth) * part; }, part);
      const current = card(booking.id);
      await current.click();
      await expect(current).toHaveAttribute('aria-pressed', 'true');
      await expect(pane.locator('[aria-pressed=true]')).toHaveCount(1);
      await expect(page.getByLabel('Assigned to')).toHaveValue(booking.resourceId);
      const foot = page.locator('.gantt-foot');
      for (const time of [booking.start, booking.end]) {
        await expect(foot).toContainText(new Date(time).toISOString().slice(11, 19));
      }
      if (part !== 0.5) await expect(foot).toContainText(part === 0 ? '−1d' : '+1d');
      if (part === 0) await expect(page.getByLabel('Assigned to')).toBeDisabled();
      const position = await pane.evaluate(el => ({
        left: el.scrollLeft, limit: el.scrollWidth - el.clientWidth,
        label: el.querySelector('.lane-name')!.getBoundingClientRect().left - el.getBoundingClientRect().left,
      }));
      expect(position.label).toBeCloseTo(0, 0);
      expect(Math.abs(position.left - part * position.limit)).toBeLessThan(2);
    }
    await pane.evaluate(el => { el.scrollTop = el.scrollHeight; });
    const sticky = await pane.evaluate(el => ({
      top: el.querySelector('.gantt-axis')!.getBoundingClientRect().top - el.getBoundingClientRect().top,
      scroll: el.scrollTop,
    }));
    expect(sticky.scroll).toBeGreaterThan(0);
    expect(sticky.top).toBeCloseTo(0, 0);
    await expect(ticks.last()).toBeInViewport({ ratio: 0.99 });
  }
  for (const [name, kind] of [['Stands', 'stand'], ['Fuel trucks', 'fuel'], ['Tugs', 'tug']] as const) {
    await page.getByRole('button', { name }).click();
    const bookings = day.bookings.filter(b => b.kind === kind);
    const related = bookings.find(b => b.flightId === after.flightId && b.originalArrival === after.originalArrival);
    if (related) await expect(card(related.id)).toHaveAttribute('aria-pressed', 'true');
    else {
      await expect(pane.locator('[aria-pressed=true]')).toHaveCount(0);
      await expect(page.locator('.gantt-foot')).toContainText('outside the displayed UTC day');
    }
    const bars = pane.locator('[data-booking]');
    await expect(bars).toHaveCount(bookings.length);
    await expect(bars.locator('svg')).toHaveCount(bookings.length);
    await expect(bars.locator('[class*="handle"], [data-handle]')).toHaveCount(0);
    for (const width of [1440, 390]) {
      heartbeat();
      await page.setViewportSize({ width, height: 844 });
      const { tick, geometry } = await pane.evaluate(el => {
        const tick = el.querySelector('.time-scale span')!.getBoundingClientRect();
        const geometry = Array.from(el.querySelectorAll('[data-booking]'), node => {
          const rect = node.getBoundingClientRect();
          const icon = node.querySelector('.booking-status svg')!;
          const mark = icon.getBoundingClientRect();
          const text = node.querySelector('.booking-flights')!.getBoundingClientRect();
          const lines = Array.from(node.querySelectorAll('.booking-flights > span'), span => span.getBoundingClientRect());
          return {
            id: node.getAttribute('data-booking'), x: rect.x - tick.x, width: rect.width,
            icon: icon.getAttribute('class'), pointer: getComputedStyle(icon).pointerEvents,
            markX: mark.x - rect.x, markWidth: mark.width,
            title: node.getAttribute('title'), label: node.getAttribute('aria-label'),
            fits: node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight &&
              (rect.width < 40 ? !text.width : text.width > 0 && (text.left >= mark.right || text.top >= mark.bottom)) &&
              (rect.width < 68 || lines[0].bottom <= lines[1].top),
          };
        });
        return { tick: tick.width, geometry };
      });
      expect(tick).toBeGreaterThan(0);
      expect(new Set(geometry.map(g => g.id)).size).toBe(bookings.length);
      expect(geometry.filter(g => !g.fits)).toEqual([]);
      const stamp = (ms: number) => clock(ms) + (ms < day.start ? ' (−1d)' : ms >= day.end ? ' (+1d)' : '');
      expect(geometry.filter(g => {
        const b = bookings.find(b => b.id === g.id)!;
        const row = schedule.rows.find(r => r.flightId === b.flightId)!;
        const times = schedule.visitTimes![`${b.flightId}:${b.originalArrival}`];
        return !g.label?.includes(`Arrival ${row.inbound} from ${row.origin} ${stamp(times.arrival)} UTC`) ||
          !g.label.includes(`Departure ${row.outbound} to ${row.destination} ${stamp(times.departure)} UTC`) ||
          !g.label.includes(`${stamp(b.start)} – ${stamp(b.end)} UTC`);
      })).toEqual([]);
      for (const g of geometry) {
        const b = bookings.find(b => b.id === g.id)!;
        const left = Math.max(day.start, b.start) - day.start;
        const right = Math.min(day.end, b.end) - day.start;
        expect(Math.abs(g.x - tick * left / 300000)).toBeLessThan(0.1);
        expect(Math.abs(g.width - tick * (right - left) / 300000)).toBeLessThan(0.1);
        const [icon, status] = b.end <= now ? ['lock', 'Completed — Read-only']
          : b.start <= now ? ['move-vertical', 'Active — Change resource only'] : ['pencil', 'Upcoming — Move or resize'];
        expect(g.icon).toContain(`lucide-${icon}`);
        expect(g.title).toBe(g.label);
        expect(g.label).toContain(`on ${b.resourceId} ·`);
        expect(g.label).toContain(`UTC · ${status}`);
        expect(g.pointer).toBe('none');
        expect(g.markWidth).toBeGreaterThan(0);
        const edge = b.start > now ? Math.min(12, g.width / 4) : 0;
        expect(g.markX).toBeGreaterThanOrEqual(edge - 0.1);
        expect(g.markX + g.markWidth).toBeLessThanOrEqual(g.width - edge + 0.1);
        if (g.width < 50) expect(g.markX + g.markWidth / 2).toBeCloseTo(g.width / 2, 0);
      }
    }
  }
});
