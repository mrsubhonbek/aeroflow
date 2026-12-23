import { expect, test } from 'vitest';
import type { ScheduleSnapshot } from '@aeroflow/shared';
import { receive } from './dispatch';

function snapshot(version: number, id?: string): ScheduleSnapshot {
  const slot = { start: 0, duration: 600 };
  return {
    version, cycleSeconds: 4800, windows: { stand: 0, fuel: 0, tug: 0 },
    lanes: { stand: ['A01'], fuel: ['FUEL-A01'], tug: ['TUG-A01'] },
    rows: [{
      flightId: 'F01', inbound: 'BA284', outbound: 'BA285', origin: 'LHR', destination: 'JFK',
      aircraftId: 'G-AFBA', arrivalTime: '2026-01-01T08:00:00Z', departureTime: '2026-01-01T08:48:00Z',
      assignment: { stand: 'A01', routeId: 'R-A01', fuel: 'FUEL-A01', tug: 'TUG-A01' },
      slots: { stand: slot, fuel: slot, tug: slot },
    }],
    rejection: id ? {
      id, move: { flightId: 'F01', kind: 'stand', target: 'A02', version },
      conflict: { code: 'overlap', message: 'A02 reserved', blockingFlightId: 'F02' },
    } : undefined,
  };
}

test('a late GET, PATCH or duplicate heartbeat cannot revert a newer board', () => {
  const board = receive({}, snapshot(3));
  expect(receive(board, snapshot(1, '10'))).toBe(board);
  expect(receive(board, snapshot(2), 'Old success')).toBe(board);
  expect(receive(board, snapshot(3))).toBe(board);
  const confirmed = receive(board, snapshot(3), 'Saved');
  expect(confirmed.notice?.message).toBe('Saved');
  expect(receive(confirmed, snapshot(3))).toBe(confirmed);
});

test('rejections do not reindex the schedule and only the latest conflict survives until correction', () => {
  const board = receive({}, snapshot(4, '9'));
  const rejected = receive(board, snapshot(4, '10'));
  expect(rejected.schedule).toBe(board.schedule);
  expect(rejected.notice).toMatchObject({ error: true, blocker: 'F02', kind: 'stand' });
  expect(receive(rejected, snapshot(4, '9'))).toBe(rejected);
  expect(receive(rejected, snapshot(4), 'Late success')).toBe(rejected);
  const corrected = receive(rejected, snapshot(5));
  expect(corrected.notice).toBeUndefined();
  expect(receive(corrected, snapshot(4, '11'))).toBe(corrected);
});

test('a later simulation window is restored even if the plan version did not change', () => {
  const board = receive({}, snapshot(3));
  const later = snapshot(3);
  later.windows.stand += 600000;
  const restored = receive(board, later);
  expect(restored.schedule?.windows.stand).toBe(600000);
  expect(receive(restored, snapshot(3))).toBe(restored);
});

test('an early landing changes just one operational anchor in the same window and late responses cannot undo it', () => {
  const first = { ...snapshot(3), modelTime: '2026-01-01T09:14:50Z' };
  const next = { ...first, modelTime: '2026-01-01T09:15:00Z',
    rows: [{ ...first.rows[0], arrivalTime: '2026-01-01T09:20:00Z' }] };
  const board = receive(receive({}, first), next);
  expect(board.schedule?.rows).toEqual(next.rows);
  expect(receive(board, first, 'Old success')).toBe(board);
  const rejected = receive(board, { ...first, rejection: snapshot(3, '12').rejection });
  expect(rejected.schedule).toBe(board.schedule);
  expect(rejected.notice?.error).toBe(true);
  expect(receive(rejected, first, 'Late success')).toBe(rejected);
});

test('heartbeats refresh booking eligibility without reindexing; midnight replaces the day even in the same window', () => {
  const first = snapshot(1);
  first.day = { start: 0, end: 86400000, stepMs: 300000, intervalCount: 288, bookings: [] };
  first.modelTime = '1970-01-01T23:59:40Z';
  const board = receive({}, first);
  const later = receive(board, { ...first, modelTime: '1970-01-01T23:59:50Z' });
  expect(later.schedule).toBe(board.schedule);
  expect(later.modelTime).toBe('1970-01-01T23:59:50Z');
  const midnight = receive(later, {
    ...first, modelTime: '1970-01-02T00:00:00Z', day: { ...first.day, start: 86400000, end: 172800000 },
  });
  expect(midnight.schedule?.day?.start).toBe(86400000);
  expect(receive(midnight, first)).toBe(midnight);
});
