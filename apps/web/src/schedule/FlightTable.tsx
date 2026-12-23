import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, ChevronRight, PlaneLanding, PlaneTakeoff, Search } from 'lucide-react';
import type { Booking, Lane, Schedule } from '@aeroflow/shared';
import { rotationAt, visibleRange, type Query, type Request, type Result } from './rotations';

const kinds: Lane[] = ['stand', 'fuel', 'tug'];
const initial: Query = { search: '', scope: 'all', sort: 'arrival', descending: false };
const count = new Intl.NumberFormat('en-US');
const date = new Intl.DateTimeFormat('en-GB', {
  day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC',
});
const clock = (ms: number) => new Date(ms).toISOString().slice(11, 16);

export interface TableView {
  query?: Query;
  scroll: number;
}

interface Props {
  schedule: Schedule;
  open: (booking: Booking) => void;
  view: TableView;
}

function WindowedRows({ schedule, open, view, order }: Props & { order: Uint32Array }) {
  const viewport = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ height: 0, row: 68 });
  const previousRow = useRef(size.row);
  const [top, setTop] = useState(view.scroll * size.row);
  useLayoutEffect(() => {
    const pane = viewport.current!;
    const measure = () => {
      const row = pane.clientWidth < 800 ? 136 : 68;
      setSize({ height: pane.clientHeight, row });
    };
    measure();
    pane.scrollTop = view.scroll * size.row;
    const observer = new ResizeObserver(measure);
    observer.observe(pane);
    return () => observer.disconnect();
  }, []);

  // Preserve the first visible rotation when switching between table and cards.
  useLayoutEffect(() => {
    if (previousRow.current === size.row) return;
    const pane = viewport.current!;
    pane.scrollTop = top * size.row / previousRow.current;
    previousRow.current = size.row;
    setTop(pane.scrollTop);
  }, [size.row, top]);

  const { first, end, from, to } = visibleRange(order.length, top, size.height, size.row);
  return (
    <>
      <div role="table" aria-label="Flight assignments" aria-rowcount={order.length + 1}
        className={`flight-table ${size.row === 136 ? 'compact' : ''}`}>
        <div role="row" aria-rowindex={1} className="flight-head">
          <div role="columnheader">Arrival date</div>
          <div role="columnheader"><PlaneLanding />Arrival</div>
          <div role="columnheader"><PlaneTakeoff />Departure</div>
          <div role="columnheader">Aircraft</div>
          <div role="columnheader">Stand</div>
          <div role="columnheader">Fuel truck</div>
          <div role="columnheader">Tug</div>
          <div role="columnheader">Type</div>
        </div>
        <div ref={viewport} className="flight-scroll" role="rowgroup" tabIndex={0}
          aria-label="Scheduled rotations" onScroll={event => {
            const offset = event.currentTarget.scrollTop;
            view.scroll = offset / size.row;
            setTop(offset);
          }}>
          <div style={{ height: order.length * size.row, position: 'relative' }}>
            {Array.from(order.subarray(from, to), (index, i) => {
              const r = rotationAt(schedule, index);
              const live = r.operational;
              const overnight = Math.floor(r.arrival / 86400000) !== Math.floor(r.departure / 86400000);
              return (
                <div role="row" key={index} aria-rowindex={from + i + 2} className="flight-row"
                  style={{ top: (from + i) * size.row, height: size.row }}>
                  <div role="cell">{date.format(r.arrival)}</div>
                  <div role="cell"><strong>{r.inbound}</strong><span>{r.origin} · {clock(r.arrival)}</span></div>
                  <div role="cell"><strong>{r.outbound}</strong><span>{r.destination} · {clock(r.departure)}{overnight && ' +1'}</span></div>
                  <div role="cell">{r.aircraftId}</div>
                  {kinds.map(kind => {
                    const booking = r.bookings?.[kind];
                    return (
                      <div key={kind} role="cell">
                        {booking
                          ? <a href="#timeline" onClick={() => open(booking)} aria-label={`${r.inbound} ${kind}: ${booking.resourceId}`}>
                              {booking.resourceId}<ChevronRight />
                            </a>
                          : r.assignment[kind]}
                      </div>
                    );
                  })}
                  <div role="cell" className={live ? 'operational' : 'forecast'}>{live ? 'Operational' : 'Forecast'}</div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
      <div className="row flight-foot">
        <span>{count.format(first + 1)}–{count.format(end)} of <strong>{count.format(order.length)}</strong></span>
        <span>Forecast rotations are read-only.</span>
      </div>
    </>
  );
}

export function FlightTable({ schedule, open, view }: Props) {
  const [query, setQuery] = useState(view.query ?? initial);
  const [result, setResult] = useState<Result & { queryKey: string }>();
  const [pending, setPending] = useState(true);
  const [failed, setFailed] = useState(false);
  const worker = useRef<Worker | null>(null);
  const latest = useRef(0);
  const indexed = useRef<Schedule | null>(null);

  useEffect(() => {
    const instance = new Worker(new URL('./schedule.worker.ts', import.meta.url), { type: 'module' });
    worker.current = instance;
    indexed.current = null;
    instance.onerror = () => setFailed(true);
    return () => instance.terminate();
  }, []);

  useEffect(() => {
    const id = ++latest.current;
    setPending(true);
    const request: Request = { id, query, schedule: indexed.current === schedule ? undefined : schedule };
    indexed.current = schedule;
    const instance = worker.current!;
    instance.onmessage = ({ data }: MessageEvent<Result>) => {
      if (data.id !== id) return;
      // Only a new user query should reset the viewport, not a remote edit.
      if (view.query !== query) view.scroll = 0;
      view.query = query;
      setResult({ ...data, queryKey: JSON.stringify(query) });
      setPending(false);
    };
    instance.postMessage(request);
  }, [query, schedule]);

  const Direction = query.descending ? ArrowDown : ArrowUp;
  return (
    <section className="planning-panel" aria-label="Flight schedule">
      <div className="flight-tools">
        <label>
          <Search />
          <input type="search" aria-label="Search rotations" placeholder="Search flights, airports, dates…"
            value={query.search} onChange={e => setQuery({ ...query, search: e.target.value })} />
        </label>
        <select aria-label="Rotation type" value={query.scope}
          onChange={e => setQuery({ ...query, scope: e.target.value as Query['scope'] })}>
          <option value="all">All rotations</option>
          <option value="operational">Operational</option>
          <option value="forecast">Forecast</option>
        </select>
        <select aria-label="Sort by" value={query.sort}
          onChange={e => setQuery({ ...query, sort: e.target.value as Query['sort'] })}>
          <option value="arrival">Arrival time</option>
          <option value="inbound">Inbound flight</option>
          <option value="origin">Origin</option>
          <option value="stand">Stand</option>
        </select>
        <button aria-label={query.descending ? 'Sort ascending' : 'Sort descending'}
          onClick={() => setQuery({ ...query, descending: !query.descending })}><Direction /></button>
      </div>
      {failed ? <p className="flight-empty" role="alert">Schedule search unavailable. Reload to try again.</p> :
        <div aria-busy={pending}>
          {!result ? <p className="flight-empty">Preparing rotations…</p> :
            result.order.length
              ? <WindowedRows key={result.queryKey} schedule={schedule} open={open} view={view} order={result.order} />
              : <p className="flight-empty">No matching rotations. Change your search or rotation type.</p>}
        </div>}
    </section>
  );
}
