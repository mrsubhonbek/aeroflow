import type { Airport, Analytics, SimulationFrame, Utilization } from '@aeroflow/shared';

export interface Observations {
  airport: Airport;
  startTime: string;
  endTime: string;
  samples: Pick<SimulationFrame, 'stands' | 'resources'>[];
  accepted: number;
  rejected: Analytics['rejected'];
}

// Each persisted frame describes [modelTime, next modelTime). The newest
// frame closes the previous interval and has no elapsed time of its own yet.
export function summarize(data: Observations): Analytics {
  const { airport, samples, startTime, endTime, accepted, rejected } = data;
  const durationSeconds = samples.length * airport.stepSeconds;
  const busy = new Map<string, number>();
  const add = (id: string) => busy.set(id, (busy.get(id) ?? 0) + airport.stepSeconds);
  for (const sample of samples) {
    for (const stand of sample.stands) if (stand.occupiedBy !== null) add(stand.standId);
    for (const resource of sample.resources) if (resource.status !== 'idle') add(resource.resourceId);
  }
  function usage({ id }: { id: string }): Utilization {
    const busySeconds = busy.get(id) ?? 0;
    return { id, busySeconds, percent: durationSeconds ? busySeconds * 100 / durationSeconds : 0 };
  }
  return {
    startTime, endTime, durationSeconds, cycleSeconds: airport.cycleSeconds, accepted, rejected,
    stands: airport.stands.map(usage),
    fuel: airport.resources.filter(r => r.kind === 'fuel-truck').map(usage),
    tugs: airport.resources.filter(r => r.kind === 'tug').map(usage),
  };
}
