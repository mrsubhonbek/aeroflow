import { expect, test } from 'vitest';
import type { Lane, Plan } from '@aeroflow/shared';
import { applyMove, initialPlan, scheduleFor } from '../src/simulation/allocations';
import { bookingDay, bookingsBetween, proposeBookingEdit } from '../src/simulation/bookings';
import { demo } from '../src/simulation/demo';
import { nextFrame } from '../src/simulation/engine';

const now = demo.startTime;
const plan = initialPlan(demo);
const day = bookingDay(demo, plan, now);
const utc = (time: string) => Date.parse(`2026-01-01T${time}Z`);
const minute = 60_000;

function rotation(source: Plan, kind: Lane) {
  return bookingDay(demo, source, now).bookings.find(b =>
    b.flightId === 'F01' && b.originalArrival === utc('07:58:10') && b.kind === kind)!;
}

test('the UTC grid covers 288 steps without rounding any of the 18 daily repetitions', () => {
  expect(day.start).toBe(utc('00:00:00'));
  expect(day.end).toBe(Date.parse('2026-01-02T00:00:00Z'));
  expect(day.intervalCount).toBe(288);
  expect(day.start + (day.intervalCount - 1) * day.stepMs).toBe(utc('23:55:00'));
  expect(new Set(day.bookings.map(b => b.id)).size).toBe(day.bookings.length);
  for (const flight of demo.flights) {
    for (const kind of ['stand', 'fuel', 'tug']) {
      const starts = day.bookings.filter(b =>
        b.flightId === flight.id && b.kind === kind && b.start >= day.start);
      expect(starts).toHaveLength(18);
      for (let i = 1; i < starts.length; i++) {
        expect(starts[i].start - starts[i - 1].start).toBe(80 * minute);
      }
    }
  }
  expect(rotation(plan, 'stand')).toMatchObject({ start: utc('08:06:10'), end: utc('08:38:10') });
  expect(rotation(plan, 'fuel')).toMatchObject({ start: utc('08:05:10'), end: utc('08:23:10') });
  expect(rotation(plan, 'tug')).toMatchObject({ start: utc('08:35:10'), end: utc('08:39:10') });
  expect(bookingDay(demo, plan, '2026-01-01T23:59:59Z')).toEqual(day);
});

test('a stand shift composes with a prior equipment edit for just one absolute rotation', () => {
  const fuel = rotation(plan, 'fuel');
  const assigned = proposeBookingEdit(plan, fuel, { type: 'move', steps: 0, resourceId: 'FUEL-A05' }, now)!;
  expect(Object.keys(assigned.bookingOverrides!)).toEqual([fuel.id]);
  const stand = rotation(assigned, 'stand');
  const moved = proposeBookingEdit(assigned, stand, { type: 'move', steps: 1, resourceId: 'A05' }, now)!;
  expect(moved.version).toBe(assigned.version + 1);
  expect(rotation(moved, 'stand')).toEqual({ ...stand, start: utc('08:11:10'), end: utc('08:43:10'), resourceId: 'A05' });
  expect(rotation(moved, 'fuel')).toEqual({ ...fuel, start: utc('08:10:10'), end: utc('08:28:10'), resourceId: 'FUEL-A05' });
  expect(rotation(moved, 'tug')).toEqual({ ...rotation(plan, 'tug'), start: utc('08:40:10'), end: utc('08:44:10') });
  const neighbors = (source: Plan) => bookingDay(demo, source, now).bookings.filter(b =>
    b.flightId !== stand.flightId || b.originalArrival !== stand.originalArrival);
  expect(neighbors(moved)).toEqual(neighbors(plan));
  expect(rotation(assigned, 'fuel').start).toBe(fuel.start);
  expect(plan.bookingOverrides).toBeUndefined();
  expect(moved.assignments).toEqual(plan.assignments);
  const restored = proposeBookingEdit(moved, rotation(moved, 'stand'), {
    type: 'move', steps: -1, resourceId: stand.resourceId,
  }, now)!;
  expect(restored.bookingOverrides).toEqual(assigned.bookingOverrides);
});

test('an equipment shift replaces its original window, even when queried beyond that window', () => {
  const fuel = rotation(plan, 'fuel');
  const moved = proposeBookingEdit(plan, fuel, { type: 'move', steps: 2 }, now)!;
  const at = (time: number) => bookingsBetween(demo, moved, time, time + 1).filter(b => b.id === fuel.id);
  expect(at(fuel.start)).toEqual([]);
  expect(at(fuel.end)).toEqual([{ ...fuel, start: utc('08:15:10'), end: utc('08:33:10') }]);
  expect(Object.keys(moved.bookingOverrides!)).toEqual([fuel.id]);
  expect(proposeBookingEdit(moved, fuel, { type: 'move', steps: 0 }, now)).toBe(moved);
  expect(bookingsBetween(demo, moved, fuel.end, fuel.end)).toEqual([]);
});

test('resize changes only the chosen edge and respects the three minimum durations', () => {
  const stand = rotation(plan, 'stand');
  const left = proposeBookingEdit(plan, stand, { type: 'resize', edge: 'start', steps: -1 }, now)!;
  const both = proposeBookingEdit(left, rotation(left, 'stand'), { type: 'resize', edge: 'end', steps: 2 }, now)!;
  expect(rotation(both, 'stand')).toEqual({ ...stand, start: utc('08:01:10'), end: utc('08:48:10') });
  expect(Object.keys(both.bookingOverrides!)).toEqual([stand.id]);
  expect(rotation(both, 'fuel')).toEqual(rotation(plan, 'fuel'));
  expect(rotation(both, 'tug')).toEqual(rotation(plan, 'tug'));
  for (const kind of ['stand', 'fuel', 'tug'] as const) {
    const booking = rotation(plan, kind);
    expect(proposeBookingEdit(plan, booking, { type: 'resize', edge: 'end', steps: -1 }, now)).toBeUndefined();
  }
  expect(proposeBookingEdit(plan, stand, { type: 'move', steps: 0.5 }, now)).toBeUndefined();
});

test('a linked move cannot retime an active vehicle or partially change the plan', () => {
  const fuel = rotation(plan, 'fuel');
  const active = '2026-01-01T08:05:10Z';
  const move = { type: 'move', steps: 0, resourceId: 'FUEL-A05' } as const;
  expect(proposeBookingEdit(plan, rotation(plan, 'stand'), { type: 'move', steps: 1 }, active)).toBeUndefined();
  expect(plan.bookingOverrides).toBeUndefined();
  expect(proposeBookingEdit(plan, fuel, { type: 'resize', edge: 'end', steps: 1 }, active)).toBeUndefined();
  expect(proposeBookingEdit(plan, fuel, move, active)?.bookingOverrides?.[fuel.id]).toEqual({
    ...fuel, resourceId: move.resourceId,
  });
  expect(proposeBookingEdit(plan, fuel, move, '2026-01-01T08:23:10Z')).toBeUndefined();
});

test('midnight shares a single unclipped booking; moving it across days leaves no phantom copy', () => {
  const midnight = '2026-01-02T00:00:00Z';
  const crossing = day.bookings.find(b => b.kind === 'stand' && b.flightId === 'F02' && b.end > day.end)!;
  expect(crossing.start).toBe(utc('23:56:10'));
  expect(crossing.end).toBe(Date.parse('2026-01-02T00:28:10Z'));
  const next = bookingDay(demo, plan, midnight);
  expect(next.bookings.filter(b => b.id === crossing.id)).toEqual([crossing]);
  const moved = proposeBookingEdit(plan, crossing, { type: 'move', steps: 1 }, now)!;
  expect(bookingDay(demo, moved, now).bookings.some(b => b.id === crossing.id)).toBe(false);
  const updated = bookingDay(demo, moved, midnight).bookings.filter(b => b.id === crossing.id);
  expect(updated).toEqual([{ ...crossing, start: crossing.start + 5 * minute, end: crossing.end + 5 * minute }]);
  const at = (time: number) => bookingsBetween(demo, moved, time, time + 1).some(b => b.id === crossing.id);
  expect(at(updated[0].start)).toBe(true);
  expect(at(updated[0].end)).toBe(false);
});

test('legacy assignments and cycle slots remain the default without rewriting the plan', () => {
  const legacy = applyMove(demo, plan, { flightId: 'F02', kind: 'stand', target: 'A06', version: 0 });
  const saved = JSON.stringify(legacy);
  const schedule = scheduleFor(demo, nextFrame(demo), legacy);
  const bookings = bookingDay(demo, legacy, now).bookings;
  for (const row of schedule.rows) {
    for (const kind of ['stand', 'fuel', 'tug'] as const) {
      const start = schedule.windows[kind] + row.slots[kind].start * 1000;
      const booking = bookings.find(b => b.flightId === row.flightId &&
        b.originalArrival === Date.parse(row.arrivalTime) && b.kind === kind);
      expect(booking).toMatchObject({ resourceId: row.assignment[kind], start, end: start + row.slots[kind].duration * 1000 });
    }
  }
  expect(JSON.stringify(legacy)).toBe(saved);
  expect(legacy.bookingOverrides).toBeUndefined();
  const edited = proposeBookingEdit(legacy, rotation(legacy, 'stand'), { type: 'move', steps: 1 }, now)!;
  const reassigned = applyMove(demo, edited, { flightId: 'F02', kind: 'stand', target: 'A02', version: edited.version });
  expect(reassigned.bookingOverrides).toEqual(edited.bookingOverrides);
});
