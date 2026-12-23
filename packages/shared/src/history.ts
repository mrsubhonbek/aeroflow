import type { Airport } from './simulation';
import type { Booking, Conflict, Dispatch } from './schedule';

export interface Utilization {
  id: string;
  busySeconds: number;
  percent: number;
}

export interface Analytics {
  startTime: string;
  endTime: string;
  durationSeconds: number;
  cycleSeconds: number;
  stands: Utilization[];
  fuel: Utilization[];
  tugs: Utilization[];
  accepted: number;
  rejected: Record<Conflict['code'], number>;
}

export interface RecordedAction {
  afterSequence: number;
  version: number;
  move: Dispatch;
  rejection: Conflict['code'] | null;
  // Recurring dispatches have no single booking. A rejected proposal is
  // never an applied interval, even if another decision shares this frame.
  before?: Booking;
  after?: Booking;
  proposed?: Booking;
}

export interface Recording {
  airport: Airport;
  lastSequence: number;
  actions: RecordedAction[];
}
