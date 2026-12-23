import { useEffect, useState } from 'react';
import { CalendarDays, ChartGantt, CircleAlert, CircleCheck } from 'lucide-react';
import type { Lane, Move, MoveResult, ScheduleRow, ScheduleSnapshot } from '@aeroflow/shared';
import { receive, type Board } from './dispatch';
import { Timeline } from './Timeline';
import { FlightTable } from './FlightTable';
import { total } from './rotations';
import './schedule.css';

export function Planning({ timeline }: { timeline: boolean }) {
  const [{ schedule, notice }, setBoard] = useState<Board>({});
  const [connected, setConnected] = useState(false);
  const [kind, setKind] = useState<Lane>('stand');
  const [selected, setSelected] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    let socket: WebSocket;
    let retry: number;
    let watchdog: number;
    function connect() {
      const ws = new WebSocket('/ws/schedule');
      socket = ws;
      function armTimeout() {
        clearTimeout(watchdog);
        watchdog = window.setTimeout(() => {
          setConnected(false);
          ws.close();
        }, 12000);
      }
      function update(snapshot: ScheduleSnapshot) {
        if (!active || ws !== socket || ws.readyState !== WebSocket.OPEN) return;
        armTimeout();
        setBoard(board => receive(board, snapshot));
        setConnected(true);
      }
      armTimeout();
      // Subscribe before reading so a commit cannot fall into a gap between them.
      ws.onopen = async () => {
        try {
          const response = await fetch('/api/schedule', { signal: AbortSignal.timeout(6000) });
          if (!response.ok) throw new Error();
          update(await response.json());
        } catch {
          ws.close();
        }
      };
      ws.onmessage = event => update(JSON.parse(event.data));
      ws.onclose = () => {
        clearTimeout(watchdog);
        setConnected(false);
        retry = window.setTimeout(connect, 1000);
      };
    }
    connect();
    return () => {
      active = false;
      clearTimeout(retry);
      clearTimeout(watchdog);
      socket.onclose = null;
      socket.close();
    };
  }, []);

  function choose(row: ScheduleRow, lane: Lane) {
    if (row.flightId !== selected || lane !== kind) {
      setBoard(board => board.notice?.error ? board : { ...board, notice: undefined });
    }
    setSelected(row.flightId);
    setKind(lane);
  }

  async function move(row: ScheduleRow, target: string, version: number) {
    if (!connected || saving || row.assignment[kind] === target) return;
    const change: Move = { flightId: row.flightId, kind, target, version };
    setSaving(true);
    try {
      const response = await fetch('/api/schedule', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(change), signal: AbortSignal.timeout(6000),
      });
      if (!response.ok && response.status !== 409) throw new Error();
      const result: MoveResult = await response.json();
      const success = `${row.inbound} / ${row.outbound} reassigned from ${row.assignment[kind]} to ${target}.`;
      setBoard(board => receive(board, result.schedule, result.conflict ? undefined : success));
    } catch {
      setBoard(board => board.schedule?.version !== version ? board : {
        ...board, notice: { error: true, message: 'Could not confirm the change. Check the assignment before retrying.' },
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <main className="wrap planning">
      <div className="row planning-heading">
        <div>
          <h1>{timeline ? 'Resource Timeline' : 'Flight Schedule'}</h1>
          {schedule && <p>{timeline
            ? `Gantt · ${schedule.rows.length} rotations · Repeats every ${schedule.cycleSeconds / 60} min`
            : `${total.toLocaleString('en-US')} rotations · ${schedule.rows.length} operational`} · UTC
            <span className={`sync-state ${connected ? 'good' : 'bad'}`}>
              {connected ? `Live · v${schedule.version}` : 'Reconnecting…'}
            </span>
          </p>}
        </div>
        {timeline
          ? <a className="page-action" href="#schedule"><CalendarDays />Flight Schedule</a>
          : <a className="page-action" href="#timeline"><ChartGantt />Resource Timeline</a>}
      </div>
      {notice && (
        <div role={notice.error ? 'alert' : 'status'} className={`plan-notice ${notice.error ? 'bad' : 'good'}`}>
          {notice.error ? <CircleAlert /> : <CircleCheck />}{notice.message}
        </div>
      )}
      {!schedule && <p className="waiting">Connecting to the live schedule…</p>}
      {schedule && (timeline
        ? <Timeline schedule={schedule} kind={kind} selected={selected} choose={choose}
            move={move} saving={saving} connected={connected} blocker={notice?.kind === kind ? notice.blocker : undefined} />
        : <FlightTable schedule={schedule} open={choose} />)}
    </main>
  );
}
