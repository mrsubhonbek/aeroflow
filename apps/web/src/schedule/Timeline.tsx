import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { Fuel, Lock, MoveVertical, Pencil, SquareParking, Truck } from 'lucide-react';
import type { Booking, BookingEdit, Lane, Schedule, ScheduleRow } from '@aeroflow/shared';
import { previewEdit, zoneAt, type Zone } from './gesture';

const lanes = [
  { kind: 'stand', name: 'Stands', icon: SquareParking },
  { kind: 'fuel', name: 'Fuel trucks', icon: Fuel },
  { kind: 'tug', name: 'Tugs', icon: Truck },
] as const;

interface Props {
  schedule: Schedule;
  modelTime: string;
  selected: string;
  choose: (booking: Booking) => void;
  submit: (booking: Booking, edit: BookingEdit, version: number) => Promise<void>;
  saving: boolean;
  connected: boolean;
  notice: ReactNode;
  blocker?: string;
}

interface Drag {
  schedule: Schedule;
  booking: Booking;
  future: boolean;
  pointer: number;
  zone: Zone;
  track: HTMLElement;
  noticeHeight: number;
  origin: number;
  preview?: { booking: Booking; edit: BookingEdit; offsetY: number };
}

function atPoint(drag: Drag, x: number, y: number, now: number): Drag['preview'] {
  const hit = document.elementFromPoint(x, y);
  const lane = hit?.closest<HTMLElement>('[data-lane]');
  if (!lane) return;
  const { booking, zone, track, origin } = drag;
  const day = drag.schedule.day!;
  const rect = track.getBoundingClientRect();
  // Measure in track coordinates so scrolling during capture counts as motion.
  // The pinned resource column is a resource-only drop target, not a time.
  const pinned = hit?.closest('.lane-name');
  if (pinned && zone !== 'move') return;
  const ticks = pinned ? 0 : (x - rect.left - origin) / (rect.width / day.intervalCount);
  const preview = previewEdit(day, booking, zone, ticks, lane.dataset.lane!, now);
  if (!preview) return;
  const offsetY = zone === 'move' ? lane.querySelector('.lane-track')!.getBoundingClientRect().top - rect.top : 0;
  return { ...preview, offsetY };
}

function zoneFor(event: PointerEvent<HTMLButtonElement>, future: boolean) {
  if (!future) return 'move';
  const rect = event.currentTarget.getBoundingClientRect();
  return zoneAt(event.clientX - rect.left, rect.width);
}

const clock = (ms: number) => new Date(ms).toISOString().slice(11, 19);

export function Timeline({ schedule: latest, modelTime, selected, choose: select, submit, saving, connected, blocker, notice }: Props) {
  const [drag, setDrag] = useState<Drag>();
  const [pending, setPending] = useState<{ version: number; preview: NonNullable<Drag['preview']> }>();
  // A scroll or release can follow pointermove before React renders its preview.
  const cursor = useRef<{ x: number; y: number; preview?: Drag['preview'] }>({ x: 0, y: 0 });
  const [edge, setEdge] = useState<string>();
  const [outside, setOutside] = useState<Lane>();
  const preview = drag?.preview;
  // Clock ticks keep the submitted preview; a newer server plan replaces it immediately.
  const submitted = saving && pending?.version === latest.version ? pending.preview.booking : undefined;
  // Keep the captured card mounted and submit the version seen at pickup.
  const schedule = drag?.schedule ?? latest;
  const day = schedule.day!;
  const now = Date.parse(modelTime);
  const first = schedule.rows[0];
  const active = day.bookings.find(b => b.id === selected)
    ?? day.bookings.find(b => b.kind === 'stand' && b.flightId === first.flightId &&
      b.originalArrival === Date.parse(first.arrivalTime) && b.end > now)
    ?? day.bookings.find(b => b.kind === 'stand' && b.end > now)
    ?? day.bookings[0];
  const kind = outside ?? active.kind;
  const displayed = preview?.booking ?? submitted ?? active;
  // Both preview and pending are relative to the confirmed stand, never to the
  // substituted card. Equipment edits leave the aircraft's times untouched.
  const original = (preview || submitted) && displayed.kind === 'stand'
    ? day.bookings.find(b => b.id === displayed.id) : undefined;
  const cards = day.bookings.filter(b => b.kind === kind).map(b => b.id === submitted?.id ? submitted : b);
  const row = schedule.rows.find(r => r.flightId === displayed.flightId)!;
  const Icon = lanes.find(l => l.kind === kind)!.icon;
  const percent = (ms: number) => `${100 * ms / (day.end - day.start)}%`;
  const offset = (ms: number) => ms < day.start ? '−1d' : ms >= day.end ? '+1d' : '';
  const time = (ms: number) => `${clock(ms)}${offset(ms) ? ` (${offset(ms)})` : ''}`;
  const range = (b: Booking) => `${time(b.start)} – ${time(b.end)} UTC`;
  const flightTime = (ms?: number) => ms === undefined ? 'Time unavailable' : `${time(ms)} UTC`;
  const compactTime = (ms?: number) => ms === undefined ? '—' : <>{clock(ms)}{offset(ms) && <sup>{offset(ms)}</sup>}</>;

  function visitFor(b: Booking, flight: ScheduleRow) {
    const visit = schedule.visitTimes?.[`${b.flightId}:${b.originalArrival}`];
    const base = original?.id === b.id ? original : b;
    const arrival = visit && visit.arrival + (b.start - base.start);
    const departure = visit && visit.departure + (b.end - base.end);
    return {
      arrival, departure,
      inbound: `Arrival ${flight.inbound} from ${flight.origin} ${flightTime(arrival)}`,
      outbound: `Departure ${flight.outbound} to ${flight.destination} ${flightTime(departure)}`,
    };
  }
  const selectedVisit = visitFor(displayed, row);
  const scroller = useRef<HTMLDivElement>(null);
  const noticeSlot = useRef<HTMLDivElement>(null);

  // Never downgrade a captured time + resource change to a resource-only
  // move if the operation starts while the pointer is held.
  useLayoutEffect(() => {
    if (drag && (!connected || now >= drag.booking.end || (drag.future && now >= drag.booking.start))) {
      setDrag(undefined);
    }
  }, [connected, drag, now]);

  useEffect(() => {
    if (drag?.pointer === undefined) return;
    const cancel = () => setDrag(undefined);
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') cancel(); };
    window.addEventListener('keydown', onKey);
    window.addEventListener('blur', cancel);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('blur', cancel);
    };
  }, [drag?.pointer]);

  function updateDrag(x: number, y: number) {
    if (!drag) return;
    const preview = atPoint(drag, x, y, now);
    cursor.current = { x, y, preview };
    setDrag({ ...drag, preview });
  }

  function choose(booking: Booking) {
    setOutside(undefined);
    select(booking);
  }

  // Centre on entry from Schedule and when switching resource types. A click
  // on a visible card must not pull the horizontal viewport back to "now".
  useLayoutEffect(() => {
    if (active.id !== selected) choose(active);
    const pane = scroller.current!;
    const bar = pane.querySelector<HTMLElement>('[aria-pressed=true]');
    const width = pane.clientWidth - pane.querySelector<HTMLElement>('.lane-name')!.offsetWidth;
    const center = bar ? bar.offsetLeft + bar.offsetWidth / 2 :
      (active.start - day.start) / (day.end - day.start) * pane.querySelector<HTMLElement>('.lane-track')!.offsetWidth;
    pane.scrollLeft = center - width / 2;
  }, [kind]);

  useLayoutEffect(() => {
    const pane = scroller.current!;
    const bar = pane.querySelector<HTMLElement>('[aria-pressed=true]');
    if (!bar) return;
    const top = pane.querySelector('.gantt-axis')!.getBoundingClientRect().bottom;
    const bottom = pane.getBoundingClientRect().top + pane.clientHeight;
    const rect = bar.getBoundingClientRect();
    if (rect.top < top) pane.scrollTop += rect.top - top - 8;
    if (rect.bottom > bottom) pane.scrollTop += rect.bottom - bottom + 8;
  }, [active.id, active.resourceId, kind]);

  function switchLane(lane: Lane) {
    const match = day.bookings.find(b => b.kind === lane && b.flightId === active.flightId &&
      b.originalArrival === active.originalArrival);
    if (match) choose(match);
    else setOutside(lane);
  }

  // If there was no notice at pickup, show an incoming one over the disabled
  // toolbar. Keep the original space even if a notice disappears mid-drag.
  const overlay = drag?.noticeHeight === 0;
  return <>
    <div className="timeline-notice" ref={noticeSlot} style={{ height: drag?.noticeHeight }}>{!overlay && notice}</div>
    <section className="planning-panel timeline" aria-label="Resource assignments">
      <div className="row gantt-head">
        <div className="lane-picker">
          {lanes.map(lane => (
            <button key={lane.kind} disabled={saving || !!drag} aria-pressed={kind === lane.kind}
              onClick={() => switchLane(lane.kind)}><lane.icon />{lane.name}</button>
          ))}
        </div>
        <p>{!connected ? 'Editing paused until reconnected.' : saving ? 'Saving booking…'
          : 'Drag to move. Drag either edge to resize.'}</p>
        {overlay && notice}
      </div>
      <div className="gantt-scroll" ref={scroller} tabIndex={0} role="region" aria-label="Daily bookings"
        data-gesture={drag?.zone} onScroll={() => updateDrag(cursor.current.x, cursor.current.y)}>
        <div className={`gantt gantt-${kind}`} style={{ width: `calc(var(--lane-width) + ${day.intervalCount} * var(--tick))` }}>
          <div className="gantt-axis">
            <strong>Resource<small>UTC</small></strong>
            <div className="time-scale">
              {Array.from({ length: 24 }, (_, hour) => (
                <div className="hour" key={hour}>
                  <b>{String(hour).padStart(2, '0')}:00</b>
                  {Array.from({ length: day.intervalCount / 24 }, (_, minute) => {
                    const time = clock(day.start + hour * 3600000 + minute * day.stepMs).slice(0, 5);
                    return <span key={minute} title={time} aria-label={time}>{time.slice(3)}</span>;
                  })}
                </div>
              ))}
              <b className="day-end">24:00</b>
            </div>
          </div>
          {schedule.lanes[kind].map(id => (
            <div key={id} data-lane={id} className={`lane ${preview?.booking.resourceId === id ? 'drop-target' : ''}`}>
              <div className="lane-name"><Icon />{id}</div>
              <div className="lane-track">
                {cards.filter(b => b.resourceId === id).map(b => {
                  const index = schedule.rows.findIndex(r => r.flightId === b.flightId);
                  const flight = schedule.rows[index];
                  const dragging = preview?.booking.id === b.id;
                  const shown = dragging ? preview.booking : b;
                  const editable = connected && !saving && b.end > now;
                  const future = editable && b.start > now;
                  const StatusIcon = !editable ? Lock : future ? Pencil : MoveVertical;
                  const status = !connected ? 'Editing paused until reconnected' : saving ? 'Saving booking…'
                    : !editable ? 'Completed — Read-only' : future ? 'Upcoming — Move or resize' : 'Active — Change resource only';
                  const visit = visitFor(shown, flight);
                  const label = `${visit.inbound} · ${visit.outbound} · ` +
                    `Booking ${flight.inbound} / ${flight.outbound} on ${shown.resourceId} · ${range(shown)} · ${status}`;
                  const start = Math.max(day.start, shown.start);
                  const end = Math.min(day.end, shown.end);
                  return (
                    <button key={b.id} data-booking={b.id} aria-label={label} title={label} aria-pressed={displayed.id === b.id}
                      className={`reservation hue-${index % 4}${b.id === blocker ? ' blocking' : ''}${dragging ? ' dragging' : ''}`}
                      data-editable={editable} data-edge={future && edge === b.id}
                      data-before={shown.start < day.start} data-after={shown.end > day.end}
                      style={{
                        left: percent(start - day.start), width: percent(end - start),
                        transform: dragging ? `translateY(${preview.offsetY}px)` : undefined,
                        zIndex: b === submitted ? 1 : undefined,
                      }}
                      onClick={() => { if (!submitted) choose(b); }}
                      onPointerDown={event => {
                        if (!editable || drag || !event.isPrimary || event.button !== 0) return;
                        const track = event.currentTarget.parentElement!;
                        event.currentTarget.setPointerCapture(event.pointerId);
                        cursor.current = { x: event.clientX, y: event.clientY };
                        setDrag({
                          schedule, booking: b, future, pointer: event.pointerId, zone: zoneFor(event, future), track,
                          noticeHeight: noticeSlot.current!.getBoundingClientRect().height,
                          origin: event.clientX - track.getBoundingClientRect().left,
                        });
                      }}
                      onPointerMove={event => {
                        if (!drag) setEdge(zoneFor(event, future) === 'move' ? undefined : b.id);
                        else if (drag.pointer === event.pointerId) updateDrag(event.clientX, event.clientY);
                      }}
                      onPointerLeave={() => setEdge(undefined)}
                      onPointerUp={event => {
                        if (drag?.pointer !== event.pointerId) return;
                        // Release can invalidate a preview, but must never invent a different edit.
                        const drop = cursor.current.preview;
                        setDrag(undefined);
                        if (drop && atPoint(drag, event.clientX, event.clientY, now)) {
                          choose(drag.booking);
                          const version = drag.schedule.version;
                          setPending({ version, preview: drop });
                          submit(drag.booking, drop.edit, version).finally(() => setPending(undefined));
                        }
                      }}
                      onPointerCancel={() => setDrag(undefined)}
                      onLostPointerCapture={event => { if (event.pointerId === drag?.pointer) setDrag(undefined); }}>
                      <span className="booking-status" aria-hidden="true"><StatusIcon /></span>
                      <span className="booking-flights">
                        <span>
                          <small>ARR</small> <b>{flight.inbound}</b> <span>{flight.origin}</span>
                          <span className="leg-time">{compactTime(visit.arrival)}</span>
                        </span>
                        <span>
                          <small>DEP</small> <b>{flight.outbound}</b> <span>{flight.destination}</span>
                          <span className="leg-time">{compactTime(visit.departure)}</span>
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </div>
      {outside && !preview ? <div className="row gantt-foot">
        <strong>{row.inbound} / {row.outbound}</strong>
        <span>This operation is outside the displayed UTC day. Select a booking.</span>
      </div> : <div className="row gantt-foot">
        <div className="visit-info">
          <div>{selectedVisit.inbound}</div>
          <div>{selectedVisit.outbound}</div>
        </div>
        <span className="booking-range">Booking <strong>{range(displayed)}</strong></span>
        <span>
          Status <strong className={preview ? 'preview' : active.start <= now && active.end > now ? 'good' : ''}>
            {preview ? 'Preview' : saving ? 'Saving…' : active.end <= now ? 'Completed' : active.start <= now ? 'Active' : 'Upcoming'}
          </strong>
        </span>
        <label>Assigned to
          <select value={displayed.resourceId} disabled={saving || !!drag || !connected || active.end <= now}
            onChange={event => submit(active, { type: 'move', steps: 0, resourceId: event.target.value }, schedule.version)}>
            {schedule.lanes[kind].map(id => <option key={id}>{id}</option>)}
          </select>
        </label>
      </div>}
    </section>
  </>;
}
