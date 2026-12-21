import type {
  Airport, FlightState, Phase, Plan, Point, Resource, ResourceState, Route, SimulationFrame,
} from '@aeroflow/shared';
import { initialPlan, starts, travel } from './allocations';

const phases = Object.keys(starts) as Phase[];
const iso = (ms: number) => new Date(ms).toISOString();
const distance = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.y - a.y);

function interpolate(a: Point, b: Point, fraction: number): Point {
  return { x: a.x + (b.x - a.x) * fraction, y: a.y + (b.y - a.y) * fraction };
}

// Parameterize the path by distance so unequal segments do not cause speed jumps.
function follow(points: Point[], progress: number) {
  const lengths = points.slice(1).map((point, i) => distance(points[i], point));
  let remaining = progress * lengths.reduce((sum, length) => sum + length, 0);
  let i = 0;
  while (i < lengths.length - 1 && remaining >= lengths[i]) {
    remaining -= lengths[i++];
  }
  const a = points[i];
  const b = points[i + 1];
  return {
    position: interpolate(a, b, remaining / lengths[i]),
    heading: (Math.atan2(b.x - a.x, a.y - b.y) * 180 / Math.PI + 360) % 360,
  };
}

function aircraftPose(route: Route, phase: Phase, elapsed: number) {
  if (phase === 'airborne') return { position: null, heading: null };
  if (phase === 'servicing' || phase === 'boarding') {
    return { position: route.pushback[0], heading: 180 };
  }
  const next = phases[phases.indexOf(phase) + 1];
  const progress = (elapsed - starts[phase]) / (starts[next] - starts[phase]);
  const pose = follow(route[phase], progress);
  if (phase === 'pushback') pose.heading = (pose.heading + 180) % 360;
  return pose;
}

function vehicle(
  resource: Resource, flightId: string, route: Route, elapsed: number,
): ResourceState {
  const tug = resource.kind === 'tug';
  const start = tug ? starts.pushback : starts.servicing;
  const end = tug ? starts.taxiOut : starts.boarding;
  const { base, id: resourceId } = resource;
  if (elapsed < start - travel || elapsed >= end + travel) {
    return { resourceId, flightId: null, status: 'idle', position: base };
  }
  const stand = route.pushback[0];
  const target = tug ? { x: stand.x, y: stand.y + 20 } : { x: stand.x + 25, y: stand.y };
  if (elapsed < start) {
    const position = interpolate(target, base, (start - elapsed) / travel);
    return { resourceId, flightId, status: 'approaching', position };
  }
  if (tug) {
    const progress = Math.min(1, (elapsed - start) / (end - start));
    target.y = follow(route.pushback, progress).position.y + 20;
  }
  if (elapsed < end) return { resourceId, flightId, status: 'working', position: target };
  const position = interpolate(target, base, (elapsed - end) / travel);
  return { resourceId, flightId, status: 'returning', position };
}

export function nextFrame(
  airport: Airport, previous?: SimulationFrame, plan: Plan = previous?.plan ?? initialPlan(airport),
): SimulationFrame {
  const sequence = previous ? previous.sequence + 1 : 0;
  const seconds = sequence * airport.stepSeconds;
  const time = Date.parse(airport.startTime) + seconds * 1000;
  const flights: FlightState[] = [];
  const resources: ResourceState[] = airport.resources.map(r => ({
    resourceId: r.id, flightId: null, status: 'idle', position: r.base,
  }));
  const stands: SimulationFrame['stands'] = airport.stands.map(s => ({ standId: s.id, occupiedBy: null }));
  const transitions: SimulationFrame['transitions'] = [];

  // Persisted flight order is the tie-breaker for changes on the same tick.
  for (const flight of airport.flights) {
    const elapsed = (seconds - flight.arrivalOffsetSeconds) % airport.cycleSeconds;
    const phase = phases.filter(key => elapsed >= starts[key]).at(-1)!;
    const flightId = flight.id;
    const assignment = plan.assignments[flightId];
    const route = airport.routes.find(r => r.id === assignment.routeId)!;
    const arrival = time - elapsed * 1000;
    flights.push({
      flightId, phase, arrivalTime: iso(arrival),
      departureTime: iso(arrival + starts.takeoff * 1000),
      ...aircraftPose(route, phase, elapsed),
    });
    const from = previous?.flights.find(state => state.flightId === flightId)?.phase;
    if (from && from !== phase) transitions.push({ flightId, from, to: phase });

    const occupied = elapsed >= starts.servicing && elapsed < starts.taxiOut;
    if (occupied) stands.find(s => s.standId === assignment.stand)!.occupiedBy = flightId;
    for (const id of [assignment.fuel, assignment.tug]) {
      const index = airport.resources.findIndex(r => r.id === id);
      const state = vehicle(airport.resources[index], flightId, route, elapsed);
      if (state.status !== 'idle') resources[index] = state;
    }
  }
  return { sequence, modelTime: iso(time), flights, stands, resources, transitions, plan };
}
