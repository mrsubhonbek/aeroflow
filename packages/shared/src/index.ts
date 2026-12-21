export interface ServiceCheck {
  available: boolean;
  durationMs: number;
}

export interface HealthReport {
  postgres: ServiceCheck;
  redis: ServiceCheck;
}

export type * from './simulation';
export type * from './schedule';
export type * from './history';
