import { expect, test } from 'vitest';
import type { Schedule, ScheduleRow } from '@aeroflow/shared';
import { buildIndex, findRotations, rotationAt, visibleRange, type Query } from './rotations';

const slot = { start: 0, duration: 600 };
const first: ScheduleRow = {
  flightId: 'F01', inbound: 'BA284', outbound: 'BA285', origin: 'LHR', destination: 'JFK',
  aircraftId: 'G-AFBA', arrivalTime: '2026-01-01T23:58:10Z', departureTime: '2026-01-02T00:46:10Z',
  assignment: { stand: 'A05', routeId: 'R-A05', fuel: 'FUEL-A03', tug: 'TUG-A02' },
  slots: { stand: slot, fuel: slot, tug: slot },
};
const schedule: Schedule = {
  version: 3, cycleSeconds: 4800, windows: { stand: 0, fuel: 0, tug: 0 },
  lanes: { stand: ['A05', 'A02'], fuel: ['FUEL-A03', 'FUEL-A02'], tug: ['TUG-A02', 'TUG-A01'] },
  rows: [first, {
    ...first, flightId: 'F02', inbound: 'LH410', outbound: 'LH411', origin: 'FRA', destination: 'BOS',
    aircraftId: 'D-AFLO', arrivalTime: '2026-01-01T23:48:10Z', departureTime: '2026-01-02T00:36:10Z',
    assignment: { stand: 'A02', routeId: 'R-A02', fuel: 'FUEL-A02', tug: 'TUG-A01' },
  }],
};
const index = buildIndex(schedule);
const query: Query = { search: '', scope: 'all', sort: 'arrival', descending: false };

test('only the operational arrival uses its exact booking, never an adjacent visit or the forecast', () => {
  const originalArrival = Date.parse(first.arrivalTime);
  const stand = {
    id: 'current', flightId: first.flightId, originalArrival, kind: 'stand' as const, resourceId: 'A02',
    start: originalArrival + 780000, end: originalArrival + 2700000,
  };
  const day = {
    start: Date.parse('2026-01-02T00:00:00Z'), end: Date.parse('2026-01-03T00:00:00Z'),
    stepMs: 300000, intervalCount: 288, bookings: [
      { ...stand, id: 'later', originalArrival: originalArrival + 4800000, resourceId: 'A01' }, stand,
    ],
  };
  const visit = {
    arrival: originalArrival + 300000, departure: originalArrival + 3180000,
    assignment: { ...first.assignment, stand: 'A02', routeId: 'R-A02', tug: 'TUG-A06' },
  };
  const updated = { ...schedule, rows: [{ ...first, visit }, schedule.rows[1]], day };
  expect(rotationAt(updated, 0).bookings?.stand).toBe(stand);
  expect(rotationAt(updated, 0).bookings?.tug).toBeUndefined();
  expect(rotationAt(updated, 0)).toMatchObject(visit);
  expect(rotationAt(updated, 2)).toEqual(rotationAt(schedule, 2));
  expect(first.assignment.stand).toBe('A05');
  const records = buildIndex(updated);
  expect(records[0].date).toBe('2026-01-02');
  expect([...findRotations(records, { ...query, search: 'BA284 2026-01-02 TUG-A06' })]).toEqual([0]);
  expect(findRotations(records, { ...query, scope: 'forecast', search: 'TUG-A06' })).toHaveLength(0);
  expect(records.at(-2)).toEqual(index.at(-2));
});

test('only the server cycle is editable; forecast follows the same assignments and UTC offsets', () => {
  expect(rotationAt(schedule, 0).operational).toBe(first);
  const next = rotationAt(schedule, 2);
  expect(next.operational).toBeUndefined();
  expect(next.assignment).toEqual(first.assignment);
  expect(next.arrival).toBe(Date.parse('2026-01-02T01:18:10Z'));
  expect(next.departure - next.arrival).toBe(48 * 60000);
  expect(next.aircraftId).not.toBe(first.aircraftId);
  for (const i of [0, 1, 2, 37, 38, 390, 99999]) {
    const r = rotationAt(schedule, i);
    expect(index[i].arrival).toBe(r.arrival);
    expect(index[i].date).toBe(new Date(r.arrival).toISOString().slice(0, 10));
    expect(index[i].text).toContain(`${r.inbound} ${r.outbound} ${r.origin} ${r.destination} ${r.aircraftId}`);
  }
});

test('sorts the entire horizon, filters by scope, date and multiple fields, and breaks ties by time', () => {
  const order = findRotations(index, query);
  expect(order.length).toBe(100000);
  expect(new Set(order).size).toBe(100000);
  expect(order[0]).toBe(1);
  expect(order.at(-1)).toBe(99998);
  expect(findRotations(index, { ...query, descending: true })[0]).toBe(99998);
  expect([...findRotations(index, { ...query, scope: 'operational', sort: 'stand' })]).toEqual([1, 0]);
  const filtered = findRotations(index, {
    ...query, scope: 'forecast', sort: 'origin', search: '  Lhr  FUEL-A03  2026-01-02 ',
  });
  expect(filtered.length).toBe(18);
  expect(filtered[0]).toBe(2);
  expect(filtered.at(-1)).toBe(36);
  expect(findRotations(index, { ...query, search: 'BA284', scope: 'forecast' }).length).toBe(0);
});

test('displayed UTC arrival dates match ISO dates, including in multi-field searches', () => {
  const search = (text: string) => findRotations(index, { ...query, search: text });
  const arrivals = search('01 Jan 2026');
  expect([...arrivals]).toEqual([1, 0]);
  expect(arrivals).toEqual(search('2026-01-01'));
  expect(search('LHR  02 jan 2026 FUEL-A03')).toEqual(search('LHR 2026-01-02 FUEL-A03'));
  expect(search('01 Sept 2026')).toEqual(search('2026-09-01'));
});

test('overscan is bounded at the first, partial, last and empty windows', () => {
  expect(visibleRange(100000, 0, 680, 68)).toEqual({ first: 0, end: 10, from: 0, to: 17 });
  expect(visibleRange(100000, 3400001, 680, 68)).toEqual({ first: 50000, end: 50011, from: 49993, to: 50018 });
  expect(visibleRange(100000, 13599728, 272, 136)).toEqual({ first: 99998, end: 100000, from: 99991, to: 100000 });
  expect(visibleRange(0, 0, 500, 68)).toEqual({ first: 0, end: 0, from: 0, to: 0 });
});
