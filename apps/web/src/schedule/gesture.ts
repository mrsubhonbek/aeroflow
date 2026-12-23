import type { Booking, BookingDay, BookingEdit } from '@aeroflow/shared';

export type Zone = 'start' | 'move' | 'end';

export function zoneAt(x: number, width: number): Zone {
  // Even a clipped reservation keeps at least half its width for moving.
  const edge = Math.min(12, width / 4);
  return x < edge ? 'start' : x >= width - edge ? 'end' : 'move';
}

const minimumMinutes = { stand: 32, fuel: 18, tug: 4 };

// Only snap the displacement, never the timestamps. The server validates
// phases, linked operations and conflicts for the entire rotation on drop.
export function previewEdit(
  day: BookingDay, booking: Booking, zone: Zone, ticks: number, resourceId: string, now: number,
): { edit: BookingEdit; booking: Booking } | undefined {
  if (booking.end <= now) return;
  const next = { ...booking };
  let steps = Math.sign(ticks) * Math.round(Math.abs(ticks));
  let edit: BookingEdit;
  if (zone === 'move') {
    if (booking.start <= now) steps = 0;
    if (!steps && resourceId === booking.resourceId) return;
    next.start += steps * day.stepMs;
    next.end += steps * day.stepMs;
    next.resourceId = resourceId;
    edit = { type: 'move', steps };
    if (resourceId !== booking.resourceId) edit.resourceId = resourceId;
  } else {
    if (booking.start <= now) return;
    const spare = booking.end - booking.start - minimumMinutes[booking.kind] * 60000;
    const limit = Math.floor(spare / day.stepMs);
    steps = zone === 'start' ? Math.min(steps, limit) : Math.max(steps, -limit);
    if (!steps) return;
    next[zone] += steps * day.stepMs;
    edit = { type: 'resize', edge: zone, steps };
  }
  if (next.start >= day.end || next.end <= day.start || Math.abs(steps) >= day.intervalCount) return;
  return { edit, booking: next };
}
