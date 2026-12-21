import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { Clock3, Maximize, Minus, Navigation2, Plane, PlaneLanding, PlaneTakeoff, Plus } from 'lucide-react';
import type { Phase, Point, SimulationEvent } from '@aeroflow/shared';
import { fit, pan, project, zoomAt, type View } from './geometry';
import { createRenderer, flightNumber, parked, type Feed } from './renderer';
import './map.css';

const phases: Record<Phase, string> = {
  landing: 'Landing', taxiIn: 'Taxi in', servicing: 'Servicing', boarding: 'Boarding',
  pushback: 'Pushback', taxiOut: 'Taxi out', takeoff: 'Takeoff', airborne: 'Airborne',
};

function useSimulation() {
  const [feed, setFeed] = useState<Feed>();
  const [live, setLive] = useState(false);
  useEffect(() => {
    let socket: WebSocket;
    let retry: number;
    let stale: number;
    function connect() {
      socket = new WebSocket('/ws/simulation');
      socket.onmessage = ({ data }) => {
        const frame: SimulationEvent = JSON.parse(data);
        const received = performance.now();
        setFeed(last => {
          if (frame.type === 'snapshot') return { airport: frame.airport, frame, received, connectedAt: received };
          if (!last || frame.sequence <= last.frame.sequence) return last;
          return { ...last, frame, previous: last.frame, received };
        });
        setLive(true);
        clearTimeout(stale);
        stale = window.setTimeout(() => setLive(false), 3500);
      };
      socket.onclose = () => {
        setLive(false);
        retry = window.setTimeout(connect, 2000);
      };
    }
    connect();
    return () => {
      clearTimeout(retry);
      clearTimeout(stale);
      socket.onclose = socket.onmessage = null;
      socket.close();
    };
  }, []);
  return { feed, live };
}

interface MapProps {
  feed: Feed;
  selected: string;
  select: (id: string) => void;
  focus?: Point;
}

function MapCanvas({ feed, selected, select, focus }: MapProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [view, setView] = useState<View>();
  const [scene, setScene] = useState<Awaited<ReturnType<typeof createRenderer>>>();
  const [error, setError] = useState(false);
  const pointers = useRef(new Map<number, Point>());
  const tap = useRef<Point | null>(null);
  const { airport } = feed;

  useEffect(() => {
    const node = canvas.current!;
    let disposed = false;
    const ready = createRenderer(node, airport);
    ready.then(renderer => {
      if (!disposed) setScene(renderer);
    }).catch(() => setError(true));
    const observer = new ResizeObserver(() => {
      setView(fit(airport, node.clientWidth, node.clientHeight));
    });
    observer.observe(node);
    function wheel(event: WheelEvent) {
      event.preventDefault();
      const anchor = { x: event.offsetX, y: event.offsetY };
      setView(v => v && zoomAt(v, Math.exp(-event.deltaY * 0.002), anchor));
    }
    node.addEventListener('wheel', wheel, { passive: false });
    return () => {
      disposed = true;
      observer.disconnect();
      node.removeEventListener('wheel', wheel);
      ready.then(renderer => renderer.destroy(), () => {});
    };
  }, [airport]);

  useEffect(() => {
    if (!focus) return;
    setView(v => {
      if (!v) return v;
      const { x, y } = project(v, focus);
      return x < 24 || x > v.width - 24 || y < 40 || y > v.height - 24
        ? { ...v, center: focus } : v;
    });
  }, [focus]);

  useEffect(() => {
    if (!scene || !view) return;
    let id: number;
    const draw = (now: number) => {
      scene.draw(view, feed, selected, now);
      if (now < feed.received + 1000) id = requestAnimationFrame(draw);
    };
    id = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(id);
  }, [scene, view, feed, selected]);

  function point(e: PointerEvent<HTMLCanvasElement>) {
    return { x: e.nativeEvent.offsetX, y: e.nativeEvent.offsetY };
  }
  function down(e: PointerEvent<HTMLCanvasElement>) {
    e.currentTarget.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, point(e));
    tap.current = pointers.current.size === 1 ? point(e) : null;
  }
  function move(e: PointerEvent<HTMLCanvasElement>) {
    const p = point(e);
    const last = pointers.current.get(e.pointerId);
    if (!last) {
      e.currentTarget.style.cursor = scene?.pick(p) ? 'pointer' : 'grab';
      return;
    }
    if (tap.current && Math.hypot(p.x - tap.current.x, p.y - tap.current.y) < 4) return;
    tap.current = null;
    e.currentTarget.style.cursor = 'grabbing';
    pointers.current.set(e.pointerId, p);
    const other = [...pointers.current.values()].find(value => value !== p);
    if (other) {
      const distance = (a: Point) => Math.hypot(a.x - other.x, a.y - other.y);
      const factor = distance(p) / Math.max(1, distance(last));
      setView(v => v && zoomAt(v, factor, other));
    } else {
      setView(v => v && pan(v, p.x - last.x, p.y - last.y));
    }
  }
  function up(e: PointerEvent<HTMLCanvasElement>) {
    if (tap.current && e.type === 'pointerup') {
      const hit = scene?.pick(point(e));
      if (hit) select(hit);
    }
    tap.current = null;
    pointers.current.delete(e.pointerId);
    e.currentTarget.style.cursor = 'grab';
  }

  const meters = view && view.scale > 0.75 ? 50 : 200;
  return (
    <div className="map-panel">
      <div className="map-area">
        <canvas ref={canvas} aria-label="Airport surface map" onPointerDown={down} onPointerMove={move}
          onPointerUp={up} onPointerCancel={up} />
        {error && <div className="map-message" role="alert">WebGL unavailable. Enable hardware acceleration to view the map.</div>}
        {scene && view && <>
          <div className="compass">N<Navigation2 size={16} fill="currentColor" /></div>
          <div className="map-scale" style={{ width: meters * view.scale }}>{meters} m</div>
          <div className="map-tools">
            <button aria-label="Zoom in" disabled={view.zoom >= 7} onClick={() => setView(zoomAt(view, 1.25))}><Plus /></button>
            <button aria-label="Zoom out" disabled={view.zoom <= 1} onClick={() => setView(zoomAt(view, 0.8))}><Minus /></button>
            <button aria-label="Fit airport" onClick={() => setView(fit(airport, view.width, view.height))}><Maximize /></button>
          </div>
        </>}
      </div>
      <div className="map-key">
        <span>In motion</span><span>At stand</span><span>Ground vehicles</span>
        {view && <strong aria-label="Zoom level">{Math.round(view.zoom * 100)}%</strong>}
      </div>
    </div>
  );
}

export function Surface({ feed }: { feed: Feed }) {
  const [choice, setChoice] = useState('');
  const [focus, setFocus] = useState<Point>();
  const { frame, airport } = feed;
  const surface = frame.flights.filter(f => f.position);
  const selected = surface.find(f => f.flightId === choice) ?? surface[0];
  const flight = airport.flights.find(f => f.id === selected.flightId)!;
  const aircraft = airport.aircraft.find(a => a.id === flight.aircraftId)!;
  const position = selected.position!;
  return (
    <>
      <MapCanvas key={feed.connectedAt} feed={feed} selected={flight.id} select={setChoice} focus={focus} />
      <section className="flight-panel" aria-label="Flight details">
        <div className="flight-picker">
          <h2>On the ground <small>{surface.length}</small></h2>
          <div>
            {surface.map(state => {
              const f = airport.flights.find(f => f.id === state.flightId)!;
              return (
                <button key={f.id} onClick={() => {
                  setChoice(f.id);
                  setFocus(state.position!);
                }} aria-pressed={f.id === flight.id}>
                  <Plane size={15} className={parked(state) ? 'parked' : ''} />
                  {flightNumber(f, state)}
                </button>
              );
            })}
          </div>
        </div>
        <div className="flight-info">
          <div><span>Aircraft</span><strong>{aircraft.id}</strong>{aircraft.model}</div>
          <div><span><PlaneLanding />Arrival</span><strong>{flight.inbound} · {flight.origin}</strong>{selected.arrivalTime.slice(11, 16)} UTC</div>
          <div><span><PlaneTakeoff />Departure</span><strong>{flight.outbound} · {flight.destination}</strong>{selected.departureTime.slice(11, 16)} UTC</div>
          <div><span>Stand</span><strong>{frame.plan?.assignments[flight.id].stand ?? flight.standId}</strong>{phases[selected.phase]}</div>
          <div><span>Position · m</span><strong>{Math.round(position.x)}, {Math.round(position.y)}</strong>HDG {selected.heading}°</div>
        </div>
      </section>
    </>
  );
}

export default function LiveMap() {
  const { feed, live } = useSimulation();
  return (
    <main className="wrap live-map">
      <div className="row map-heading">
        <h1>Live Map</h1>
        <span className={`summary ${live ? 'good' : ''}`} role="status">{live ? 'Live' : feed ? 'Paused' : 'Connecting'}</span>
        {feed && <div className="model-time"><Clock3 size={16} /><span>Model time</span>{feed.frame.modelTime.slice(11, 19)} UTC</div>}
      </div>
      {feed ? <Surface feed={feed} /> : <div className="map-area map-message">Waiting for the airport snapshot…</div>}
    </main>
  );
}
