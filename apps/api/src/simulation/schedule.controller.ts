import { BadRequestException, Body, ConflictException, Controller, Get, Header, Patch } from '@nestjs/common';
import type { Move, MoveResult } from '@aeroflow/shared';
import { Database } from '../database';
import { applyMove, conflictFor, scheduleFor, validMove } from './allocations';
import { loadSchedule } from './history';
import { ScheduleSync } from './schedule-sync.service';

@Controller('api/schedule')
export class ScheduleController {
  constructor(private readonly db: Database, private readonly sync: ScheduleSync) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  read() {
    return this.sync.read();
  }

  @Patch()
  async move(@Body() input: unknown): Promise<MoveResult> {
    const { result, notification } = await this.db.serialized<{ result: MoveResult; notification?: Move }>(async client => {
      const { airport, frame, plan, schedule } = await loadSchedule(client);
      if (!validMove(input, schedule)) throw new BadRequestException('Invalid flight, resource or version.');
      const { flightId, kind, target, version } = input;
      const move: Move = { flightId, kind, target, version };
      const conflict = conflictFor(schedule, move);
      if (conflict) {
        const { rows } = await client.query<{ id: string }>(
          `INSERT INTO schedule_conflicts (after_sequence, current_version, move, conflict)
           VALUES ($1, $2, $3, $4) RETURNING id`, [frame.sequence, plan.version, move, conflict],
        );
        const rejection = { id: rows[0].id, move, conflict };
        return { result: { schedule: { ...schedule, rejection }, conflict }, notification: move };
      }
      if (plan.assignments[flightId][kind] === target) return { result: { schedule } };
      const updated = applyMove(airport, plan, move);
      await client.query(
        `INSERT INTO schedule_changes (version, after_sequence, move, plan)
         VALUES ($1, $2, $3, $4)`, [updated.version, frame.sequence, move, updated],
      );
      return { result: { schedule: scheduleFor(airport, frame, updated) }, notification: move };
    });
    if (notification) this.sync.publish(notification, result.schedule);
    // The rejection must be committed independently of the HTTP 409.
    if (result.conflict) throw new ConflictException(result);
    return result;
  }
}
