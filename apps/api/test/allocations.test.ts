import { expect, test } from 'vitest';
import type { Move } from '@aeroflow/shared';
import { applyMove, conflictFor, initialPlan, overlap, scheduleFor, validMove } from '../src/simulation/allocations';
import { demo } from '../src/simulation/demo';
import { nextFrame } from '../src/simulation/engine';

const plan = initialPlan(demo);
const schedule = scheduleFor(demo, nextFrame(demo), plan);
const move: Move = { flightId: 'F02', kind: 'stand', target: 'A06', version: 0 };

test('half-open reservations can touch, including across the cycle boundary', () => {
  const end = { start: 75, duration: 10 };
  expect(overlap(end, { start: 5, duration: 20 }, 80)).toBeUndefined();
  expect(overlap(end, { start: 4, duration: 1 }, 80)).toEqual({ start: 84, end: 85 });
  expect(overlap({ start: 0, duration: 75 }, end, 80)).toEqual({ start: 0, end: 5 });
  expect(overlap({ start: 5, duration: 70 }, end, 80)).toBeUndefined();
});

test('a repeating conflict explains the overlap in the requested flight’s window', () => {
  const conflict = conflictFor(schedule, { ...move, flightId: 'F01', target: 'A08' });
  expect(conflict?.message).toContain('LX212. Overlap: 08:16–08:38 UTC');
});

test('all displayed intervals refer to the same arrival as the simulation, including travel to and from the stand', () => {
  for (const { arrivalTime, slots } of schedule.rows) {
    const arrival = Date.parse(arrivalTime);
    expect(schedule.windows.stand + slots.stand.start * 1000).toBe(arrival + 480000);
    expect(schedule.windows.fuel + slots.fuel.start * 1000).toBe(arrival + 420000);
    expect(schedule.windows.tug + slots.tug.start * 1000).toBe(arrival + 2220000);
    expect(slots.tug.duration).toBe(240);
  }
});

test('stand and equipment conflicts are checked by kind, not only by flight', () => {
  expect(conflictFor(schedule, move)).toBeUndefined();
  expect(conflictFor(schedule, { ...move, target: 'A01' })).toMatchObject({ code: 'overlap', blockingFlightId: 'F01' });
  expect(conflictFor(schedule, { ...move, kind: 'fuel', target: 'FUEL-A01' })?.code).toBe('overlap');
  expect(conflictFor(schedule, { ...move, kind: 'tug', target: 'TUG-A01' })).toBeUndefined();
  expect(validMove({ ...move, kind: 'tug', target: 'FUEL-A01' }, schedule)).toBe(false);
  expect(validMove({ ...move, flightId: 'missing' }, schedule)).toBe(false);
  expect(validMove({ ...move, version: 0.5 }, schedule)).toBe(false);
});

test('even a disjoint move requires the latest committed version', () => {
  const updated = applyMove(demo, plan, move);
  const newSchedule = scheduleFor(demo, nextFrame(demo), updated);
  expect(updated.version).toBe(1);
  expect(plan.assignments.F02.stand).toBe('A02');
  expect(conflictFor(newSchedule, { ...move, target: 'A02' })?.code).toBe('stale');
  expect(conflictFor(newSchedule, { ...move, target: 'A02', version: 1 })).toBeUndefined();
});

test('shared stands and vehicles keep a single physical state throughout the cycle', () => {
  const relocated = applyMove(demo, plan, move);
  const shared = applyMove(demo, relocated, {
    flightId: 'F02', kind: 'fuel', target: 'FUEL-A06', version: 1,
  });
  let frame = nextFrame(demo, undefined, shared);
  expect(frame.flights[1].position).toEqual(demo.stands[5].position);
  expect(frame.stands[1].occupiedBy).toBeNull();
  expect(frame.stands[5].occupiedBy).toBe('F02');
  expect(frame.resources.find(r => r.resourceId === 'FUEL-A06')?.flightId).toBe('F02');
  expect(frame.resources.find(r => r.resourceId === 'FUEL-A02')?.status).toBe('idle');
  for (let i = 0; i < 240; i++) frame = nextFrame(demo, frame);
  expect(frame.stands[5].occupiedBy).toBe('F06');
  expect(frame.resources.find(r => r.resourceId === 'FUEL-A06')?.flightId).toBe('F06');
  expect(frame.stands).toHaveLength(8);
  expect(frame.resources).toHaveLength(16);
});
