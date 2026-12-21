import { expect, test } from 'vitest';
import { demo } from '../src/simulation/demo';
import { nextFrame } from '../src/simulation/engine';

function frameAt(sequence: number) {
  let frame = nextFrame(demo);
  while (frame.sequence < sequence) frame = nextFrame(demo, frame);
  return frame;
}

test('model time and route position advance independently of wall time', () => {
  const start = nextFrame(demo);
  expect(start.sequence).toBe(0);
  expect(start.modelTime).toBe(demo.startTime);
  expect(start.transitions).toEqual([]);
  expect(start.flights[0].phase).toBe('landing');
  const first = nextFrame(demo, start);
  expect(first.modelTime).toBe('2026-01-01T08:00:10.000Z');
  expect(first.transitions).toEqual([{ flightId: 'F01', from: 'landing', to: 'taxiIn' }]);
  expect(first.flights[0].position).toEqual({ x: 2600, y: 0 });
  const second = nextFrame(demo, first);
  expect(second.flights[0].position).toEqual({ x: 2600, y: 2560 / 36 });
  expect(second.flights[0].heading).toBe(180);
  expect(nextFrame(demo, JSON.parse(JSON.stringify(first)))).toEqual(second);
});

test('simultaneous phase changes keep flight order and update stands and vehicles together', () => {
  const before = frameAt(36);
  expect(before.resources[0].status).toBe('approaching');
  expect(before.stands[0].occupiedBy).toBeNull();
  const frame = nextFrame(demo, before);
  expect(frame.transitions).toEqual([
    { flightId: 'F01', from: 'taxiIn', to: 'servicing' },
    { flightId: 'F04', from: 'boarding', to: 'pushback' },
    { flightId: 'F05', from: 'taxiOut', to: 'takeoff' },
  ]);
  expect(frame.stands[0].occupiedBy).toBe('F01');
  expect(frame.flights[0].position).toEqual(demo.stands[0].position);
  expect(frame.resources[0]).toMatchObject({ resourceId: 'FUEL-A01', status: 'working', flightId: 'F01' });
  expect(frame.resources[0].position).not.toEqual(before.resources[0].position);
  expect(frame.resources.find(r => r.resourceId === 'TUG-A04')?.status).toBe('working');
  expect(frameAt(49).stands[3].occupiedBy).toBeNull();
});

test('a complete cycle repeats movement, not identifiers of events or timestamps', () => {
  const start = nextFrame(demo);
  let frame = start;
  const changes: string[] = [];
  for (let i = 0; i < demo.cycleSeconds / demo.stepSeconds; i++) {
    const next = nextFrame(demo, frame);
    for (const change of next.transitions) {
      if (change.flightId === 'F01') changes.push(change.to);
    }
    expect(next.flights.some(({ position }, index) => {
      const last = frame.flights[index].position;
      return position && last && (position.x !== last.x || position.y !== last.y);
    })).toBe(true);
    frame = next;
  }
  expect(changes).toEqual([
    'taxiIn', 'servicing', 'boarding', 'pushback', 'taxiOut', 'takeoff', 'airborne', 'landing',
  ]);
  expect(frame.sequence).toBe(480);
  expect(frame.modelTime).toBe('2026-01-01T09:20:00.000Z');
  expect(frame.flights[0].arrivalTime).not.toEqual(start.flights[0].arrivalTime);
  expect(frame.flights.map(f => f.position)).toEqual(start.flights.map(f => f.position));
  expect(frame.resources).toEqual(start.resources);
});
