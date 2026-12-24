import type { FlightState } from './simulation';

export type Lane = 'stand' | 'fuel' | 'tug';
export type Assignment = Record<Lane, string> & { routeId: string };

export interface Plan {
  version: number;
  assignments: Record<string, Assignment>;
  // Sparse exceptions keyed by booking ID. Legacy plans only have assignments.
  bookingOverrides?: Record<string, Booking>;
}

// UTC epoch milliseconds. The original arrival identifies the rotation even
// after its half-open [start, end) reservation moves across midnight.
export interface Booking {
  id: string;
  flightId: string;
  originalArrival: number;
  kind: Lane;
  resourceId: string;
  start: number;
  end: number;
}

export interface BookingDay {
  start: number;
  end: number;
  stepMs: number;
  intervalCount: number;
  bookings: Booking[];
}

export type BookingEdit =
  | { type: 'move'; steps: number; resourceId?: string }
  | { type: 'resize'; edge: 'start' | 'end'; steps: number };

export interface BookingChange {
  bookingId: string;
  version: number;
  edit: BookingEdit;
}

export interface Move {
  flightId: string;
  kind: Lane;
  target: string;
  version: number;
}

// The server enriches a point edit with the fields read by existing clients.
export type Dispatch = Move | (Move & BookingChange);

// Half-open reservation, in seconds from the start of the repeating cycle.
export interface Slot {
  start: number;
  duration: number;
}

export interface ScheduleRow extends Pick<FlightState, 'flightId' | 'arrivalTime' | 'departureTime'> {
  // The recurring fields above anchor the forecast and booking IDs. The
  // operational visit includes resources even outside the visible UTC day.
  visit?: { arrival: number; departure: number; assignment: Assignment };
  inbound: string;
  outbound: string;
  aircraftId: string;
  origin: string;
  destination: string;
  assignment: Assignment;
  slots: Record<Lane, Slot>;
}

export interface Schedule {
  version: number;
  // Absent from legacy cycle-only schedules.
  modelTime?: string;
  day?: BookingDay;
  // Landing and takeoff in UTC epoch milliseconds, keyed by flightId:originalArrival.
  visitTimes?: Record<string, { arrival: number; departure: number }>;
  // UTC epoch milliseconds of the first grid line for each type of resource.
  windows: Record<Lane, number>;
  cycleSeconds: number;
  lanes: Record<Lane, string[]>;
  rows: ScheduleRow[];
}

export interface Conflict {
  code: 'stale' | 'overlap' | 'infeasible';
  message: string;
  proposedStart?: number;
  blockingFlightId?: string;
  blockingBookingId?: string;
}

export interface ScheduleSnapshot extends Schedule {
  // Only the latest rejection of the current plan; an accepted move supersedes it.
  rejection?: { id: string; move: Dispatch; conflict: Conflict };
}

export interface MoveResult {
  schedule: ScheduleSnapshot;
  conflict?: Conflict;
}
