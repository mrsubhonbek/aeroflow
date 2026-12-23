import { expect, test } from 'vitest';
import type { FlightState, ResourceState, Route, SimulationFrame } from '@aeroflow/shared';
import { fit, pan, positionAt, priorSample, project, vehiclePosition, zoomAt } from './geometry';

const route: Route = {
  id: 'R1',
  landing: [{ x: 100, y: 200 }, { x: 900, y: 200 }],
  taxiIn: [{ x: 900, y: 200 }, { x: 900, y: 500 }, { x: 400, y: 500 }],
  pushback: [{ x: 400, y: 500 }, { x: 400, y: 480 }],
  taxiOut: [{ x: 400, y: 480 }, { x: 100, y: 800 }],
  takeoff: [{ x: 100, y: 800 }, { x: 900, y: 800 }],
};

test('fits translated geometry without stretching or flipping local metres', () => {
  const view = fit({ routes: [route] }, 1140, 710);
  expect(project(view, { x: 500, y: 500 })).toEqual({ x: 570, y: 355 });
  expect(project(view, { x: 600, y: 600 })).toEqual({ x: 670, y: 455 });
});

test('cursor zoom preserves the point under the cursor and panning uses screen pixels', () => {
  const view = fit({ routes: [route] }, 1140, 710);
  const stand = route.pushback[0];
  const cursor = project(view, stand);
  const zoomed = zoomAt(view, 2, cursor);
  expect(project(zoomed, stand)).toEqual(cursor);
  expect(project(pan(zoomed, 36, -21), stand)).toEqual({ x: cursor.x + 36, y: cursor.y - 21 });
  expect(zoomAt(view, 0.1).zoom).toBe(1);
  expect(zoomAt(view, 20).zoom).toBe(7);
});

test('positions stay on taxiway legs, reach the server sample and never extrapolate', () => {
  const a: FlightState = {
    flightId: 'F1', arrivalTime: '08:00', departureTime: '08:30', phase: 'taxiIn',
    heading: 180, position: { x: 900, y: 470 },
  };
  const b = { ...a, heading: 270, position: { x: 890, y: 500 } };
  expect(positionAt(a, b, route, 0)).toEqual(a.position);
  expect(positionAt(a, b, route, 0.5)).toEqual({ x: 900, y: 490 });
  expect(positionAt(a, b, route, 0.75)).toEqual({ x: 900, y: 500 });
  expect(positionAt(a, b, route, 1)).toEqual(b.position);
  expect(positionAt(a, b, route, 2)).toEqual(b.position);
  expect(positionAt(undefined, b, route, 0)).toEqual(b.position);
  expect(positionAt(a, { ...b, position: null }, route, 0.5)).toBeNull();
});

test('aircraft and vehicle interpolation requires consecutive samples of the same visit and route', () => {
  const flight: FlightState = {
    flightId: 'F1', arrivalTime: '2026-01-01T08:00:00Z', departureTime: '2026-01-01T08:48:00Z',
    heading: 90, position: route.takeoff[1], phase: 'takeoff',
  };
  const unit: ResourceState = { resourceId: 'T1', flightId: 'F1', status: 'working', position: { x: 10, y: 20 } };
  const assignment = { stand: 'A1', fuel: 'FUEL1', tug: 'T1', routeId: 'R1' };
  const before: SimulationFrame = {
    sequence: 10, modelTime: flight.departureTime, flights: [flight], resources: [unit], transitions: [], stands: [],
    plan: { version: 1, assignments: { F1: assignment } },
  };
  const moved = { ...unit, position: { x: 40, y: 60 } };
  const after = { ...before, sequence: 11, resources: [moved], plan: { ...before.plan!, version: 2 } };
  expect(priorSample(before, after, 'F1')).toBe(flight);
  expect(vehiclePosition(before, after, moved, 0.5)).toEqual({ x: 25, y: 40 });
  const landing: FlightState = {
    ...flight, phase: 'landing', originalArrival: Date.parse('2026-01-01T09:20:00Z'),
    arrivalTime: '2026-01-01T08:50:00Z', position: route.landing[0],
  };
  for (const next of [
    { ...after, flights: [landing] },
    { ...after, sequence: 12 },
    { ...after, plan: { version: 2, assignments: { F1: { ...assignment, stand: 'A2', routeId: 'R2' } } } },
  ]) {
    expect(priorSample(before, next, 'F1')).toBeUndefined();
    expect(vehiclePosition(before, next, moved, 0)).toEqual(moved.position);
  }
  for (const flightId of [null, 'F2']) {
    expect(vehiclePosition(before, after, { ...moved, flightId }, 0.5)).toEqual(moved.position);
  }
});
