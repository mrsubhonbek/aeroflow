import type { Plan } from './schedule';

// Local airfield coordinates in metres, east (+x) and south (+y).
export interface Point {
  x: number;
  y: number;
}

export interface Flight {
  id: string;
  inbound: string;
  outbound: string;
  origin: string;
  destination: string;
  aircraftId: string;
  standId: string;
  routeId: string;
  arrivalOffsetSeconds: number;
}

export interface Route {
  id: string;
  landing: Point[];
  taxiIn: Point[];
  pushback: Point[];
  taxiOut: Point[];
  takeoff: Point[];
}

export interface Resource {
  id: string;
  kind: 'fuel-truck' | 'tug';
  standId: string;
  base: Point;
}

export interface Airport {
  startTime: string;
  stepSeconds: number;
  cycleSeconds: number;
  aircraft: { id: string; model: string }[];
  stands: { id: string; position: Point }[];
  routes: Route[];
  resources: Resource[];
  flights: Flight[];
}

export type Phase = 'landing' | 'taxiIn' | 'servicing' | 'boarding'
  | 'pushback' | 'taxiOut' | 'takeoff' | 'airborne';

export interface FlightState {
  flightId: string;
  // Booking identity (UTC ms) when the executed times differ from the cycle.
  originalArrival?: number;
  arrivalTime: string;
  departureTime: string;
  phase: Phase;
  position: Point | null;
  heading: number | null;
}

export interface ResourceState {
  resourceId: string;
  flightId: string | null;
  status: 'idle' | 'approaching' | 'working' | 'returning';
  position: Point;
}

export interface SimulationFrame {
  // Absent on frames persisted before allocation editing was introduced.
  // assignments describes the visits in this frame, not future repetitions.
  plan?: Plan & { baseAssignments?: Plan['assignments'] };
  sequence: number;
  modelTime: string;
  flights: FlightState[];
  resources: ResourceState[];
  stands: { standId: string; occupiedBy: string | null }[];
  transitions: { flightId: string; from: Phase; to: Phase }[];
}

export type SimulationEvent =
  | (SimulationFrame & { type: 'snapshot'; airport: Airport })
  | (SimulationFrame & { type: 'tick' });
