import { expect, test } from 'vitest';
import type { BookingEdit, Move, Plan } from '@aeroflow/shared';
import { initialPlan } from '../src/simulation/allocations';
import { summarize } from '../src/simulation/analytics';
import { bookingFor } from '../src/simulation/bookings';
import { demo } from '../src/simulation/demo';
import { dailyScheduleFor, decideChange } from '../src/simulation/dispatch';
import { nextFrame } from '../src/simulation/engine';
import { recordedAction, type StoredAction } from '../src/simulation/history';

const initial = initialPlan(demo);
const originalArrival = Date.parse('2026-01-01T08:08:10Z');
const rotation = { flightId: 'F08', originalArrival };
const stand = bookingFor(initial, rotation, 'stand');
const move: Move = { flightId: 'F08', kind: 'stand', target: 'A03', version: 0 };
const legacy: StoredAction = {
  afterSequence: 0, version: 1, move, rejection: null,
  sourceResource: null, sourceOverride: null, resultOverride: null,
};

test('legacy decisions stay recurring and old frames with no plan continue from the last committed assignment', () => {
  for (const rejection of [null, 'overlap', 'stale'] as const) {
    expect(recordedAction(initial, { ...legacy, rejection })).toEqual({ afterSequence: 0, version: 1, move, rejection });
  }
  const plan = initialPlan(demo);
  plan.version = 1;
  plan.assignments.F08 = { ...plan.assignments.F08, stand: 'A03', routeId: 'R-A03' };
  const old = { ...nextFrame(demo), plan: undefined };
  const resumed = nextFrame(demo, JSON.parse(JSON.stringify(old)), plan);
  expect(resumed.sequence).toBe(1);
  expect(resumed.plan).toEqual(plan);
  expect(dailyScheduleFor(demo, resumed, plan).day.bookings.find(b => b.id === stand.id)?.resourceId).toBe('A03');
});

test('same-frame edits read committed versions including a return to the recurring interval', () => {
  const moved = { ...stand, start: stand.start + 300000, end: stand.end + 300000, resourceId: 'A03' };
  const expanded = { ...moved, start: moved.start - 300000 };
  const action = recordedAction(initial, {
    ...legacy, move: { ...move, bookingId: stand.id, edit: { type: 'move', steps: 1, resourceId: 'A03' } },
    resultOverride: moved,
  });
  expect(action.before).toEqual(stand);
  expect(action.after).toEqual(moved);
  expect(action.proposed).toBeUndefined();
  const resize: StoredAction = {
    ...legacy, sourceResource: 'A03', sourceOverride: moved, resultOverride: expanded, version: 3,
    move: { ...move, version: 2, bookingId: stand.id, edit: { type: 'resize', edge: 'start', steps: -1 } },
  };
  expect(recordedAction(initial, resize)).toMatchObject({ before: moved, after: expanded });
  const reset = recordedAction(initial, {
    ...resize, sourceOverride: expanded, resultOverride: null, version: 4,
    move: { ...move, version: 3, bookingId: stand.id, edit: { type: 'resize', edge: 'end', steps: -1 } },
  });
  expect(reset.after).toEqual({ ...stand, resourceId: 'A03' });
  expect(initial.assignments.F08.stand).toBe('A08');
});

test('stale proposals use the submitted version, not the current resource or a later correction', () => {
  const stale: StoredAction = {
    ...legacy, version: 4, rejection: 'stale',
    move: { ...move, bookingId: stand.id, edit: { type: 'resize', edge: 'end', steps: 1 } },
  };
  const action = recordedAction(initial, stale);
  expect(action.before).toEqual(stand);
  expect(action.proposed).toEqual({ ...stand, end: stand.end + 300000 });
  expect(action.after).toBeUndefined();
  const unknown = recordedAction(initial, { ...stale, move: { ...stale.move, version: 9 } });
  expect(unknown.before).toBeUndefined();
  expect(unknown.proposed).toBeUndefined();
});

test('an 80-minute recording counts extended bookings on their actual resources, never rejected targets', () => {
  const samples = [nextFrame(demo)];
  let plan: Plan = initial;
  function edit(kind: Move['kind'], edit: BookingEdit) {
    const bookingId = bookingFor(plan, rotation, kind).id;
    const schedule = dailyScheduleFor(demo, samples[0], plan);
    const decision = decideChange(demo, plan, schedule, { bookingId, version: plan.version, edit })!;
    if (decision.updated) plan = decision.updated;
    return decision.conflict?.code;
  }
  expect(edit('stand', { type: 'move', steps: 1, resourceId: 'A03' })).toBeUndefined();
  expect(edit('stand', { type: 'resize', edge: 'end', steps: 1 })).toBeUndefined();
  expect(edit('fuel', { type: 'move', steps: 0, resourceId: 'FUEL-A03' })).toBeUndefined();
  expect(edit('fuel', { type: 'resize', edge: 'end', steps: 1 })).toBeUndefined();
  expect(edit('tug', { type: 'move', steps: 0, resourceId: 'TUG-A03' })).toBeUndefined();
  expect(edit('tug', { type: 'resize', edge: 'start', steps: -1 })).toBeUndefined();
  expect(edit('stand', { type: 'move', steps: 0, resourceId: 'A01' })).toBe('overlap');
  expect(edit('stand', { type: 'resize', edge: 'end', steps: -2 })).toBe('infeasible');
  expect(samples[0].plan!.version).toBe(0);
  samples.push(nextFrame(demo, samples[0], JSON.parse(JSON.stringify(plan))));
  while (samples.length < 480) samples.push(nextFrame(demo, samples.at(-1)));
  const endTime = nextFrame(demo, samples.at(-1)).modelTime;
  const data = summarize({
    airport: demo, startTime: demo.startTime, endTime, samples,
    accepted: plan.version, rejected: { overlap: 1, infeasible: 1, stale: 0 },
  });
  expect(data.accepted).toBe(6);
  for (const [rows, minutes] of [[data.stands, 32], [data.fuel, 18], [data.tugs, 4]] as const) {
    expect(rows[0].busySeconds).toBe(minutes * 60);
    expect(rows[2].busySeconds).toBe((minutes * 2 + 5) * 60);
    expect(rows[7].busySeconds).toBe(0);
  }
});
