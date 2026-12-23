import { Container, Graphics, Rectangle, Sprite, WebGLRenderer, type Texture } from 'pixi.js';
import type { Airport, Flight, FlightState, Point, SimulationFrame } from '@aeroflow/shared';
import { airfield, label } from './airfield';
import { mix, positionAt, project, type View } from './geometry';

export interface Feed {
  airport: Airport;
  frame: SimulationFrame;
  previous?: SimulationFrame;
  received: number;
  connectedAt: number;
}

export function parked(state: FlightState) {
  return state.phase === 'servicing' || state.phase === 'boarding';
}

export function flightNumber(flight: Flight, state: FlightState) {
  return ['landing', 'taxiIn', 'servicing'].includes(state.phase) ? flight.inbound : flight.outbound;
}

// Smooth the rotating silhouette once, not the entire WebGL surface on every frame.
function aircraftTexture(renderer: WebGLRenderer) {
  const shape = new Graphics()
    .poly([0, -16, 2, -14, 2.5, -6, 14, 2, 14, 5, 2, 2, 1.5, 10, 6, 13,
      6, 15, 0, 13, -6, 15, -6, 13, -1.5, 10, -2, 2, -14, 5, -14, 2, -2.5, -6, -2, -14])
    .fill(0xffffff).stroke({ width: 1.2, color: 0x081525, join: 'round' });
  const texture = renderer.generateTexture({
    target: shape, frame: new Rectangle(-18, -18, 36, 36), resolution: 2, antialias: true,
  });
  shape.destroy();
  return texture;
}

function aircraft(stage: Container, texture: Texture) {
  const marker = stage.addChild(new Container());
  const halo = marker.addChild(new Graphics())
    .circle(0, 0, 24).fill({ color: 0x36dbff, alpha: 0.16 })
    .circle(0, 0, 20).stroke({ width: 1.5, color: 0x67e6ff });
  const icon = marker.addChild(new Sprite({ texture, anchor: 0.5 }));
  const tag = marker.addChild(new Graphics()).roundRect(-26, -10, 52, 20, 5).fill(0xffffff);
  const callsign = label(marker, '', 0, 0, 12, 0xffffff);
  return { marker, halo, icon, tag, callsign };
}

export async function createRenderer(canvas: HTMLCanvasElement, airport: Airport) {
  const renderer = new WebGLRenderer();
  await renderer.init({
    canvas, background: 0x0d1d2c, resolution: Math.min(devicePixelRatio, 2),
    antialias: false, width: canvas.clientWidth, height: canvas.clientHeight,
  });
  const stage = new Container();
  const ground = stage.addChild(airfield(airport));
  const vehicles = airport.resources.map(() => stage.addChild(new Graphics())
    .roundRect(-5, -3, 10, 6, 1).fill(0xffbf6a).stroke({ color: 0x172437, width: 1 })
    .rect(1, -3, 1, 6).fill(0x714925));
  const texture = aircraftTexture(renderer);
  const planes = airport.flights.map(flight => ({ flight, ...aircraft(stage, texture) }));

  function placeLabels(size: number, view: View) {
    const visible = planes.filter(p => p.marker.visible);
    const placed: Point[] = [];
    const scale = Math.min(1, Math.max(0.78, view.scale * 3.45));
    const width = 52 * scale;
    const height = 20 * scale;
    // Reserve the selected label first. Move other tags up a row when
    // aircraft pass a stand; no label should obscure a selectable plane.
    visible.sort((a, b) => Number(b.halo.visible) - Number(a.halo.visible));
    for (const { marker, halo, tag, callsign } of visible) {
      const { x, y } = marker;
      tag.scale.set(scale);
      callsign.scale.set(scale);
      const gap = size * (halo.visible ? 25 : 19) + height / 2;
      const above = y - gap;
      const rows = [above, above - height - 3, y + gap, y + gap + height + 3];
      const top = rows.find(top => {
        if (top < height / 2 || top > view.height - height / 2) return false;
        const blocked = visible.some(p => Math.abs(x - p.marker.x) < width / 2 + size * 15 &&
          Math.abs(top - p.marker.y) < height / 2 + size * 16);
        const taken = placed.some(p => Math.abs(x - p.x) < width + 2 && Math.abs(top - p.y) < height + 2);
        return !blocked && !taken;
      });
      tag.visible = callsign.visible = top !== undefined;
      if (top === undefined) continue;
      tag.y = callsign.y = top - y;
      placed.push({ x, y: top });
    }
  }

  function draw(view: View, feed: Feed, selected: string, now: number) {
    const { frame, previous, received } = feed;
    const t = Math.max(0, Math.min(1, (now - received) / 1000));
    if (renderer.screen.width !== view.width || renderer.screen.height !== view.height) {
      renderer.resize(view.width, view.height);
    }
    const origin = project(view, { x: 0, y: 0 });
    ground.position.set(origin.x, origin.y);
    ground.scale.set(view.scale);
    frame.resources.forEach((resource, i) => {
      const start = previous?.resources[i]?.position ?? resource.position;
      const p = project(view, mix(start, resource.position, t));
      vehicles[i].position.set(p.x, p.y);
      vehicles[i].scale.set(Math.min(1.7, Math.max(0.65, view.scale * 2.6)));
      vehicles[i].alpha = resource.status === 'idle' ? 0.6 : 1;
    });
    const size = Math.min(1.3, Math.max(0.55, view.scale * 2.75));
    for (const { flight, marker, halo, icon, tag, callsign } of planes) {
      const state = frame.flights.find(f => f.flightId === flight.id)!;
      const routeId = frame.plan?.assignments[flight.id].routeId ?? flight.routeId;
      const route = airport.routes.find(r => r.id === routeId)!;
      const sameRoute = (previous?.plan?.assignments[flight.id].routeId ?? flight.routeId) === routeId;
      const last = sameRoute ? previous?.flights.find(f => f.flightId === flight.id) : undefined;
      const point = positionAt(last, state, route, t);
      marker.visible = !!point;
      if (!point) continue;
      const p = project(view, point);
      marker.position.set(p.x, p.y);
      const active = flight.id === selected;
      const color = parked(state) ? 0xc3b7ff : 0x68e8ff;
      const heading = state.heading!;
      const turn = ((heading - (last?.heading ?? heading) + 540) % 360) - 180;
      icon.angle = heading - (1 - t) * turn;
      icon.scale.set(size);
      icon.tint = active ? 0xffffff : color;
      halo.visible = active;
      halo.scale.set(size);
      tag.tint = active ? 0x65e3ff : 0x091524;
      const ink = active ? 0x081725 : color;
      if (callsign.style.fill !== ink) callsign.style.fill = ink;
      callsign.text = flightNumber(flight, state);
    }
    placeLabels(size, view);
    renderer.render(stage);
  }

  function pick(point: Point) {
    let nearest = 22;
    let hit: string | undefined;
    for (const { flight, marker, tag } of planes) {
      if (!marker.visible) continue;
      const dx = Math.abs(marker.x - point.x);
      const dy = point.y - marker.y;
      const onLabel = tag.visible && dx <= tag.width / 2 && Math.abs(dy - tag.y) <= tag.height / 2;
      const distance = onLabel ? 0 : Math.hypot(dx, dy);
      if (distance < nearest) {
        hit = flight.id;
        nearest = distance;
      }
    }
    return hit;
  }

  return {
    draw, pick,
    destroy() {
      stage.destroy({ children: true, context: true });
      texture.destroy(true);
      renderer.destroy();
    },
  };
}
