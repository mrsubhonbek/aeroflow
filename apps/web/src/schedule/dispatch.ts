import type { Lane, Schedule, ScheduleSnapshot } from '@aeroflow/shared';

export interface Board {
  schedule?: Schedule;
  modelTime?: string;
  rejectionId?: string;
  notice?: { error: boolean; message: string; blocker?: string; kind?: Lane };
}

// GET, PATCH and WebSocket responses can arrive in any order. Rejections
// advance their own cursor without changing the assignment version.
export function receive(board: Board, snapshot: ScheduleSnapshot, success?: string): Board {
  const { rejection, ...schedule } = snapshot;
  const current = board.schedule;
  if (current && schedule.version < current.version) return board;
  const samePlan = current?.version === schedule.version;
  const older = samePlan && ((schedule.modelTime ?? '') < (board.modelTime ?? '') ||
    (schedule.day?.start ?? 0) < (current.day?.start ?? 0) ||
    (!schedule.modelTime && schedule.windows.stand < current.windows.stand));
  // An early landing can change one visit without advancing the first grid
  // line. Do not rebuild the forecast for clock-only updates.
  const reuse = samePlan && (older || (
    schedule.windows.stand === current.windows.stand && schedule.day?.start === current.day?.start &&
    schedule.rows.every((row, i) => row.arrivalTime === current.rows[i]?.arrivalTime)
  ));
  const modelTime = older ? board.modelTime : schedule.modelTime;
  // A late rejection can be new even if its model clock is already behind.
  const newRejection = BigInt(rejection?.id ?? 0) > BigInt(board.rejectionId ?? 0);
  const confirmation = success && !older && !board.rejectionId;
  if (samePlan && !newRejection && !confirmation) {
    if (reuse && modelTime === board.modelTime) return board;
    return { ...board, schedule: reuse ? current : schedule, modelTime };
  }
  const next: Board = { schedule: reuse ? current : schedule, modelTime, rejectionId: rejection?.id };
  if (rejection) {
    const { conflict, move } = rejection;
    const flight = schedule.rows.find(row => row.flightId === move.flightId)!;
    const start = conflict.code === 'stale' ? conflict.proposedStart
      : 'bookingId' in move ? schedule.day?.bookings.find(b => b.id === move.bookingId)?.start : undefined;
    const blocker = schedule.day?.bookings.find(b => b.id === conflict.blockingBookingId);
    const clock = (ms: number) => new Date(ms).toISOString().slice(11, 19);
    const blockingFlight = blocker && schedule.rows.find(r => r.flightId === blocker.flightId);
    const visit = `${flight.inbound} / ${flight.outbound}${start !== undefined ? ` at ${clock(start)} UTC` : ''}`;
    const detail = blockingFlight && blocker
      ? ` ${blockingFlight.inbound} / ${blockingFlight.outbound} · ${clock(blocker.start)}–${clock(blocker.end)} UTC.` : '';
    next.notice = {
      error: true, kind: move.kind, blocker: conflict.blockingBookingId ?? conflict.blockingFlightId,
      message: `${visit} on ${move.target} rejected. ${conflict.message}${detail}`,
    };
  } else if (success) {
    next.notice = { error: false, message: success };
  }
  return next;
}
