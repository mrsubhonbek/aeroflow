import type {
  Airport, BookingChange, Conflict, Dispatch, Plan, Schedule, SimulationFrame,
} from '@aeroflow/shared';
import { scheduleFor, staleVersion } from './allocations';
import { bookingDay, bookingFor, proposeBookingEdit, requestedBooking } from './bookings';
import { rotationConflict, rotationTiming, visitAssignment } from './rotation';

export function dailyScheduleFor(airport: Airport, frame: SimulationFrame, plan: Plan) {
  const schedule = scheduleFor(airport, frame, plan);
  for (const row of schedule.rows) {
    const timing = rotationTiming(plan, { flightId: row.flightId, originalArrival: Date.parse(row.arrivalTime) });
    row.visit = {
      arrival: timing.phases.landing, departure: timing.phases.takeoff,
      assignment: visitAssignment(airport, plan, timing),
    };
  }
  const day = bookingDay(airport, plan, frame.modelTime);
  const visitTimes: NonNullable<Schedule['visitTimes']> = {};
  for (const booking of day.bookings) {
    const key = `${booking.flightId}:${booking.originalArrival}`;
    if (visitTimes[key]) continue;
    const { landing, takeoff } = rotationTiming(plan, booking).phases;
    visitTimes[key] = { arrival: landing, departure: takeoff };
  }
  return { ...schedule, modelTime: frame.modelTime, day, visitTimes };
}

type DailySchedule = ReturnType<typeof dailyScheduleFor>;
type Decision = { move: Dispatch } & ({ updated: Plan; conflict?: never } | { conflict: Conflict; updated?: never });

export function validChange(input: unknown, schedule: DailySchedule): input is BookingChange {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length !== 3) return false;
  const { bookingId, version, edit } = input as BookingChange;
  if (typeof bookingId !== 'string' || !Number.isSafeInteger(version) || version < 0 ||
    !edit || typeof edit !== 'object' || Array.isArray(edit) ||
    !Number.isSafeInteger(edit.steps) || Math.abs(edit.steps) >= schedule.day.intervalCount) return false;
  const keys = Object.keys(edit).length;
  if (edit.type === 'resize') return keys === 3 && (edit.edge === 'start' || edit.edge === 'end');
  if (edit.type !== 'move') return false;
  return keys === 2 || (keys === 3 && typeof edit.resourceId === 'string');
}

// The day describes the submitted version; only the locked plan can be edited.
export function decideChange(
  airport: Airport, plan: Plan, schedule: DailySchedule, input: unknown,
): Decision | undefined {
  if (!validChange(input, schedule)) return;
  const { bookingId, edit, version } = input;
  const booking = schedule.day.bookings.find(b => b.id === bookingId);
  if (!booking) return;
  const { flightId, kind } = booking;
  const proposed = requestedBooking(booking, edit);
  const target = proposed.resourceId;
  if (!schedule.lanes[kind].includes(target)) return;
  const move = { bookingId, edit, version, flightId, kind, target };
  if (version !== plan.version) return { move, conflict: { ...staleVersion, proposedStart: proposed.start } };

  const updated = proposeBookingEdit(plan, booking, edit, schedule.modelTime);
  if (!updated) {
    return { move, conflict: { code: 'infeasible', message: 'Check the model time and minimum reservation duration.' } };
  }
  const changed = bookingFor(updated, booking, kind);
  if (changed.start >= schedule.day.end || changed.end <= schedule.day.start) {
    return { move, conflict: { code: 'infeasible', message: 'The booking must intersect the current UTC day.' } };
  }
  const conflict = rotationConflict(airport, plan, updated, booking, Date.parse(schedule.modelTime));
  return conflict ? { move, conflict } : { move, updated };
}
