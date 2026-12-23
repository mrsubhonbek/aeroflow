import { BadRequestException, Controller, Get, Header, NotFoundException, Query } from '@nestjs/common';
import type { Recording, SimulationFrame } from '@aeroflow/shared';
import { Database } from '../database';
import { initialPlan } from './allocations';
import { summarize, type Observations } from './analytics';
import { recordedAction, type StoredAction } from './history';

@Controller('api')
export class HistoryController {
  constructor(private readonly db: Database) {}

  @Get('analytics')
  @Header('Cache-Control', 'no-store')
  async analytics() {
    // One statement = one committed snapshot, without taking the simulation writer lock.
    const { rows } = await this.db.query<Observations>(`
      WITH bounds AS (
        SELECT event->'airport' AS airport, (SELECT max(sequence) FROM simulation_events) AS last
        FROM simulation_events WHERE sequence = 0
      ), period AS (
        SELECT *, greatest(0, last - (airport->>'cycleSeconds')::int / (airport->>'stepSeconds')::int) AS first
        FROM bounds
      )
      SELECT airport,
        (SELECT event->>'modelTime' FROM simulation_events WHERE sequence = first) AS "startTime",
        (SELECT event->>'modelTime' FROM simulation_events WHERE sequence = last) AS "endTime",
        COALESCE((SELECT jsonb_agg(jsonb_build_object('stands', event->'stands', 'resources', event->'resources'))
          FROM simulation_events WHERE sequence >= first AND sequence < last), '[]'::jsonb) AS samples,
        (SELECT count(*)::int FROM schedule_changes WHERE after_sequence BETWEEN first AND last) AS accepted,
        (SELECT jsonb_build_object(
          'overlap', count(*) FILTER (WHERE conflict->>'code' = 'overlap'),
          'infeasible', count(*) FILTER (WHERE conflict->>'code' = 'infeasible'),
          'stale', count(*) FILTER (WHERE conflict->>'code' = 'stale'))
          FROM schedule_conflicts WHERE after_sequence BETWEEN first AND last) AS rejected
      FROM period
    `);
    return summarize(rows[0]);
  }

  @Get('replay')
  @Header('Cache-Control', 'no-store')
  async recording(): Promise<Recording> {
    // Freeze the recording at entry. A rejection at version V follows the
    // acceptance of V and precedes V+1, even when all share one model time.
    // Read only the affected booking from each stored plan. A stale
    // request refers to the version the dispatcher actually saw.
    const { rows } = await this.db.query<Omit<Recording, 'actions'> & { actions: StoredAction[] }>(`
      WITH actions AS (
        SELECT after_sequence, version, move, NULL::text AS rejection, 0::bigint AS ordinal,
          plan->'bookingOverrides'->(move->>'bookingId') AS result
        FROM schedule_changes
        UNION ALL
        SELECT after_sequence, current_version, move, conflict->>'code', id, NULL::jsonb
        FROM schedule_conflicts
      )
      SELECT event->'airport' AS airport,
        (SELECT max(sequence) FROM simulation_events) AS "lastSequence",
        COALESCE((SELECT jsonb_agg(jsonb_build_object(
          'afterSequence', a.after_sequence, 'version', a.version, 'move', a.move, 'rejection', a.rejection,
          'sourceResource', src.plan->'assignments'->(a.move->>'flightId')->>(a.move->>'kind'),
          'sourceOverride', src.plan->'bookingOverrides'->(a.move->>'bookingId'),
          'resultOverride', a.result)
          ORDER BY a.after_sequence, a.version, a.ordinal)
          FROM actions a LEFT JOIN schedule_changes src
            ON src.version = (a.move->>'version')::bigint AND src.version <= a.version
        ), '[]'::jsonb) AS actions
      FROM simulation_events WHERE sequence = 0
    `);
    const recording = rows[0];
    const initial = initialPlan(recording.airport);
    return { ...recording, actions: recording.actions.map(action => recordedAction(initial, action)) };
  }

  @Get('replay/frames')
  @Header('Cache-Control', 'no-store')
  async frames(@Query('from') from: string): Promise<SimulationFrame[]> {
    if (typeof from !== 'string' || !/^\d{1,10}$/.test(from) || Number(from) > 2147483647) {
      throw new BadRequestException('Expected a non-negative frame number.');
    }
    const { rows } = await this.db.query<{ frame: SimulationFrame }>(`
      SELECT event - 'airport' - 'type' AS frame FROM simulation_events
      WHERE sequence >= $1 ORDER BY sequence LIMIT 60
    `, [Number(from)]);
    if (!rows.length || rows[0].frame.sequence !== Number(from)) throw new NotFoundException('Frame not recorded.');
    return rows.map(row => row.frame);
  }
}
