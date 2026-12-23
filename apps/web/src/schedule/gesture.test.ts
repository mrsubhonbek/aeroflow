import { expect, test } from 'vitest';
import type { Booking, BookingDay } from '@aeroflow/shared';
import { previewEdit, zoneAt } from './gesture';

const day: BookingDay = { start: 0, end: 86400000, stepMs: 300000, intervalCount: 288, bookings: [] };
const tug: Booking = {
  id: 'visit', flightId: 'F01', kind: 'tug', resourceId: 'TUG-A01', originalArrival: 3610000,
  start: 5830000, end: 6070000,
};

test('short and clipped cards have two distinct edges and a movable middle', () => {
  for (const width of [8, 48, 204.8]) {
    expect(zoneAt(1, width)).toBe('start');
    expect(zoneAt(width / 2, width)).toBe('move');
    expect(zoneAt(width - 1, width)).toBe('end');
  }
  expect(zoneAt(12, 48)).toBe('move');
  expect(zoneAt(35, 48)).toBe('move');
  expect(zoneAt(36, 48)).toBe('end');
});

test('diagonal motion snaps symmetrically from the original seconds in one edit', () => {
  const target = 'TUG-A05';
  for (const sign of [-1, 1]) {
    expect(previewEdit(day, tug, 'move', sign * 0.49, tug.resourceId, 0)).toBeUndefined();
    expect(previewEdit(day, tug, 'move', sign * 0.5, target, 0)).toEqual({
      booking: { ...tug, start: tug.start + sign * day.stepMs, end: tug.end + sign * day.stepMs, resourceId: target },
      edit: { type: 'move', steps: sign, resourceId: target },
    });
  }
});

test('each edge stops at the original 32/18/4 minute minimum without changing lane or opposite edge', () => {
  for (const kind of ['stand', 'fuel', 'tug'] as const) {
    const minutes = { stand: 32, fuel: 18, tug: 4 }[kind];
    const base = { ...tug, kind, end: tug.start + minutes * 60000 };
    for (const edge of ['start', 'end'] as const) {
      const step = edge === 'start' ? -1 : 1;
      expect(previewEdit(day, base, edge, -step, 'other', 0)).toBeUndefined();
      const extended = previewEdit(day, base, edge, step, 'other', 0)!;
      expect(extended.booking).toEqual({ ...base, [edge]: base[edge] + step * day.stepMs });
      expect(previewEdit(day, extended.booking, edge, -step * 5, 'other', 0)).toEqual({
        booking: base, edit: { type: 'resize', edge, steps: -step },
      });
    }
  }
});

test('completed bookings are immutable; an active one can only change resources', () => {
  expect(previewEdit(day, tug, 'move', 2, 'other', tug.end)).toBeUndefined();
  expect(previewEdit(day, tug, 'end', 2, 'other', tug.start)).toBeUndefined();
  expect(previewEdit(day, tug, 'move', 2, tug.resourceId, tug.start)).toBeUndefined();
  expect(previewEdit(day, tug, 'move', 2, 'other', tug.start)).toEqual({
    booking: { ...tug, resourceId: 'other' }, edit: { type: 'move', steps: 0, resourceId: 'other' },
  });
});
