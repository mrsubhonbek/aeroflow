import type { Lane, Schedule, ScheduleSnapshot } from '@aeroflow/shared';

export interface Board {
  schedule?: Schedule;
  rejectionId?: string;
  notice?: { error: boolean; message: string; blocker?: string; kind?: Lane };
}

// GET, PATCH and WebSocket responses can arrive in any order. Rejections
// advance their own cursor without changing the assignment version.
export function receive(board: Board, snapshot: ScheduleSnapshot, success?: string): Board {
  const { rejection, ...schedule } = snapshot;
  const current = board.schedule;
  if (current && schedule.version < current.version) return board;
  const samePlan = current && schedule.version === current.version;
  if (samePlan && BigInt(rejection?.id ?? 0) < BigInt(board.rejectionId ?? 0)) return board;
  // Simulation time can advance into another rotation without an edit.
  const sameWindow = samePlan && schedule.windows.stand <= current.windows.stand;
  const sameEvent = samePlan && board.rejectionId === rejection?.id;
  if (sameEvent && !success) return sameWindow ? board : { ...board, schedule };
  const next: Board = { schedule: sameWindow ? current : schedule, rejectionId: rejection?.id };
  if (rejection) {
    const { conflict, move } = rejection;
    const flight = schedule.rows.find(row => row.flightId === move.flightId)!;
    next.notice = {
      error: true, kind: move.kind, blocker: conflict.blockingFlightId,
      message: `${flight.inbound} / ${flight.outbound} → ${move.target} rejected. ${conflict.message}`,
    };
  } else if (success) {
    next.notice = { error: false, message: success };
  }
  return next;
}
