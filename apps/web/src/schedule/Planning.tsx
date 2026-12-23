import { useEffect, useRef, useState } from 'react';
import { CalendarDays, ChartGantt, CircleAlert, CircleCheck } from 'lucide-react';
import type { Booking, BookingChange, BookingEdit, MoveResult, ScheduleSnapshot } from '@aeroflow/shared';
import { receive, type Board } from './dispatch';
import { Timeline } from './Timeline';
import { FlightTable, type TableView } from './FlightTable';
import { total } from './rotations';
import './schedule.css';

export function Planning({ timeline }: { timeline: boolean }) {
  const [{ schedule, notice, modelTime }, setBoard] = useState<Board>({});
  const [connected, setConnected] = useState(false);
  const [selected, setSelected] = useState('');
  const [saving, setSaving] = useState(false);
  const table = useRef<TableView>({ scroll: 0 });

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

  function choose(booking: Booking) {
    if (booking.id !== selected) {
      setBoard(board => board.notice?.error ? board : { ...board, notice: undefined });
      setSelected(booking.id);
    }
  }

  async function submit(booking: Booking, edit: BookingEdit, version: number) {
    if (!connected || saving) return;
    if (!edit.steps && (edit.type !== 'move' || !edit.resourceId || edit.resourceId === booking.resourceId)) return;
    const change: BookingChange = { bookingId: booking.id, version, edit };
    setSaving(true);
    try {
      const response = await fetch('/api/schedule', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(change), signal: AbortSignal.timeout(6000),
      });
      if (!response.ok && response.status !== 409) throw new Error();
      const result: MoveResult = await response.json();
      const row = result.schedule.rows.find(r => r.flightId === booking.flightId)!;
      const action = edit.type === 'resize' ? `updated ${edit.edge} time`
        : edit.resourceId ? `reassigned from ${booking.resourceId} to ${edit.resourceId}` : 'rescheduled';
      const success = `${row.inbound} / ${row.outbound} ${action}.`;
      setBoard(board => receive(board, result.schedule, result.conflict ? undefined : success));
    } catch {
      setBoard(board => board.schedule?.version !== version ? board : {
        ...board, notice: { error: true, message: 'Could not confirm the change. Check the assignment before retrying.' },
      });
    } finally {
      setSaving(false);
    }
  }

  const day = schedule?.day;
  const date = day && new Date(day.start).toLocaleDateString('en-GB', {
    day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC',
  });
  const message = notice && (
    <div role={notice.error ? 'alert' : 'status'} className={`plan-notice ${notice.error ? 'bad' : 'good'}`}>
      {notice.error ? <CircleAlert /> : <CircleCheck />}{notice.message}
    </div>
  );
  return (
    <main className="wrap planning">
      <div className="row planning-heading">
        <div>
          <h1>{timeline ? 'Resource Timeline' : 'Flight Schedule'}</h1>
          {schedule && <p>{timeline
            ? `${date ?? 'Daily view'} · 5 min grid`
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
      {!timeline && message}
      {!schedule && <p className="waiting">Connecting to the live schedule…</p>}
      {schedule && (timeline
        ? day && modelTime
          ? <Timeline key={day.start} schedule={schedule} modelTime={modelTime} selected={selected} notice={message}
              choose={choose} submit={submit} saving={saving} connected={connected} blocker={notice?.blocker} />
          : <p className="waiting" role="alert">Daily reservations are unavailable.</p>
        : <FlightTable schedule={schedule} open={choose} view={table.current} />)}
    </main>
  );
}
