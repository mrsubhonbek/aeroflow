import { useEffect, useState } from 'react';
import { CalendarDays, ChartGantt, ChevronRight, CircleAlert, CircleCheck, PlaneLanding, PlaneTakeoff } from 'lucide-react';
import type { Lane, Move, MoveResult, Schedule, ScheduleRow } from '@aeroflow/shared';
import { Timeline } from './Timeline';
import './schedule.css';

const kinds: Lane[] = ['stand', 'fuel', 'tug'];
const clock = (iso: string) => iso.slice(11, 16);

function FlightTable({ rows, open }: { rows: ScheduleRow[]; open: (row: ScheduleRow, kind: Lane) => void }) {
  return (
    <div className="planning-panel flight-table">
      <table aria-label="Flight assignments">
        <thead><tr>
          <th><span><PlaneLanding />Arrival</span></th><th><span><PlaneTakeoff />Departure</span></th>
          <th>Aircraft</th><th>Stand</th><th>Fuel truck</th><th>Tug</th>
        </tr></thead>
        <tbody>
          {[...rows].sort((a, b) => a.arrivalTime.localeCompare(b.arrivalTime)).map(row => (
            <tr key={row.flightId}>
              <td><strong>{row.inbound}</strong><span>{row.origin} · {clock(row.arrivalTime)}</span></td>
              <td><strong>{row.outbound}</strong><span>{row.destination} · {clock(row.departureTime)}</span></td>
              <td>{row.aircraftId}</td>
              {kinds.map(kind => (
                <td key={kind}>
                  <a href="#timeline" onClick={() => open(row, kind)} aria-label={`${row.inbound} ${kind}: ${row.assignment[kind]}`}>
                    {row.assignment[kind]}<ChevronRight size={14} />
                  </a>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Planning({ timeline }: { timeline: boolean }) {
  const [schedule, setSchedule] = useState<Schedule>();
  const [kind, setKind] = useState<Lane>('stand');
  const [selected, setSelected] = useState('');
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ error: boolean; message: string; blocker?: string }>();

  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/schedule', { signal: controller.signal })
      .then(response => {
        if (!response.ok) throw new Error();
        return response.json();
      })
      .then(setSchedule)
      .catch(() => {
        if (!controller.signal.aborted) setNotice({ error: true, message: 'Schedule unavailable. Reload to try again.' });
      });
    return () => controller.abort();
  }, []);

  function choose(row: ScheduleRow, lane: Lane) {
    if (row.flightId !== selected || lane !== kind) setNotice(undefined);
    setSelected(row.flightId);
    setKind(lane);
  }

  async function move(row: ScheduleRow, target: string) {
    if (!schedule || saving || row.assignment[kind] === target) return;
    const change: Move = { flightId: row.flightId, kind, target, version: schedule.version };
    setSaving(true);
    setNotice(undefined);
    try {
      const response = await fetch('/api/schedule', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(change), signal: AbortSignal.timeout(6000),
      });
      if (!response.ok && response.status !== 409) throw new Error();
      const result: MoveResult = await response.json();
      setSchedule(result.schedule);
      setNotice(result.conflict
        ? { error: true, message: result.conflict.message, blocker: result.conflict.blockingFlightId }
        : { error: false, message: `${row.inbound} / ${row.outbound} reassigned from ${row.assignment[kind]} to ${target}.` });
    } catch {
      setNotice({ error: true, message: 'Could not confirm the change. Reload before retrying.' });
    } finally {
      setSaving(false);
    }
  }

  return (
    <main className="wrap planning">
      <div className="row planning-heading">
        <div>
          <h1>{timeline ? 'Resource Timeline' : 'Flight Schedule'}</h1>
          {schedule && <p>{schedule.rows.length} rotations · {schedule.cycleSeconds / 60}-minute repeating cycle · UTC</p>}
        </div>
        {timeline
          ? <a href="#schedule"><CalendarDays />Flight Schedule</a>
          : <a href="#timeline"><ChartGantt />Resource Timeline</a>}
      </div>
      {notice && (
        <div role={notice.error ? 'alert' : 'status'} className={`plan-notice ${notice.error ? 'bad' : 'good'}`}>
          {notice.error ? <CircleAlert /> : <CircleCheck />}{notice.message}
        </div>
      )}
      {!schedule && !notice && <p>Loading assignments…</p>}
      {schedule && (timeline
        ? <Timeline schedule={schedule} kind={kind} selected={selected} choose={choose}
            move={move} saving={saving} blocker={notice?.blocker} />
        : <FlightTable rows={schedule.rows} open={choose} />)}
    </main>
  );
}
