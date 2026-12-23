import { expect, test } from 'vitest';
import { summarize, type Observations } from '../src/simulation/analytics';
import { demo } from '../src/simulation/demo';
import { nextFrame } from '../src/simulation/engine';

function report(samples: Observations['samples']) {
  return summarize({
    airport: demo, startTime: demo.startTime, samples,
    endTime: new Date(Date.parse(demo.startTime) + samples.length * 10000).toISOString(),
    accepted: 2, rejected: { overlap: 3, stale: 1, infeasible: 2 },
  });
}

test('four recorded steps count travel and work but not idle vehicles or rejected assignments', () => {
  const position = { x: 0, y: 0 };
  const statuses = ['approaching', 'working', 'returning', 'idle'] as const;
  const data = report(statuses.map((status, i) => ({
    stands: [{ standId: 'A01', occupiedBy: i < 2 ? 'F01' : null }],
    resources: [
      { resourceId: 'FUEL-A02', status, flightId: i < 3 ? 'F01' : null, position },
      { resourceId: 'TUG-A01', status: i === 1 ? 'working' : 'idle', flightId: i === 1 ? 'F01' : null, position },
    ],
  })));
  expect(data).toMatchObject({ durationSeconds: 40, accepted: 2, rejected: { overlap: 3, stale: 1, infeasible: 2 } });
  expect(data.stands[0]).toEqual({ id: 'A01', busySeconds: 20, percent: 50 });
  expect(data.stands[1]).toEqual({ id: 'A02', busySeconds: 0, percent: 0 });
  expect(data.fuel[1]).toEqual({ id: 'FUEL-A02', busySeconds: 30, percent: 75 });
  expect(data.tugs[0]).toEqual({ id: 'TUG-A01', busySeconds: 10, percent: 25 });
});

test('the initial snapshot alone cannot contribute busy time', () => {
  const data = report([]);
  expect(data.durationSeconds).toBe(0);
  for (const row of [...data.stands, ...data.fuel, ...data.tugs]) {
    expect(row).toMatchObject({ busySeconds: 0, percent: 0 });
  }
});

test('each unit completes one rotation in 80 model minutes, including intervals crossing the cycle boundary', () => {
  const samples = [nextFrame(demo)];
  while (samples.length < 480) samples.push(nextFrame(demo, samples.at(-1)));
  const data = report(samples);
  expect(data.durationSeconds).toBe(4800);
  for (const row of data.stands) expect(row).toMatchObject({ busySeconds: 1920, percent: 40 });
  for (const row of data.fuel) expect(row).toMatchObject({ busySeconds: 1080, percent: 22.5 });
  for (const row of data.tugs) expect(row).toMatchObject({ busySeconds: 240, percent: 5 });
});
