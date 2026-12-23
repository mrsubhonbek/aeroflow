import type { Airport, FlightState, Point, ResourceState, Route, SimulationFrame } from '@aeroflow/shared';

export function fit(airport: Pick<Airport, 'routes'>, width: number, height: number) {
  const points = airport.routes.flatMap(r => [...r.landing, ...r.taxiIn, ...r.taxiOut, ...r.takeoff]);
  const xs = points.map(p => p.x);
  const ys = points.map(p => p.y);
  const left = Math.min(...xs);
  const top = Math.min(...ys);
  const right = Math.max(...xs);
  const bottom = Math.max(...ys);
  const center = { x: (left + right) / 2, y: (top + bottom) / 2 };
  const scale = Math.min(width / (right - left + 340), (height - 110) / (bottom - top));
  return { left, top, right, bottom, width, height, center, scale, zoom: 1 };
}

export type View = ReturnType<typeof fit>;

export function project(view: View, point: Point): Point {
  return {
    x: view.width / 2 + (point.x - view.center.x) * view.scale,
    y: view.height / 2 + (point.y - view.center.y) * view.scale,
  };
}

export function pan(view: View, dx: number, dy: number): View {
  return {
    ...view,
    center: {
      x: Math.max(view.left, Math.min(view.right, view.center.x - dx / view.scale)),
      y: Math.max(view.top, Math.min(view.bottom, view.center.y - dy / view.scale)),
    },
  };
}

export function zoomAt(view: View, factor: number, anchor?: Point): View {
  const zoom = Math.max(1, Math.min(7, view.zoom * factor));
  const ratio = zoom / view.zoom;
  const next = { ...view, zoom, scale: view.scale * ratio };
  if (!anchor) return next;
  return pan(next, (anchor.x - view.width / 2) * (1 - ratio), (anchor.y - view.height / 2) * (1 - ratio));
}

export function mix(a: Point, b: Point, t: number): Point {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

// A flight ID and even a route can be reused on consecutive ticks. Only
// interpolate samples from one uninterrupted visit on the same path.
export function priorSample(previous: SimulationFrame | undefined, frame: SimulationFrame, id: string) {
  if (!previous || previous.sequence + 1 !== frame.sequence ||
      previous.plan?.assignments[id]?.routeId !== frame.plan?.assignments[id]?.routeId) return;
  const from = previous.flights.find(f => f.flightId === id);
  const to = frame.flights.find(f => f.flightId === id);
  if (from && to && (from.originalArrival ?? Date.parse(from.arrivalTime)) ===
    (to.originalArrival ?? Date.parse(to.arrivalTime))) return from;
}

export function vehiclePosition(previous: SimulationFrame | undefined, frame: SimulationFrame, unit: ResourceState, t: number) {
  const from = previous?.resources.find(r => r.resourceId === unit.resourceId);
  if (!unit.flightId || from?.flightId !== unit.flightId || !priorSample(previous, frame, unit.flightId)) {
    return unit.position;
  }
  return mix(from.position, unit.position, t);
}

// Interpolate only between authoritative positions. At a taxiway corner the
// two adjacent samples can be on different legs; do not cut across the grass.
export function positionAt(from: FlightState | undefined, to: FlightState, route: Route, t: number) {
  const a = from?.position;
  const b = to.position;
  if (!from || !a || !b || t >= 1) return b;
  if (t <= 0) return a;
  const phase = from.phase;
  if ((phase === 'taxiIn' || phase === 'taxiOut') && phase === to.phase && from.heading !== to.heading) {
    const corner = route[phase].find(p => (p.x === a.x && p.y === b.y) || (p.x === b.x && p.y === a.y));
    if (corner) {
      const before = Math.hypot(a.x - corner.x, a.y - corner.y);
      const after = Math.hypot(b.x - corner.x, b.y - corner.y);
      const split = before / (before + after);
      return t < split ? mix(a, corner, t / split) : mix(corner, b, (t - split) / (1 - split));
    }
  }
  return mix(a, b, t);
}
