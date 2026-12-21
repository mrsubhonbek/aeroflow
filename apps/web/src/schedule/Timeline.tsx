import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { Fuel, GripVertical, SquareParking, Truck } from 'lucide-react';
import type { Lane, Schedule, ScheduleRow, Slot } from '@aeroflow/shared';

const lanes = [
  { kind: 'stand', name: 'Stands', icon: SquareParking },
  { kind: 'fuel', name: 'Fuel trucks', icon: Fuel },
  { kind: 'tug', name: 'Tugs', icon: Truck },
] as const;

interface Props {
  schedule: Schedule;
  kind: Lane;
  selected: string;
  choose: (row: ScheduleRow, kind: Lane) => void;
  move: (row: ScheduleRow, target: string, version: number) => void;
  saving: boolean;
  connected: boolean;
  blocker?: string;
}

// Show both ends of a reservation that crosses the repeating cycle boundary.
function segments(slot: Slot, cycle: number) {
  const first = Math.min(slot.duration, cycle - slot.start);
  const parts = [{ start: slot.start, duration: first }];
  if (first < slot.duration) parts.push({ start: 0, duration: slot.duration - first });
  return parts.sort((a, b) => b.duration - a.duration);
}

function laneAt(event: PointerEvent) {
  return document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-lane]')?.dataset.lane;
}

export function Timeline({ schedule: latest, selected, kind, choose, move, saving, connected, blocker }: Props) {
  const [drag, setDrag] = useState<{
    schedule: Schedule; flightId: string; pointer: number; y: number; delta: number; target?: string;
  }>();
  // Keep the captured bar mounted and submit the version the dispatcher saw at pickup.
  const schedule = drag?.schedule ?? latest;
  useEffect(() => {
    if (!connected) setDrag(undefined);
  }, [connected]);
  const scroller = useRef<HTMLDivElement>(null);
  const row = schedule.rows.find(r => r.flightId === selected) ?? schedule.rows[0];
  const cycle = schedule.cycleSeconds;
  const clock = (seconds: number) => new Date(schedule.windows[kind] + seconds * 1000).toISOString().slice(11, 16);
  const percent = (seconds: number) => `${100 * seconds / cycle}%`;
  const slot = row.slots[kind];
  const Icon = lanes.find(l => l.kind === kind)!.icon;

  useEffect(() => {
    const pane = scroller.current!;
    const bar = pane.querySelector<HTMLElement>('[aria-pressed=true]');
    if (bar && pane.scrollWidth > pane.clientWidth) {
      const laneWidth = pane.querySelector<HTMLElement>('.lane-name')!.offsetWidth;
      pane.scrollLeft = bar.offsetLeft + bar.offsetWidth / 2 - (pane.clientWidth - laneWidth) / 2;
    }
  }, [kind, selected]);

  return (
    <section className="planning-panel timeline" aria-label="Resource assignments">
      <div className="row gantt-head">
        <div className="lane-picker">
          {lanes.map(lane => (
            <button key={lane.kind} disabled={saving} aria-pressed={kind === lane.kind}
              onClick={() => choose(row, lane.kind)}><lane.icon />{lane.name}</button>
          ))}
        </div>
        <p>{!connected ? 'Editing paused until reconnected.' : saving ? 'Saving assignment…' : 'Drag a flight to another row. Times stay fixed.'}</p>
      </div>
      <div className="gantt-scroll" ref={scroller}>
        <div className={`gantt gantt-${kind}`}>
          <div className="gantt-axis">
            <strong>Resource</strong>
            <div>{Array.from({ length: 9 }, (_, i) => <span key={i}>{clock(i * cycle / 8)}</span>)}</div>
          </div>
          {schedule.lanes[kind].map(id => (
            <div key={id} data-lane={id} className={`lane ${drag?.target === id ? 'drop-target' : ''}`}>
              <div className="lane-name"><Icon />{id}</div>
              <div className="lane-track">
                {schedule.rows.map((r, i) => {
                  if (r.assignment[kind] !== id) return null;
                  const active = r.flightId === row.flightId;
                  const dragging = drag?.flightId === r.flightId && Math.abs(drag.delta) > 3;
                  return segments(r.slots[kind], cycle).map((part, index) => (
                    <button key={`${r.flightId}-${index}`} disabled={saving || !connected}
                      aria-label={`${r.inbound} / ${r.outbound} on ${id}`} aria-pressed={active}
                      className={`reservation hue-${i % 4} ${r.flightId === blocker ? 'blocking' : ''} ${dragging ? 'dragging' : ''}`}
                      style={{
                        left: percent(part.start), width: percent(part.duration),
                        transform: dragging ? `translateY(${drag.delta}px)` : undefined,
                      }}
                      onClick={() => choose(r, kind)}
                      onPointerDown={event => {
                        if (!event.isPrimary || event.button !== 0) return;
                        event.currentTarget.setPointerCapture(event.pointerId);
                        setDrag({ schedule, flightId: r.flightId, pointer: event.pointerId, y: event.clientY, delta: 0 });
                      }}
                      onPointerMove={event => {
                        if (drag?.pointer !== event.pointerId) return;
                        setDrag({ ...drag, delta: event.clientY - drag.y, target: laneAt(event) });
                      }}
                      onPointerUp={event => {
                        if (drag?.pointer !== event.pointerId) return;
                        const destination = laneAt(event);
                        setDrag(undefined);
                        if (destination) {
                          choose(r, kind);
                          move(r, destination, schedule.version);
                        }
                      }}
                      onPointerCancel={() => setDrag(undefined)}>
                      <GripVertical />
                      <b>{kind === 'tug' ? r.outbound : r.inbound}</b>
                      <span>{r.origin} → {r.destination}</span>
                    </button>
                  ));
                })}
              </div>
            </div>
          ))}
        </div>
      </div>
      <div className="row gantt-foot">
        <strong>{row.inbound} / {row.outbound}</strong>
        <span>{clock(slot.start)}–{clock(slot.start + slot.duration)} UTC</span>
        <label>Assigned to
          <select value={row.assignment[kind]} disabled={saving || !connected}
            onChange={event => move(row, event.target.value, schedule.version)}>
            {schedule.lanes[kind].map(id => <option key={id}>{id}</option>)}
          </select>
        </label>
      </div>
    </section>
  );
}
