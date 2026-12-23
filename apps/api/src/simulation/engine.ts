import type {
  Airport, FlightState, Phase, Plan, Point, Resource, ResourceState, Route, SimulationFrame,
} from '@aeroflow/shared';
import { initialPlan, starts } from './allocations';
import { rotationsAt, type rotationTiming } from './rotation';

type Timing = ReturnType<typeof rotationTiming>;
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

function aircraftPose(route: Route, phase: Phase, timing: Timing, time: number) {
  if (phase === 'airborne') return { position: null, heading: null };
  if (phase === 'servicing' || phase === 'boarding') {
    return { position: route.pushback[0], heading: 180 };
  }
  // An extended stand may leave a wait between the tow and taxi-out.
  const start = timing.phases[phase];
  const next = phases[phases.indexOf(phase) + 1];
  const end = phase === 'pushback' ? timing.towing.end : timing.phases[next];
  const progress = Math.min(1, (time - start) / (end - start));
  const pose = follow(route[phase], progress);
  if (phase === 'pushback') pose.heading = (pose.heading + 180) % 360;
  return pose;
}

function vehicle(
  resource: Resource, route: Route, timing: Timing, time: number,
): ResourceState | undefined {
  const tug = resource.kind === 'tug';
  const booking = tug ? timing.tug : timing.fuel;
  if (time < booking.start || time >= booking.end) return;
  const { flightId } = booking;
  const { start, end } = tug ? timing.towing : timing.fueling;
  const { base, id: resourceId } = resource;
  const stand = route.pushback[0];
  const target = tug ? { x: stand.x, y: stand.y + 20 } : { x: stand.x + 25, y: stand.y };
  if (time < start) {
    const position = interpolate(target, base, (start - time) / (start - booking.start));
    return { resourceId, flightId, status: 'approaching', position };
  }
  if (tug) {
    const progress = Math.min(1, (time - start) / (end - start));
    const { position } = follow(route.pushback, progress);
    target.x = position.x;
    target.y = position.y + 20;
  }
  if (time < end) return { resourceId, flightId, status: 'working', position: target };
  const position = interpolate(target, base, (time - end) / (booking.end - end));
  return { resourceId, flightId, status: 'returning', position };
}

export function nextFrame(
  airport: Airport, previous?: SimulationFrame, source: SimulationFrame['plan'] = previous?.plan ?? initialPlan(airport),
): SimulationFrame {
  // A saved frame can be the source of the next tick. Never promote a
  // visit-specific assignment to a recurring one when resuming from it.
  const { baseAssignments, ...plan } = source;
  if (baseAssignments) plan.assignments = baseAssignments;
  let effective: Plan['assignments'] | undefined;
  const sequence = previous ? previous.sequence + 1 : 0;
  const time = Date.parse(airport.startTime) + sequence * airport.stepSeconds * 1000;
  const flights: FlightState[] = [];
  const resources: ResourceState[] = airport.resources.map(r => ({
    resourceId: r.id, flightId: null, status: 'idle', position: r.base,
  }));
  const stands: SimulationFrame['stands'] = airport.stands.map(s => ({ standId: s.id, occupiedBy: null }));
  const transitions: SimulationFrame['transitions'] = [];

  // Persisted flight order is the tie-breaker for changes on the same tick.
  for (const timing of rotationsAt(airport, plan, time)) {
    const { stand, fuel, tug, phases: times } = timing;
    const { flightId, originalArrival } = stand;
    const phase = phases.filter(key => time >= times[key]).at(-1)!;
    const base = plan.assignments[flightId];
    const assignment = {
      stand: stand.resourceId, fuel: fuel.resourceId, tug: tug.resourceId,
      routeId: stand.resourceId === base.stand ? base.routeId
        : airport.flights.find(f => f.standId === stand.resourceId)!.routeId,
    };
    if (assignment.stand !== base.stand || assignment.fuel !== base.fuel || assignment.tug !== base.tug) {
      effective ??= { ...plan.assignments };
      effective[flightId] = assignment;
    }
    const route = airport.routes.find(r => r.id === assignment.routeId)!;
    flights.push({
      flightId, phase, arrivalTime: iso(times.landing), departureTime: iso(times.takeoff),
      ...(times.landing !== originalArrival || times.takeoff !== originalArrival + starts.takeoff * 1000
        ? { originalArrival } : {}),
      ...aircraftPose(route, phase, timing, time),
    });
    const from = previous?.flights.find(state => state.flightId === flightId)?.phase;
    if (from && from !== phase) transitions.push({ flightId, from, to: phase });

    const occupied = time >= stand.start && time < stand.end;
    if (occupied) stands.find(s => s.standId === assignment.stand)!.occupiedBy = flightId;
    for (const id of [assignment.fuel, assignment.tug]) {
      const index = airport.resources.findIndex(r => r.id === id);
      const state = vehicle(airport.resources[index], route, timing, time);
      if (state) resources[index] = state;
    }
  }
  const framePlan = effective ? { ...plan, assignments: effective, baseAssignments: plan.assignments } : plan;
  return { sequence, modelTime: iso(time), flights, stands, resources, transitions, plan: framePlan };
}
