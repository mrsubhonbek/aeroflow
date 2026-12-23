import type {
  Airport, BookingChange, Conflict, Dispatch, Move, Plan, SimulationFrame,
} from '@aeroflow/shared';
import { applyMove, conflictFor, scheduleFor, staleVersion, validMove } from './allocations';
import { bookingDay, bookingFor, bookingsBetween, proposeBookingEdit } from './bookings';
import { blockedBy, rotationConflict } from './rotation';

export function dailyScheduleFor(airport: Airport, frame: SimulationFrame, plan: Plan) {
  return {
    ...scheduleFor(airport, frame, plan),
    modelTime: frame.modelTime,
    day: bookingDay(airport, plan, frame.modelTime),
  };
}

type DailySchedule = ReturnType<typeof dailyScheduleFor>;
type Decision = { move: Dispatch } & ({ updated: Plan; conflict?: never } | { conflict: Conflict; updated?: never });

function validChange(input: unknown, schedule: DailySchedule): input is BookingChange {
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

// The old UI changes a repeating assignment. Its cycle check alone cannot see
// a reservation moved into the target lane by a previous point edit.
function legacyChange(airport: Airport, plan: Plan, schedule: DailySchedule, move: Move): Decision {
  const conflict = conflictFor(schedule, move);
  if (conflict) return { move, conflict };
  if (plan.assignments[move.flightId][move.kind] === move.target) return { move, updated: plan };
  const updated = applyMove(airport, plan, move);
  for (const other of Object.values(plan.bookingOverrides ?? {})) {
    if (other.kind !== move.kind || other.resourceId !== move.target) continue;
    const overlaps = bookingsBetween(airport, updated, other.start, other.end).some(b =>
      b.id !== other.id && b.flightId === move.flightId && b.kind === move.kind && b.resourceId === move.target);
    if (overlaps) return { move, conflict: blockedBy(other, `${move.target} is reserved for another operation.`) };
  }
  return { move, updated };
}

// Undefined means malformed input, not a rejected dispatch. Resolve all
// identity, timing and lane data from the same locked snapshot as the version.
export function decideChange(
  airport: Airport, plan: Plan, schedule: DailySchedule, input: unknown,
): Decision | undefined {
  if (validMove(input, schedule)) return legacyChange(airport, plan, schedule, input);
  if (!validChange(input, schedule)) return;
  const { bookingId, edit, version } = input;
  const booking = schedule.day.bookings.find(b => b.id === bookingId);
  if (!booking) return;
  const { flightId, kind } = booking;
  const target = edit.type === 'move' ? edit.resourceId ?? booking.resourceId : booking.resourceId;
  if (!schedule.lanes[kind].includes(target)) return;
  const move = { bookingId, edit, version, flightId, kind, target };
  if (version !== plan.version) return { move, conflict: staleVersion };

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
