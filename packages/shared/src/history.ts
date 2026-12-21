import type { Airport } from './simulation';
import type { Conflict, Move } from './schedule';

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
  move: Move;
  rejection: Conflict['code'] | null;
}

export interface Recording {
  airport: Airport;
  lastSequence: number;
  actions: RecordedAction[];
}
