import { expect, test } from 'vitest';
import type { Booking, BookingEdit, Lane, Plan } from '@aeroflow/shared';
import { initialPlan, starts } from '../src/simulation/allocations';
import { demo } from '../src/simulation/demo';
import { dailyScheduleFor, decideChange } from '../src/simulation/dispatch';
import { nextFrame } from '../src/simulation/engine';
import { rotationTiming } from '../src/simulation/rotation';

const plan = initialPlan(demo);
const frame = nextFrame(demo);
const schedule = dailyScheduleFor(demo, frame, plan);
const utc = (time: string) => Date.parse(`2026-01-01T${time}Z`);
const minute = 60_000;

function find(kind: Lane, start: string) {
  return schedule.day.bookings.find(b => b.kind === kind && b.start === utc(start))!;
}

const stand = find('stand', '09:26:10');
const rotation = rotationTiming(plan, stand);

function change(booking: Booking, edit: BookingEdit, source: Plan = plan) {
  return decideChange(demo, source, dailyScheduleFor(demo, frame, source), {
    bookingId: booking.id, edit, version: source.version,
  })!;
}

test('daily visit times cover exactly the visible rotations, shared by all three booking kinds', () => {
  const keys = schedule.day.bookings.map(b => `${b.flightId}:${b.originalArrival}`);
  expect(new Set(Object.keys(schedule.visitTimes))).toEqual(new Set(keys));
  for (const b of [stand, rotation.fuel, rotation.tug]) {
    expect(schedule.visitTimes[`${b.flightId}:${b.originalArrival}`]).toEqual({
      arrival: utc('09:18:10'), departure: utc('10:06:10'),
    });
  }
  const fuel = change(rotation.fuel, { type: 'move', steps: 1 }).updated!;
  const tug = change(rotation.tug, { type: 'move', steps: -1 }, fuel).updated!;
  expect(dailyScheduleFor(demo, frame, tug).visitTimes).toEqual(schedule.visitTimes);
});

test('stand edits change only the landing and takeoff of the original visit, not adjacent repetitions', () => {
  const key = `${stand.flightId}:${stand.originalArrival}`;
  const moved = change(stand, { type: 'move', steps: 1 }).updated!;
  const left = change(stand, { type: 'resize', edge: 'start', steps: -1 }, moved).updated!;
  const right = change(stand, { type: 'resize', edge: 'end', steps: 1 }, left).updated!;
  for (const [source, arrival, departure] of [
    [moved, '09:23:10', '10:11:10'], [left, '09:18:10', '10:11:10'], [right, '09:18:10', '10:16:10'],
  ] as const) {
    const daily = dailyScheduleFor(demo, frame, source);
    expect(daily.visitTimes).toEqual({
      ...schedule.visitTimes, [key]: { arrival: utc(arrival), departure: utc(departure) },
    });
    expect(daily.rows).toEqual(schedule.rows);
  }
});

test('midnight and stale validation keep the current visit times unclipped on both days', () => {
  const late = find('stand', '23:16:10');
  const tug = rotationTiming(plan, late).tug;
  const moved = change(late, { type: 'move', steps: 3 }).updated!;
  const today = dailyScheduleFor(demo, frame, moved);
  const tomorrow = dailyScheduleFor(demo, { ...frame, modelTime: '2026-01-02T00:00:00Z' }, moved);
  const key = `${late.flightId}:${late.originalArrival}`;
  expect(today.day.bookings.some(b => b.id === tug.id)).toBe(false);
  expect(tomorrow.day.bookings.find(b => b.id === tug.id)?.start).toBe(Date.parse('2026-01-02T00:00:10Z'));
  const stale = decideChange(demo, moved, { ...today, day: schedule.day }, {
    bookingId: tug.id, version: plan.version, edit: { type: 'move', steps: -1 },
  });
  expect(stale?.conflict).toMatchObject({ code: 'stale', proposedStart: utc('23:40:10') });
  expect(today.visitTimes[key]).toEqual({ arrival: utc('23:23:10'), departure: Date.parse('2026-01-02T00:11:10Z') });
  expect(tomorrow.visitTimes[key]).toEqual(today.visitTimes[key]);
});

test('only strictly typed point edits for the locked day are accepted', () => {
  const legacy = { flightId: 'F01', kind: 'stand', target: 'A05', version: 0 };
  const point = { bookingId: stand.id, version: 0, edit: { type: 'move', steps: 1 } };
  for (const input of [
    null, [], {}, legacy, { ...legacy, ...point }, { ...legacy, edit: point.edit }, { ...legacy, bookingId: stand.id },
    { ...point, flightId: 'F02' }, { ...point, version: -1 }, { ...point, version: '0' },
    { ...point, bookingId: `${stand.flightId}:stand:${stand.originalArrival + 86400000}` },
    { ...point, bookingId: 'unknown' }, { ...point, edit: null },
    ...[1.2, 288, -288, Number.MAX_SAFE_INTEGER, '1', null].map(steps => ({ ...point, edit: { type: 'move', steps } })),
    ...[
      { type: 'move', steps: 1, start: stand.start },
      { type: 'move', steps: 0, resourceId: 'TUG-A01' },
      { type: 'move', steps: 0, resourceId: null },
      { type: 'resize', steps: 1, edge: 'end', resourceId: 'A05' },
      { type: 'resize', steps: 1, edge: 'resourceId' },
      { type: 'resize', steps: 1, edge: 'start', duration: 0 },
      { type: 'shift', steps: 1 },
    ].map(edit => ({ ...point, edit })),
  ]) expect(decideChange(demo, plan, schedule, input)).toBeUndefined();
});

test('one diagonal move changes exactly three bookings, without overwriting a previous equipment edit', () => {
  const assigned = change(rotation.fuel, { type: 'move', steps: 0, resourceId: 'FUEL-A05' }).updated!;
  const edit = { type: 'move', steps: 1, resourceId: 'A05' } as const;
  const { updated, move } = change(stand, edit, assigned);
  expect(move).toEqual({ flightId: 'F01', kind: 'stand', target: 'A05', bookingId: stand.id, version: 1, edit });
  expect(updated!.version).toBe(2);
  expect(updated!.assignments).toEqual(plan.assignments);
  expect(Object.keys(updated!.bookingOverrides!).length).toBe(3);
  const shifted = rotationTiming(updated!, stand);
  expect(shifted.stand).toMatchObject({ id: stand.id, resourceId: 'A05', start: utc('09:31:10') });
  expect(shifted.fuel).toMatchObject({ id: rotation.fuel.id, resourceId: 'FUEL-A05', start: utc('09:30:10') });
  expect(shifted.tug).toMatchObject({ id: rotation.tug.id, resourceId: 'TUG-A01', start: utc('10:00:10') });
  expect(shifted.phases.landing).toBe(utc('09:23:10'));
  expect(shifted.phases.airborne).toBe(utc('10:13:10'));
  expect(decideChange(demo, updated!, dailyScheduleFor(demo, frame, updated!), {
    bookingId: stand.id, version: 1, edit,
  })?.conflict?.code).toBe('stale');
});

test('same-row edits and both resize edges preserve seconds; no-op does not advance the version', () => {
  const moved = change(stand, { type: 'move', steps: -1 }).updated!;
  const left = change(stand, { type: 'resize', edge: 'start', steps: -1 }, moved).updated!;
  const right = change(stand, { type: 'resize', edge: 'end', steps: 1 }, left).updated!;
  const result = rotationTiming(right, stand);
  expect(result.stand).toEqual({ ...stand, start: utc('09:16:10'), end: utc('09:58:10') });
  expect(result.fuel).toEqual(rotationTiming(moved, stand).fuel);
  expect(result.tug).toEqual(rotationTiming(moved, stand).tug);
  expect(change(stand, { type: 'move', steps: 0 }, right).updated).toBe(right);
  for (const b of [stand, rotation.fuel, rotation.tug]) {
    expect(change(b, { type: 'resize', edge: 'end', steps: -1 }).conflict?.code).toBe('infeasible');
  }
});

test('phase changes cannot rewrite a landing already started or move a future landing into the past', () => {
  const landing = find('stand', '08:06:10');
  expect(landing.start).toBeGreaterThan(Date.parse(frame.modelTime));
  expect(change(landing, { type: 'move', steps: 1 }).conflict?.code).toBe('infeasible');
  expect(change(landing, { type: 'resize', edge: 'start', steps: -1 }).conflict?.code).toBe('infeasible');
  const inbound = find('stand', '08:16:10');
  expect(change(inbound, { type: 'move', steps: -2 }).conflict?.code).toBe('infeasible');
  const active = find('stand', '07:56:10');
  expect(change(active, { type: 'move', steps: 1, resourceId: 'A06' }).conflict?.code).toBe('infeasible');
  expect(change(active, { type: 'move', steps: 0, resourceId: 'A06' }).updated?.version).toBe(1);
  expect(change(find('stand', '06:36:10'), { type: 'move', steps: 0, resourceId: 'A06' }).conflict?.code)
    .toBe('infeasible');
});

test('work excludes vehicle travel and fits between servicing, pushback and taxi-out', () => {
  for (const phase of Object.keys(starts) as (keyof typeof starts)[]) {
    expect(rotation.phases[phase]).toBe(stand.originalArrival + starts[phase] * 1000);
  }
  expect(rotation.fueling.start).toBe(stand.start);
  expect(rotation.towing.end).toBe(stand.end);
  expect(change(rotation.fuel, { type: 'move', steps: -1 }).conflict?.code).toBe('infeasible');
  expect(change(rotation.fuel, { type: 'resize', edge: 'end', steps: 3 }).conflict?.code).toBe('infeasible');
  expect(change(rotation.tug, { type: 'move', steps: 1 }).conflict?.code).toBe('infeasible');
  const longer = change(stand, { type: 'resize', edge: 'end', steps: 1 }).updated!;
  const moved = change(rotation.tug, { type: 'move', steps: 1 }, longer).updated!;
  expect(rotationTiming(moved, stand).towing.end).toBe(stand.end + 5 * minute);
});

test('a linked vehicle conflict rejects the whole move, including travel but not touching edges', () => {
  const assigned = change(rotation.fuel, { type: 'move', steps: 0, resourceId: 'FUEL-A07' }).updated!;
  // After shifting, F01 returns at 09:48:10. Delay F07's approach to
  // 09:47:10 (one minute of travel overlaps) or 09:48:10 (touching).
  function shift(delay: number) {
    const airport = {
      ...demo, flights: demo.flights.map(f => f.id === 'F07'
        ? { ...f, arrivalOffsetSeconds: f.arrivalOffsetSeconds + delay } : f),
    };
    return decideChange(airport, assigned, dailyScheduleFor(airport, nextFrame(airport), assigned), {
      bookingId: stand.id, version: 1, edit: { type: 'move', steps: 1 },
    })!;
  }
  const blocked = shift(120);
  expect(blocked.conflict).toMatchObject({ code: 'overlap', blockingFlightId: 'F07' });
  expect(blocked.updated).toBeUndefined();
  expect(rotationTiming(assigned, stand).stand).toEqual(stand);
  expect(shift(180).updated?.version).toBe(2);
});

test('check the same aircraft on both sides of a visit, including across UTC midnight; touching is legal', () => {
  for (const direction of [-1, 1]) {
    expect(change(stand, { type: 'move', steps: 6 * direction }).updated?.version).toBe(1);
    const conflict = change(stand, { type: 'move', steps: 7 * direction }).conflict;
    expect(conflict).toMatchObject({ code: 'overlap', blockingFlightId: 'F01' });
    expect(conflict?.blockingBookingId).not.toBe(stand.id);
  }
  const late = find('stand', '22:46:10');
  const repeated = change(late, { type: 'resize', edge: 'end', steps: 10 });
  expect(repeated.conflict).toMatchObject({
    code: 'overlap', blockingBookingId: `F01:stand:${late.originalArrival + 80 * minute}`,
  });
  expect(change(late, { type: 'move', steps: 16 }).conflict?.code).toBe('infeasible');
});

test('old recurring plans remain readable but cannot be rewritten through a bulk move', () => {
  const legacy = initialPlan(demo);
  legacy.assignments.F01.fuel = 'FUEL-A05';
  const daily = dailyScheduleFor(demo, frame, legacy);
  expect(daily.day.bookings.find(b => b.id === rotation.fuel.id)?.resourceId).toBe('FUEL-A05');
  expect(decideChange(demo, legacy, daily, { flightId: 'F01', kind: 'fuel', target: 'FUEL-A01', version: 0 }))
    .toBeUndefined();
  const updated = change(rotation.fuel, { type: 'move', steps: 0, resourceId: 'FUEL-A01' }, legacy).updated!;
  expect(updated.assignments).toEqual(legacy.assignments);
  expect(updated.bookingOverrides?.[rotation.fuel.id].resourceId).toBe('FUEL-A01');
});
