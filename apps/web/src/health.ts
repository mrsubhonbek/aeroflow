import type { HealthReport, ServiceCheck } from '@aeroflow/shared';

export type Snapshot = {
  api: ServiceCheck;
  postgres?: ServiceCheck;
  redis?: ServiceCheck;
};

function isCheck(value: ServiceCheck | undefined) {
  return typeof value?.available === 'boolean'
    && Number.isFinite(value.durationMs) && value.durationMs >= 0;
}

export async function readHealth(): Promise<Snapshot> {
  const start = performance.now();
  const duration = () => Math.round(performance.now() - start);
  try {
    const response = await fetch('/api/health', { signal: AbortSignal.timeout(5000) });
    if (response.status === 200 || response.status === 503) {
      const report: HealthReport = await response.json();
      if (isCheck(report.postgres) && isCheck(report.redis)) {
        return {
          api: { available: true, durationMs: duration() },
          postgres: report.postgres,
          redis: report.redis,
        };
      }
    }
  } catch {
    // An unreachable API cannot tell us whether either dependency is down.
  }
  return { api: { available: false, durationMs: duration() } };
}

export function summary(snapshot?: Snapshot) {
  if (!snapshot) return { label: 'Checking services', tone: '' };
  if (!snapshot.api.available) return { label: 'API unavailable', tone: 'bad' };
  return snapshot.postgres?.available && snapshot.redis?.available
    ? { label: 'All systems operational', tone: 'good' }
    : { label: 'Service disruption', tone: 'bad' };
}
