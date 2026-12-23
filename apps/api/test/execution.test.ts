import { expect, test } from 'vitest';
import type { BookingEdit, Lane, Plan, SimulationFrame } from '@aeroflow/shared';
import { initialPlan } from '../src/simulation/allocations';
import { demo } from '../src/simulation/demo';
import { dailyScheduleFor, decideChange } from '../src/simulation/dispatch';
import { nextFrame } from '../src/simulation/engine';

const base = initialPlan(demo);
const first = nextFrame(demo);
const utc = (clock: string, day = 1) => Date.parse(`2026-01-0${day}T${clock}Z`);
const arrival = utc('09:18:10');

function edit(plan: Plan, kind: Lane, edit: BookingEdit, originalArrival = arrival) {
  const schedule = dailyScheduleFor(demo, first, plan);
  const booking = schedule.day.bookings.find(b => b.originalArrival === originalArrival && b.kind === kind)!;
  const decision = decideChange(demo, plan, schedule, { bookingId: booking.id, version: plan.version, edit })!;
  expect(decision.conflict).toBeUndefined();
  return decision.updated!;
}

// Seek by sequence, then run consecutive ticks so transitions have a real predecessor.
function at(plan: Plan, clock: string, day = 1) {
  const sequence = (utc(clock, day) - Date.parse(demo.startTime)) / (1000 * demo.stepSeconds);
  const before = nextFrame(demo, { ...first, sequence: sequence - 2 }, plan);
  return nextFrame(demo, before);
}

const resource = (frame: SimulationFrame, id: string) => frame.resources.find(r => r.resourceId === id)!;

test('a later visit changes route only at its landing and never overwrites the next repetition', () => {
  const moved = edit(base, 'stand', { type: 'move', steps: 1, resourceId: 'A05' });
  const fuel = edit(moved, 'fuel', { type: 'move', steps: 0, resourceId: 'FUEL-A05' });
  const plan = edit(fuel, 'tug', { type: 'move', steps: 0, resourceId: 'TUG-A05' });
  const current = nextFrame(demo, first, plan);
  expect(current.flights).toEqual(nextFrame(demo, first).flights);
  expect(current.plan!.assignments).toEqual(base.assignments);
  const gap = at(plan, '09:18:10');
  expect(gap.flights[0]).toMatchObject({ phase: 'airborne', position: null, arrivalTime: first.flights[0].arrivalTime });
  expect(gap.plan!.assignments.F01.routeId).toBe('R-A01');
  const landing = at(plan, '09:23:10');
  expect(landing.transitions).toContainEqual({ flightId: 'F01', from: 'airborne', to: 'landing' });
  expect(landing.flights[0]).toMatchObject({
    originalArrival: arrival, arrivalTime: '2026-01-01T09:23:10.000Z', departureTime: '2026-01-01T10:11:10.000Z',
  });
  const parked = at(plan, '09:31:10');
  expect(parked.plan!.assignments.F01).toEqual({ stand: 'A05', routeId: 'R-A05', fuel: 'FUEL-A05', tug: 'TUG-A05' });
  expect(parked.flights[0].position).toEqual(demo.stands[4].position);
  expect(parked.stands[4].occupiedBy).toBe('F01');
  expect(resource(parked, 'FUEL-A05')).toMatchObject({ flightId: 'F01', status: 'working', position: { x: 1425, y: 560 } });
  expect(resource(at(plan, '10:01:10'), 'TUG-A05')).toMatchObject({ flightId: 'F01', status: 'working' });
  expect(parked.flights.slice(1)).toEqual(at(base, '09:31:10').flights.slice(1));
  expect(plan.assignments).toEqual(base.assignments);
  const schedule = dailyScheduleFor(demo, parked, plan);
  expect(Date.parse(schedule.rows[0].arrivalTime)).toBe(arrival);
  expect(schedule.rows[0].assignment).toEqual(base.assignments.F01);
  expect(schedule.rows[0].visit).toEqual({
    arrival: utc('09:23:10'), departure: utc('10:11:10'), assignment: parked.plan!.assignments.F01,
  });
  expect(dailyScheduleFor(demo, gap, plan).rows[0].visit).toEqual(dailyScheduleFor(demo, first, base).rows[0].visit);

  let resumed: SimulationFrame = JSON.parse(JSON.stringify(parked));
  while (Date.parse(resumed.modelTime) < utc('10:38:10')) resumed = nextFrame(demo, resumed);
  expect(resumed.flights).toEqual(at(base, '10:38:10').flights);
  expect(resumed.plan!.assignments).toEqual(base.assignments);
});

test('stand resize advances landing, holds after the original tow and delays departure without moving vehicles', () => {
  const early = edit(base, 'stand', { type: 'resize', edge: 'start', steps: -1 });
  const plan = edit(early, 'stand', { type: 'resize', edge: 'end', steps: 1 });
  expect(at(plan, '09:13:00').flights[0].phase).toBe('airborne');
  expect(at(plan, '09:13:10').flights[0].phase).toBe('landing');
  expect(at(plan, '09:21:00').stands[0].occupiedBy).toBeNull();
  const start = at(plan, '09:21:10');
  expect(start.stands[0].occupiedBy).toBe('F01');
  expect(start.flights[0]).toMatchObject({ phase: 'servicing', departureTime: '2026-01-01T10:11:10.000Z' });
  expect(resource(start, 'FUEL-A01').status).toBe('idle');
  expect(resource(at(plan, '09:25:10'), 'FUEL-A01').status).toBe('approaching');
  const wait = at(plan, '10:03:00');
  expect(wait.flights[0]).toMatchObject({ phase: 'pushback', position: demo.routes[0].taxiOut[0] });
  expect(resource(wait, 'TUG-A01').status).toBe('idle');
  expect(wait.stands[0].occupiedBy).toBe('F01');
  const taxi = nextFrame(demo, wait);
  expect(taxi.stands[0].occupiedBy).toBeNull();
  expect(taxi.transitions).toContainEqual({ flightId: 'F01', from: 'pushback', to: 'taxiOut' });
  expect(taxi.flights[0].position).toEqual(wait.flights[0].position);
  expect(at(plan, '10:11:10').flights[0].phase).toBe('takeoff');
  expect(at(plan, '10:13:10').flights[0]).toMatchObject({ phase: 'airborne', position: null });
});

test('expanded truck and tug reservations keep one minute of travel at each end and tow in sync', () => {
  let plan = base;
  for (const kind of ['stand', 'fuel', 'tug'] as const) {
    plan = edit(plan, kind, { type: 'resize', edge: 'start', steps: -1 });
    plan = edit(plan, kind, { type: 'resize', edge: 'end', steps: 1 });
  }
  for (const [id, times] of [
    ['FUEL-A01', ['09:20:00', '09:20:10', '09:21:10', '09:47:00', '09:47:10', '09:48:10']],
    ['TUG-A01', ['09:50:00', '09:50:10', '09:51:10', '10:03:00', '10:03:10', '10:04:10']],
  ] as const) {
    expect(times.map(t => resource(at(plan, t), id).status))
      .toEqual(['idle', 'approaching', 'working', 'working', 'returning', 'idle']);
  }
  expect(resource(at(plan, '09:20:40'), 'FUEL-A01').position).toEqual({ x: 652.5, y: 605 });
  expect(resource(at(plan, '09:47:40'), 'FUEL-A01').position).toEqual({ x: 652.5, y: 605 });
  expect(at(plan, '09:47:10').transitions).toContainEqual({ flightId: 'F01', from: 'servicing', to: 'boarding' });
  expect(at(plan, '09:51:10').transitions).toContainEqual({ flightId: 'F01', from: 'boarding', to: 'pushback' });
  const halfway = at(plan, '09:57:10');
  expect(halfway.flights[0].position).toEqual({ x: 600, y: 490 });
  expect(resource(halfway, 'TUG-A01').position).toEqual({ x: 600, y: 510 });
  expect(resource(at(plan, '10:03:40'), 'TUG-A01').position).toEqual({ x: 560, y: 545 });
});

test('independent vehicle moves adjust boarding and pushback but not the stand interval', () => {
  const fuel = edit(base, 'fuel', { type: 'move', steps: 1 });
  const plan = edit(fuel, 'tug', { type: 'move', steps: -1 });
  expect(resource(at(plan, '09:26:10'), 'FUEL-A01').status).toBe('idle');
  expect(resource(at(plan, '09:30:10'), 'FUEL-A01').status).toBe('approaching');
  expect(at(plan, '09:47:10').flights[0].phase).toBe('boarding');
  expect(at(plan, '09:51:10').flights[0].phase).toBe('pushback');
  expect(resource(at(plan, '09:54:10'), 'TUG-A01').status).toBe('idle');
  expect(at(plan, '09:58:00').stands[0].occupiedBy).toBe('F01');
  expect(at(plan, '09:58:10').stands[0].occupiedBy).toBeNull();
});

test('active point assignments take effect together at N+1, including on an old frame without a plan', () => {
  const parked = utc('07:48:10');
  const moved = edit(base, 'stand', { type: 'move', steps: 0, resourceId: 'A06' }, parked);
  const plan = edit(moved, 'fuel', { type: 'move', steps: 0, resourceId: 'FUEL-A06' }, parked);
  const before = JSON.stringify(first);
  const next = nextFrame(demo, first, plan);
  expect(JSON.stringify(first)).toBe(before);
  expect(nextFrame(demo, { ...first, plan: undefined }, plan)).toEqual(next);
  expect(next.sequence).toBe(first.sequence + 1);
  expect(next.flights[1].position).toEqual(demo.stands[5].position);
  expect(next.stands[1].occupiedBy).toBeNull();
  expect(next.stands[5].occupiedBy).toBe('F02');
  expect(resource(next, 'FUEL-A02').status).toBe('idle');
  expect(resource(next, 'FUEL-A06')).toMatchObject({ flightId: 'F02', status: 'working', position: { x: 1625, y: 560 } });
  expect(next.flights.filter(f => f.flightId !== 'F02')).toEqual(nextFrame(demo, first).flights.filter(f => f.flightId !== 'F02'));
});

test('a shifted visit spans midnight; its original late-night landing does not reappear', () => {
  const moved = edit(base, 'stand', { type: 'move', steps: 1, resourceId: 'A08' }, utc('23:28:10'));
  const plan = edit(moved, 'fuel', { type: 'move', steps: 0, resourceId: 'FUEL-A08' }, utc('23:28:10'));
  expect(at(plan, '23:28:10').flights[3].phase).toBe('airborne');
  expect(at(plan, '23:33:10').flights[3].phase).toBe('landing');
  const midnight = at(plan, '00:00:00', 2);
  const schedule = dailyScheduleFor(demo, midnight, plan);
  expect(schedule.day.bookings.some(b => b.kind === 'fuel' && b.originalArrival === utc('23:28:10'))).toBe(false);
  expect(schedule.rows[3].visit).toEqual({
    arrival: utc('23:33:10'), departure: utc('00:21:10', 2),
    assignment: { stand: 'A08', routeId: 'R-A08', fuel: 'FUEL-A08', tug: 'TUG-A04' },
  });
  expect(midnight.stands[7].occupiedBy).toBe('F04');
  expect(midnight.flights[3]).toMatchObject({
    phase: 'boarding', arrivalTime: '2026-01-01T23:33:10.000Z', departureTime: '2026-01-02T00:21:10.000Z',
  });
  expect(resource(at(plan, '00:11:10', 2), 'TUG-A04').position).toEqual({ x: 2000, y: 580 });
  expect(at(plan, '00:13:10', 2).stands[7].occupiedBy).toBeNull();
  expect(at(plan, '00:48:10', 2).plan!.assignments.F04.stand).toBe('A04');
});

test('touching visits transition directly to the new landing without a phantom airborne tick', () => {
  const plan = edit(base, 'stand', { type: 'move', steps: 6 });
  const boundary = at(plan, '10:38:10');
  expect(boundary.transitions).toContainEqual({ flightId: 'F01', from: 'takeoff', to: 'landing' });
  expect(boundary.flights[0]).toEqual(at(base, '10:38:10').flights[0]);
});

test('a chain of delayed visits can move a landing beyond the next 80-minute anchor', () => {
  const third = edit(base, 'stand', { type: 'move', steps: 6 }, utc('11:58:10'));
  const second = edit(third, 'stand', { type: 'move', steps: 12 }, utc('10:38:10'));
  const plan = edit(second, 'stand', { type: 'move', steps: 18 });
  const gap = at(plan, '10:38:10');
  expect(gap.flights[0]).toMatchObject({ phase: 'airborne', position: null, arrivalTime: first.flights[0].arrivalTime });
  expect(gap.stands[0].occupiedBy).toBeNull();
  expect(at(plan, '10:48:10').flights[0]).toMatchObject({ phase: 'landing', originalArrival: arrival });
  expect(at(plan, '11:38:10').flights[0]).toMatchObject({ phase: 'landing', originalArrival: utc('10:38:10') });
  expect(at(plan, '12:28:10').flights[0]).toMatchObject({ phase: 'landing', originalArrival: utc('11:58:10') });
});
