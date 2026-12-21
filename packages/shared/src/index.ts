export interface ServiceCheck {
  available: boolean;
  durationMs: number;
}

export interface HealthReport {
  postgres: ServiceCheck;
  redis: ServiceCheck;
}
