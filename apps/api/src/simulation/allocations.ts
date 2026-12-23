import type {
  Airport, FlightState, Lane, Move, MoveResult, Plan, Schedule, SimulationFrame, Slot,
} from '@aeroflow/shared';

// Seconds relative to landing. Both the engine and Gantt use these boundaries.
export const starts = {
  landing: 0, taxiIn: 120, servicing: 480, boarding: 1440,
  pushback: 2280, taxiOut: 2400, takeoff: 2880, airborne: 3000,
};
export const travel = 60;

// Base occupancy in seconds from landing, including vehicle travel both ways.
export const occupancy = {
  stand: { start: starts.servicing, end: starts.taxiOut },
  fuel: { start: starts.servicing - travel, end: starts.boarding + travel },
  tug: { start: starts.pushback - travel, end: starts.taxiOut + travel },
};

export function initialPlan(airport: Airport): Plan {
  const assignments: Plan['assignments'] = {};
  for (const flight of airport.flights) {
    const home = airport.resources.filter(r => r.standId === flight.standId);
    assignments[flight.id] = {
      stand: flight.standId, routeId: flight.routeId,
      fuel: home.find(r => r.kind === 'fuel-truck')!.id,
      tug: home.find(r => r.kind === 'tug')!.id,
    };
  }
  return { version: 0, assignments };
}

export function scheduleFor(airport: Airport, frame: SimulationFrame, plan: Plan): Schedule {
  const { cycleSeconds } = airport;
  // The recurring slots and forecast use the original anchor. A shifted
  // landing belongs to that same booking, not a new series of rotations.
  const anchor = (state: FlightState) => state.originalArrival ?? Date.parse(state.arrivalTime);
  const firstArrival = Math.min(...frame.flights.map(anchor));
  const axis = (delay: number) => Math.floor((firstArrival + delay * 1000) / 600000) * 600000;
  const windows = {
    stand: axis(occupancy.stand.start), fuel: axis(occupancy.fuel.start), tug: axis(occupancy.tug.start),
  };
  const rows = airport.flights.map(f => {
    const state = frame.flights.find(s => s.flightId === f.id)!;
    const arrival = anchor(state);
    const slot = (kind: Lane): Slot => ({
      start: (arrival - windows[kind]) / 1000 + occupancy[kind].start,
      duration: occupancy[kind].end - occupancy[kind].start,
    });
    return {
      flightId: f.id,
      arrivalTime: state.originalArrival === undefined ? state.arrivalTime : new Date(arrival).toISOString(),
      departureTime: state.originalArrival === undefined ? state.departureTime : new Date(arrival + starts.takeoff * 1000).toISOString(),
      aircraftId: f.aircraftId, inbound: f.inbound, outbound: f.outbound,
      origin: f.origin, destination: f.destination, assignment: plan.assignments[f.id],
      slots: { stand: slot('stand'), fuel: slot('fuel'), tug: slot('tug') },
    };
  });
  return {
    version: plan.version, cycleSeconds, windows, rows,
    lanes: {
      stand: airport.stands.map(s => s.id),
      fuel: airport.resources.filter(r => r.kind === 'fuel-truck').map(r => r.id),
      tug: airport.resources.filter(r => r.kind === 'tug').map(r => r.id),
    },
  };
}

export function overlap(a: Slot, b: Slot, cycle: number) {
  // Include adjacent copies: e.g. 75–85 overlaps 03–08 on an 80-minute cycle.
  for (const shift of [-cycle, 0, cycle]) {
    const start = Math.max(a.start, b.start + shift);
    const end = Math.min(a.start + a.duration, b.start + shift + b.duration);
    if (start < end) return { start, end };
  }
}

export function validMove(input: unknown, schedule: Schedule): input is Move {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length !== 4) return false;
  const { flightId, kind, target, version } = input as Move;
  return Number.isSafeInteger(version) && version >= 0
    && (kind === 'stand' || kind === 'fuel' || kind === 'tug')
    && schedule.lanes[kind].includes(target)
    && schedule.rows.some(row => row.flightId === flightId);
}

export const staleVersion = {
  code: 'stale', message: 'The schedule changed. Latest assignments loaded. Check the new plan and try again.',
} as const;

export function conflictFor(schedule: Schedule, move: Move): MoveResult['conflict'] {
  if (move.version !== schedule.version) return staleVersion;
  const { flightId, kind, target } = move;
  const row = schedule.rows.find(r => r.flightId === flightId)!;
  for (const other of schedule.rows) {
    if (other.flightId === flightId || other.assignment[kind] !== target) continue;
    const busy = overlap(row.slots[kind], other.slots[kind], schedule.cycleSeconds);
    if (!busy) continue;
    const number = kind === 'tug' ? 'outbound' : 'inbound';
    const clock = (s: number) => new Date(schedule.windows[kind] + s * 1000).toISOString().slice(11, 16);
    return {
      code: 'overlap', blockingFlightId: other.flightId,
      message: `${target} is reserved for ${other[number]}. Overlap: ${clock(busy.start)}–${clock(busy.end)} UTC. Drag ${row[number]} to another row.`,
    };
  }
}

export function applyMove(airport: Airport, plan: Plan, { flightId, kind, target }: Move): Plan {
  const assignment = { ...plan.assignments[flightId], [kind]: target };
  if (kind === 'stand') {
    // The original geometry maps each stand to its own taxi and pushback path.
    assignment.routeId = airport.flights.find(f => f.standId === target)!.routeId;
  }
  return {
    ...plan,
    version: plan.version + 1,
    assignments: { ...plan.assignments, [flightId]: assignment },
  };
}
