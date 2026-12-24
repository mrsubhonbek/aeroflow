import { expect, test } from '@playwright/test';
import type { Schedule } from '@aeroflow/shared';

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
  // Compare both viewports to the same GET clock, even across a phase boundary.
  await page.routeWebSocket('**/ws/schedule', () => {});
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
      await page.setViewportSize({ width, height: 844 });
      const { tick, geometry } = await pane.evaluate(el => {
        const tick = el.querySelector('.time-scale span')!.getBoundingClientRect();
        const geometry = Array.from(el.querySelectorAll('[data-booking]'), node => {
          const rect = node.getBoundingClientRect();
          const icon = node.querySelector('.booking-status svg')!;
          const mark = icon.getBoundingClientRect();
          return {
            id: node.getAttribute('data-booking'), x: rect.x - tick.x, width: rect.width,
            icon: icon.getAttribute('class'), pointer: getComputedStyle(icon).pointerEvents,
            markX: mark.x - rect.x, markWidth: mark.width,
            title: node.getAttribute('title'), label: node.getAttribute('aria-label'),
          };
        });
        return { tick: tick.width, geometry };
      });
      expect(tick).toBeGreaterThan(0);
      expect(new Set(geometry.map(g => g.id)).size).toBe(bookings.length);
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
