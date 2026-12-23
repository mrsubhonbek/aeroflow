import { BadRequestException, Body, ConflictException, Controller, Get, Header, Patch } from '@nestjs/common';
import type { Move, MoveResult, Plan } from '@aeroflow/shared';
import { Database } from '../database';
import { initialPlan } from './allocations';
import { bookingDay } from './bookings';
import { dailyScheduleFor, decideChange, validChange } from './dispatch';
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
      // Resolve stale proposals against the captured day, even when the same
      // ID still exists on a different resource. Respond with the locked plan.
      let day = schedule.day;
      if (validChange(input, schedule) && input.version < plan.version) {
        const source = input.version === 0 ? initialPlan(airport) : (await client.query<{ plan: Plan }>(
          'SELECT plan FROM schedule_changes WHERE version = $1', [input.version],
        )).rows[0]?.plan;
        if (!source) throw new BadRequestException('Unknown plan version.');
        day = bookingDay(airport, source, frame.modelTime);
      }
      const decision = decideChange(airport, plan, { ...schedule, day }, input);
      if (!decision) throw new BadRequestException('Invalid booking, edit, resource or version.');
      const { move, conflict, updated } = decision;
      if (conflict) {
        const { rows } = await client.query<{ id: string }>(
          `INSERT INTO schedule_conflicts (after_sequence, current_version, move, conflict)
           VALUES ($1, $2, $3, $4) RETURNING id`, [frame.sequence, plan.version, move, conflict],
        );
        const rejection = { id: rows[0].id, move, conflict };
        return { result: { schedule: { ...schedule, rejection }, conflict }, notification: move };
      }
      if (updated === plan) return { result: { schedule } };
      await client.query(
        `INSERT INTO schedule_changes (version, after_sequence, move, plan)
         VALUES ($1, $2, $3, $4)`, [updated.version, frame.sequence, move, updated],
      );
      return { result: { schedule: dailyScheduleFor(airport, frame, updated) }, notification: move };
    });
    if (notification) this.sync.publish(notification, result.schedule);
    // The rejection must be committed independently of the HTTP 409.
    if (result.conflict) throw new ConflictException(result);
    return result;
  }
}
