import type { FlightState } from './simulation';

export type Lane = 'stand' | 'fuel' | 'tug';
export type Assignment = Record<Lane, string> & { routeId: string };

export interface Plan {
  version: number;
  assignments: Record<string, Assignment>;
}

export interface Move {
  flightId: string;
  kind: Lane;
  target: string;
  version: number;
}

// Half-open reservation, in seconds from the start of the repeating cycle.
export interface Slot {
  start: number;
  duration: number;
}

export interface ScheduleRow extends Pick<FlightState, 'flightId' | 'arrivalTime' | 'departureTime'> {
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
  // UTC epoch milliseconds of the first grid line for each type of resource.
  windows: Record<Lane, number>;
  cycleSeconds: number;
  lanes: Record<Lane, string[]>;
  rows: ScheduleRow[];
}

export interface Conflict {
  code: 'stale' | 'overlap';
  message: string;
  blockingFlightId?: string;
}

export interface ScheduleSnapshot extends Schedule {
  // Only the latest rejection of the current plan; an accepted move supersedes it.
  rejection?: { id: string; move: Move; conflict: Conflict };
}

export interface MoveResult {
  schedule: ScheduleSnapshot;
  conflict?: Conflict;
}
