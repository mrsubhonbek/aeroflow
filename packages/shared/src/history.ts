import type { Airport } from './simulation';
import type { Conflict, Dispatch } from './schedule';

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
  rejected: Record<'overlap' | 'stale', number>;
}

export interface RecordedAction {
  afterSequence: number;
  version: number;
  move: Dispatch;
  rejection: Conflict['code'] | null;
}

export interface Recording {
  airport: Airport;
  lastSequence: number;
  actions: RecordedAction[];
}
