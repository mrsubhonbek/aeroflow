import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { Fuel, SquareParking, Truck } from 'lucide-react';
import type { Booking, Lane, Schedule } from '@aeroflow/shared';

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
  move: (booking: Booking, target: string, version: number) => void;
  saving: boolean;
  connected: boolean;
  blocker?: string;
}

function laneAt(event: PointerEvent) {
  return document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-lane]')?.dataset.lane;
}

const clock = (ms: number) => new Date(ms).toISOString().slice(11, 19);

export function Timeline({ schedule: latest, modelTime, selected, choose, move, saving, connected, blocker }: Props) {
  const [drag, setDrag] = useState<{
    schedule: Schedule; bookingId: string; pointer: number; y: number; delta: number; target?: string;
  }>();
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
  const { kind } = active;
  const cards = day.bookings.filter(b => b.kind === kind);
  const row = schedule.rows.find(r => r.flightId === active.flightId)!;
  const Icon = lanes.find(l => l.kind === kind)!.icon;
  const percent = (ms: number) => `${100 * ms / (day.end - day.start)}%`;
  const range = (b: Booking) => `${clock(b.start)}${b.start < day.start ? ' (−1d)' : ''} – ${clock(b.end)}${b.end >= day.end ? ' (+1d)' : ''}`;
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!connected) setDrag(undefined);
  }, [connected]);

  // Centre on entry from Schedule and when switching resource types. A click
  // on a visible card must not pull the horizontal viewport back to "now".
  useLayoutEffect(() => {
    if (active.id !== selected) choose(active);
    const pane = scroller.current!;
    const bar = pane.querySelector<HTMLElement>('[aria-pressed=true]')!;
    const width = pane.clientWidth - pane.querySelector<HTMLElement>('.lane-name')!.offsetWidth;
    pane.scrollLeft = bar.offsetLeft + (bar.offsetWidth - width) / 2;
  }, [kind]);

  useLayoutEffect(() => {
    const pane = scroller.current!;
    const bar = pane.querySelector<HTMLElement>('[aria-pressed=true]')!;
    const top = pane.querySelector('.gantt-axis')!.getBoundingClientRect().bottom;
    const bottom = pane.getBoundingClientRect().top + pane.clientHeight;
    const rect = bar.getBoundingClientRect();
    if (rect.top < top) pane.scrollTop += rect.top - top - 8;
    if (rect.bottom > bottom) pane.scrollTop += rect.bottom - bottom + 8;
  }, [active.id, active.resourceId]);

  function switchLane(lane: Lane) {
    const matches = day.bookings.filter(b => b.kind === lane && b.flightId === active.flightId);
    // At midnight a related operation can be entirely outside the visible day.
    const distance = (b: Booking) => Math.abs(b.originalArrival - active.originalArrival);
    choose(matches.reduce((nearest, b) => distance(b) < distance(nearest) ? b : nearest));
  }

  return (
    <section className="planning-panel timeline" aria-label="Resource assignments">
      <div className="row gantt-head">
        <div className="lane-picker">
          {lanes.map(lane => (
            <button key={lane.kind} disabled={saving} aria-pressed={kind === lane.kind}
              onClick={() => switchLane(lane.kind)}><lane.icon />{lane.name}</button>
          ))}
        </div>
        <p>{!connected ? 'Editing paused until reconnected.' : saving ? 'Saving assignment…'
          : 'Drag between rows to reassign one booking.'}</p>
      </div>
      <div className="gantt-scroll" ref={scroller} tabIndex={0} role="region" aria-label="Daily bookings">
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
            <div key={id} data-lane={id} className={`lane ${drag?.target === id ? 'drop-target' : ''}`}>
              <div className="lane-name"><Icon />{id}</div>
              <div className="lane-track">
                {cards.filter(b => b.resourceId === id).map(b => {
                  const index = schedule.rows.findIndex(r => r.flightId === b.flightId);
                  const flight = schedule.rows[index];
                  const label = `${flight.inbound} / ${flight.outbound} on ${id} · ${range(b)} UTC`;
                  const dragging = drag?.bookingId === b.id && Math.abs(drag.delta) > 3;
                  const editable = connected && !saving && b.end > now;
                  const start = Math.max(day.start, b.start);
                  const end = Math.min(day.end, b.end);
                  return (
                    <button key={b.id} data-booking={b.id} aria-label={label} title={label} aria-pressed={active.id === b.id}
                      className={`reservation hue-${index % 4}${b.id === blocker ? ' blocking' : ''}${dragging ? ' dragging' : ''}`}
                      data-editable={editable} data-before={b.start < day.start} data-after={b.end > day.end}
                      style={{
                        left: percent(start - day.start), width: percent(end - start),
                        transform: dragging ? `translateY(${drag.delta}px)` : undefined,
                      }}
                      onClick={() => choose(b)}
                      onPointerDown={event => {
                        if (!editable || !event.isPrimary || event.button !== 0) return;
                        event.currentTarget.setPointerCapture(event.pointerId);
                        setDrag({ schedule, bookingId: b.id, pointer: event.pointerId, y: event.clientY, delta: 0 });
                      }}
                      onPointerMove={event => {
                        if (drag?.pointer !== event.pointerId) return;
                        setDrag({ ...drag, delta: event.clientY - drag.y, target: laneAt(event) });
                      }}
                      onPointerUp={event => {
                        if (drag?.pointer !== event.pointerId) return;
                        const destination = laneAt(event);
                        setDrag(undefined);
                        if (destination && Math.abs(event.clientY - drag.y) > 3) {
                          choose(b);
                          move(b, destination, schedule.version);
                        }
                      }}
                      onPointerCancel={() => setDrag(undefined)}>
                      <b>{kind === 'tug' ? flight.outbound : flight.inbound}</b>
                      <span>{flight.origin} · {flight.destination}</span>
                      <small>{clock(b.start)} – {clock(b.end)}</small>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </div>
      <div className="row gantt-foot">
        <strong>{row.inbound} / {row.outbound}</strong>
        <span>{range(active)} UTC</span>
        <span className={active.start <= now && active.end > now ? 'good' : ''}>
          {active.end <= now ? 'Completed' : active.start <= now ? 'Active' : 'Upcoming'}
        </span>
        <label>Assigned to
          <select value={active.resourceId} disabled={saving || !connected || active.end <= now}
            onChange={event => move(active, event.target.value, schedule.version)}>
            {schedule.lanes[kind].map(id => <option key={id}>{id}</option>)}
          </select>
        </label>
      </div>
    </section>
  );
}
