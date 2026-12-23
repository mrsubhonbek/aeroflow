import type { Airport, Booking, Conflict, Phase, Plan } from '@aeroflow/shared';
import { starts, travel } from './allocations';
import { bookingFor, bookingsBetween } from './bookings';

const approach = starts.servicing * 1000;
const departure = (starts.airborne - starts.taxiOut) * 1000;

// Travel is part of the vehicle reservation, not time working on the aircraft.
function work(booking: Booking) {
  return { start: booking.start + travel * 1000, end: booking.end - travel * 1000 };
}

// Absolute UTC boundaries for one aircraft visit, including the two portions
// outside stand occupancy. Never infer the visit from the edited start time.
export function rotationTiming(plan: Plan, rotation: Pick<Booking, 'flightId' | 'originalArrival'>) {
  const stand = bookingFor(plan, rotation, 'stand');
  const fuel = bookingFor(plan, rotation, 'fuel');
  const tug = bookingFor(plan, rotation, 'tug');
  const fueling = work(fuel);
  const towing = work(tug);
  const landing = stand.start - approach;
  const phases: Record<Phase, number> = {
    landing, taxiIn: landing + starts.taxiIn * 1000,
    servicing: stand.start, boarding: fueling.end, pushback: towing.start,
    taxiOut: stand.end, takeoff: stand.end + (starts.takeoff - starts.taxiOut) * 1000,
    airborne: stand.end + departure,
  };
  return { stand, fuel, tug, fueling, towing, phases };
}

export function blockedBy(booking: Booking, message: string): Conflict {
  return { code: 'overlap', message, blockingFlightId: booking.flightId, blockingBookingId: booking.id };
}

export function rotationConflict(
  airport: Airport, previous: Plan, candidate: Plan, booking: Booking, now: number,
): Conflict | undefined {
  const before = rotationTiming(previous, booking).phases;
  const { stand, fuel, tug, fueling, towing, phases } = rotationTiming(candidate, booking);
  // A future stand can belong to an aircraft that has already landed. Neither
  // remove a phase that has started nor retroactively start its replacement.
  for (const phase of Object.keys(phases) as Phase[]) {
    if (before[phase] !== phases[phase] && Math.min(before[phase], phases[phase]) <= now) {
      return { code: 'infeasible', message: `Cannot reschedule ${phase} at or before the current model time.` };
    }
  }
  if (fueling.start < stand.start || fueling.end > towing.start || towing.end > stand.end) {
    return { code: 'infeasible', message: 'Fueling and pushback must fit in order within stand occupancy.' };
  }

  // Expand the query for other visits' taxi/flight time. A stand ending at
  // landing - departure, or starting at airborne + approach, only touches.
  const nearby = bookingsBetween(airport, candidate, phases.landing - departure, phases.airborne + approach);
  for (const item of [stand, fuel, tug]) {
    const other = nearby.find(b => b.id !== item.id && b.kind === item.kind && b.resourceId === item.resourceId
      && b.start < item.end && item.start < b.end);
    if (other) return blockedBy(other, `${item.resourceId} is reserved for another operation.`);
  }
  const aircraft = airport.flights.find(f => f.id === stand.flightId)!.aircraftId;
  const other = nearby.find(b => b.kind === 'stand' && b.id !== stand.id &&
    airport.flights.some(f => f.id === b.flightId && f.aircraftId === aircraft));
  if (other) return blockedBy(other, `${aircraft} is still required by another rotation.`);
}
