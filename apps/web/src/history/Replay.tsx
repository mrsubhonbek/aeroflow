import { useLayoutEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, History, Pause, Play, SkipBack, SkipForward } from 'lucide-react';
import type { Booking, RecordedAction, Recording, SimulationFrame } from '@aeroflow/shared';
import { Surface } from '../map/LiveMap';
import type { Feed } from '../map/renderer';
import { timestamp, useHistory } from './useHistory';
import './history.css';

const reasons = { overlap: 'Resource overlap', stale: 'Stale version', infeasible: 'Infeasible' };
const lanes = { stand: 'Stand', fuel: 'Fuel truck', tug: 'Tug' };

function interval(booking: Booking) {
  const start = timestamp(new Date(booking.start).toISOString());
  const end = timestamp(new Date(booking.end).toISOString());
  const until = start.slice(0, 10) === end.slice(0, 10) ? end.slice(11) : end;
  return `${booking.resourceId} · ${start} – ${until} UTC`;
}

function ActionDetails({ action }: { action: RecordedAction }) {
  const { move, before, after, proposed } = action;
  const lane = lanes[move.kind];
  if (!('bookingId' in move)) return <div>{lane} · Recurring assignment</div>;
  const { edit } = move;
  const operation = edit.type === 'resize' ? `Resize ${edit.edge}`
    : !edit.steps ? 'Reassign' : edit.resourceId ? 'Move and reassign' : 'Move';
  return (
    <div className="action-details">
      <div>{lane} · {operation}{edit.steps !== 0 && ` ${edit.steps > 0 ? '+' : ''}${edit.steps * 5} min`}</div>
      <div>Booking {move.bookingId}</div>
      {before && <div>Before: {interval(before)}</div>}
      {after && <div>After: {interval(after)}</div>}
      {proposed && <div>Proposed: {interval(proposed)}</div>}
    </div>
  );
}

function DispatchLog({ recording, frame, seek }: {
  recording: Recording; frame: SimulationFrame; seek: (sequence: number) => void;
}) {
  const { airport, actions } = recording;
  const step = actions.filter(a => a.afterSequence === frame.sequence);
  const previous = actions.filter(a => a.afterSequence < frame.sequence).at(-1);
  const next = actions.find(a => a.afterSequence > frame.sequence);
  const version = frame.plan?.version ?? 0;
  return (
    <section className="history-panel dispatch-log" aria-label="Dispatch log">
      <div className="row">
        <h2>Dispatch log</h2>
        <div className="row">
          <button aria-label="Previous dispatch" disabled={!previous}
            onClick={() => previous && seek(previous.afterSequence)}><ChevronLeft /></button>
          <button aria-label="Next dispatch" disabled={!next}
            onClick={() => next && seek(next.afterSequence)}><ChevronRight /></button>
        </div>
      </div>
      <div className="frame-stats">
        <div>Frame plan <strong>v{version}</strong></div>
        <div>After edits <strong>v{step.at(-1)?.version ?? version}</strong></div>
        <div>Occupied stands <strong>{frame.stands.filter(s => s.occupiedBy).length} / {frame.stands.length}</strong></div>
        <div>Active vehicles <strong>{frame.resources.filter(r => r.status !== 'idle').length} / {frame.resources.length}</strong></div>
      </div>
      <h3>After frame {frame.sequence} · {step.length} {step.length === 1 ? 'action' : 'actions'}</h3>
      {step.length ? <ol key={frame.sequence}>
        {step.map((action, i) => {
          const { move, version, rejection } = action;
          const flight = airport.flights.find(f => f.id === move.flightId)!;
          return (
            <li key={i}>
              <strong>{flight.inbound} / {flight.outbound} → {action.proposed?.resourceId ?? move.target}</strong>
              <div className={rejection ? 'bad' : 'good'}>
                {rejection ? `Rejected · ${reasons[rejection]}` : 'Accepted'} · v{version}
              </div>
              <ActionDetails action={action} />
            </li>
          );
        })}
      </ol> : <p>{actions.length ? 'No dispatch actions at this step.' : 'No dispatch actions in this recording.'}</p>}
      <p className="history-note">The map shows the stored frame. Accepted edits take effect on the next frame.</p>
    </section>
  );
}

function Player({ recording }: { recording: Recording }) {
  const { airport, lastSequence } = recording;
  const [sequence, setSequence] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [feed, setFeed] = useState<Feed>();
  const start = Date.parse(airport.startTime);
  const step = airport.stepSeconds * 1000;
  const iso = (index: number) => new Date(start + index * step).toISOString().slice(0, 19);
  const from = Math.floor(sequence / 60) * 60;
  const { data, failed, refresh } = useHistory<SimulationFrame[]>(`/api/replay/frames?from=${from}`);
  const frame = data?.find(f => f.sequence === sequence);

  // Keep the map, log and transport on the same step before painting. Only
  // interpolate consecutive frames during playback, never a jump or pause.
  useLayoutEffect(() => {
    if (!frame) return;
    const received = playing ? performance.now() : -1000;
    setFeed(last => ({
      airport, frame, connectedAt: 0, received,
      previous: playing && last && last.frame.sequence + 1 === frame.sequence ? last.frame : undefined,
    }));
    if (!playing) return;
    const timer = setTimeout(() => {
      if (frame.sequence === lastSequence) setPlaying(false);
      else setSequence(frame.sequence + 1);
    }, 1000);
    return () => clearTimeout(timer);
  }, [airport, frame, playing, lastSequence]);

  function seek(target: number) {
    setPlaying(false);
    setSequence(target);
  }

  function toggle() {
    if (!playing) setSequence(sequence === lastSequence ? 0 : sequence + 1);
    setPlaying(!playing);
  }

  return (
    <>
      <div className="history-panel transport">
        <div className="row">
          <div className="row">
            <button aria-label="Previous frame" disabled={!sequence} onClick={() => seek(sequence - 1)}><SkipBack /></button>
            <button className="play" disabled={!lastSequence || (!frame && !playing)} onClick={toggle}>
              {playing ? <Pause /> : <Play />}{playing ? 'Pause' : 'Play'}
            </button>
            <button aria-label="Next frame" disabled={sequence === lastSequence} onClick={() => seek(sequence + 1)}><SkipForward /></button>
          </div>
          <strong aria-label="Recorded model time">
            {frame ? `${timestamp(frame.modelTime)} UTC` : failed ? 'Frame unavailable' : 'Loading frame…'}
          </strong>
          <form onSubmit={event => {
            event.preventDefault();
            const value = event.currentTarget.elements.namedItem('modelTime') as HTMLInputElement;
            seek(Math.floor((Date.parse(`${value.value}Z`) - start) / step));
          }}>
            <input key={sequence} type="datetime-local" name="modelTime" aria-label="Jump to model time (UTC)"
              min={iso(0)} max={iso(lastSequence)} step="1" defaultValue={iso(sequence)} required
              onFocus={() => setPlaying(false)} />
            <button type="submit">Go</button>
          </form>
        </div>
        <input aria-label="Model time" aria-valuetext={`${timestamp(iso(sequence))} UTC`}
          type="range" min={0} max={lastSequence} value={sequence}
          onChange={event => seek(Number(event.target.value))} />
        <div className="row time-scale">
          <span>{timestamp(iso(0))}</span>
          <span>Frame {sequence} / {lastSequence}</span>
          <span>{timestamp(iso(lastSequence))}</span>
        </div>
      </div>
      {failed && <div role="alert">Frame unavailable. <button onClick={refresh}>Retry</button></div>}
      {feed && <div className="replay-grid" aria-busy={!frame}>
        <Surface feed={feed} />
        <DispatchLog recording={recording} frame={feed.frame} seek={seek} />
      </div>}
    </>
  );
}

export default function Replay() {
  const { data, failed, refresh } = useHistory<Recording>('/api/replay');
  return (
    <main className="wrap history">
      <div className="row history-title">
        <div>
          <h1>Event Replay</h1>
          {data && <p>
            {data.lastSequence + 1} recorded {data.lastSequence ? 'frames' : 'frame'} · {data.airport.stepSeconds}s per step
            {' · '}{data.actions.length} dispatch {data.actions.length === 1 ? 'action' : 'actions'}
          </p>}
        </div>
        <span className="recorded"><History size={16} />Read-only</span>
      </div>
      {failed ? <div role="alert">Recording unavailable. <button onClick={refresh}>Retry</button></div>
        : data ? <Player recording={data} /> : <p className="waiting">Loading recording…</p>}
    </main>
  );
}
