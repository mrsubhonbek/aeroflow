import type { Airport, Booking, BookingDay, BookingEdit, Lane, Plan } from '@aeroflow/shared';
import { occupancy } from './allocations';

const dayMs = 86_400_000;
const stepMs = 5 * 60_000;
const kinds: Lane[] = ['stand', 'fuel', 'tug'];

function baseBooking(plan: Plan, flightId: string, originalArrival: number, kind: Lane): Booking {
  const { start, end } = occupancy[kind];
  return {
    id: `${flightId}:${kind}:${originalArrival}`, flightId, originalArrival, kind,
    resourceId: plan.assignments[flightId][kind],
    start: originalArrival + start * 1000, end: originalArrival + end * 1000,
  };
}

export function bookingFor(plan: Plan, rotation: Pick<Booking, 'flightId' | 'originalArrival'>, kind: Lane) {
  const base = baseBooking(plan, rotation.flightId, rotation.originalArrival, kind);
  return plan.bookingOverrides?.[base.id] ?? base;
}

// Keep full intervals: adjacent windows must see the same crossing booking.
export function bookingsBetween(airport: Airport, plan: Plan, from: number, to: number): Booking[] {
  if (from >= to) return [];
  const overrides = plan.bookingOverrides ?? {};
  // An exception can enter the window even if its original rotation is outside it.
  const bookings = Object.values(overrides).filter(b => b.start < to && b.end > from);
  const epoch = Date.parse(airport.startTime);
  const cycle = airport.cycleSeconds * 1000;
  for (const flight of airport.flights) {
    const anchor = epoch + flight.arrivalOffsetSeconds * 1000;
    for (const kind of kinds) {
      const { start, end } = occupancy[kind];
      // First repetition ending strictly after `from`, including negative cycles.
      const first = Math.floor((from - anchor - end * 1000) / cycle) + 1;
      for (let arrival = anchor + first * cycle; arrival + start * 1000 < to; arrival += cycle) {
        const booking = baseBooking(plan, flight.id, arrival, kind);
        if (!overrides[booking.id]) bookings.push(booking);
      }
    }
  }
  return bookings.sort((a, b) => a.start - b.start || a.id.localeCompare(b.id));
}

export function bookingDay(airport: Airport, plan: Plan, modelTime: string): BookingDay {
  const start = Math.floor(Date.parse(modelTime) / dayMs) * dayMs;
  const end = start + dayMs;
  return { start, end, stepMs, intervalCount: dayMs / stepMs, bookings: bookingsBetween(airport, plan, start, end) };
}

// Describe the request independently of whether it can be committed.
export function requestedBooking(current: Booking, edit: BookingEdit): Booking {
  const delta = edit.steps * stepMs;
  if (edit.type === 'resize') return { ...current, [edit.edge]: current[edit.edge] + delta };
  return {
    ...current, start: current.start + delta, end: current.end + delta,
    resourceId: edit.resourceId ?? current.resourceId,
  };
}

// Calculate a candidate only. Resource conflicts and flight phase constraints
// must be checked against the whole candidate before committing it.
export function proposeBookingEdit(
  plan: Plan, booking: Booking, edit: BookingEdit, modelTime: string,
): Plan | undefined {
  if (!Number.isSafeInteger(edit.steps)) return;
  const now = Date.parse(modelTime);
  const delta = edit.steps * stepMs;
  const { flightId, originalArrival, kind } = booking;
  const linked = kind === 'stand' && edit.type === 'move' && delta !== 0;
  const overrides = { ...plan.bookingOverrides };
  for (const lane of linked ? kinds : [kind]) {
    const base = baseBooking(plan, flightId, originalArrival, lane);
    const current = overrides[base.id] ?? base;
    if (current.end <= now || (delta !== 0 && current.start <= now)) return;
    const next = requestedBooking(current, lane === kind ? edit : { type: 'move', steps: edit.steps });
    if (!Number.isSafeInteger(next.start) || !Number.isSafeInteger(next.end)) return;
    if (delta !== 0 && next.start <= now) return;
    if (next.end - next.start < base.end - base.start) return;
    if (delta === 0 && next.resourceId === current.resourceId) return plan;
    if (next.start === base.start && next.end === base.end && next.resourceId === base.resourceId) {
      delete overrides[base.id];
    } else {
      overrides[base.id] = next;
    }
  }
  return { ...plan, version: plan.version + 1, bookingOverrides: overrides };
}
