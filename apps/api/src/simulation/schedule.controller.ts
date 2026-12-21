import { BadRequestException, Body, ConflictException, Controller, Get, Header, Patch } from '@nestjs/common';
import type { Airport, Move, MoveResult, SimulationEvent } from '@aeroflow/shared';
import type { PoolClient } from 'pg';
import { Database } from '../database';
import { applyMove, conflictFor, scheduleFor, validMove } from './allocations';
import { latestPlan } from './history';

async function load(client: PoolClient) {
  const { rows } = await client.query<{ airport: Airport; frame: SimulationEvent }>(`
    SELECT event->'airport' AS airport,
      (SELECT event FROM simulation_events ORDER BY sequence DESC LIMIT 1) AS frame
    FROM simulation_events WHERE sequence = 0
  `);
  const { airport, frame } = rows[0];
  const plan = await latestPlan(client, airport);
  return { airport, frame, plan, schedule: scheduleFor(airport, frame, plan) };
}

@Controller('api/schedule')
export class ScheduleController {
  constructor(private readonly db: Database) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  read() {
    return this.db.serialized(async client => (await load(client)).schedule);
  }

  @Patch()
  async move(@Body() input: unknown): Promise<MoveResult> {
    const result = await this.db.serialized<MoveResult>(async client => {
      const { airport, frame, plan, schedule } = await load(client);
      if (!validMove(input, schedule)) throw new BadRequestException('Invalid flight, resource or version.');
      const { flightId, kind, target, version } = input;
      const move: Move = { flightId, kind, target, version };
      const conflict = conflictFor(schedule, move);
      if (conflict) {
        await client.query(
          `INSERT INTO schedule_conflicts (after_sequence, current_version, move, conflict)
           VALUES ($1, $2, $3, $4)`, [frame.sequence, plan.version, move, conflict],
        );
        return { schedule, conflict };
      }
      if (plan.assignments[flightId][kind] === target) return { schedule };
      const updated = applyMove(airport, plan, move);
      await client.query(
        `INSERT INTO schedule_changes (version, after_sequence, move, plan)
         VALUES ($1, $2, $3, $4)`, [updated.version, frame.sequence, move, updated],
      );
      return { schedule: scheduleFor(airport, frame, updated) };
    });
    // The rejection must be committed independently of the HTTP 409.
    if (result.conflict) throw new ConflictException(result);
    return result;
  }
}
