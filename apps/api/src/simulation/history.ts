import type { Airport, Booking, Plan, RecordedAction, SimulationEvent } from '@aeroflow/shared';
import type { Pool, PoolClient } from 'pg';
import { initialPlan } from './allocations';
import { bookingFor, requestedBooking } from './bookings';
import { dailyScheduleFor } from './dispatch';
import { demo } from './demo';
import { nextFrame } from './engine';

export interface StoredAction extends RecordedAction {
  sourceResource: string | null;
  sourceOverride: Booking | null;
  resultOverride: Booking | null;
}

// An absent override can also mean that an edit restored the recurring
// interval. Resolve it from the historical base, never from today's plan.
export function recordedAction(initial: Plan, stored: StoredAction): RecordedAction {
  const { sourceResource, sourceOverride, resultOverride, ...action } = stored;
  const { move, rejection } = action;
  if (!('bookingId' in move) || (move.version !== 0 && !sourceResource)) return action;
  const originalArrival = Number(move.bookingId.slice(move.bookingId.lastIndexOf(':') + 1));
  const base = bookingFor(initial, { flightId: move.flightId, originalArrival }, move.kind);
  if (sourceResource) base.resourceId = sourceResource;
  const before = sourceOverride ?? base;
  return rejection
    ? { ...action, before, proposed: requestedBooking(before, move.edit) }
    : { ...action, before, after: resultOverride ?? base };
}

// Each insert commits an entire frame, including all simultaneous transitions.
// Retry the same sequence after a timeout: a lost acknowledgement must not
// create another event, nor can a retry replace an already committed event.
export async function append(db: Pool | PoolClient, event: SimulationEvent): Promise<SimulationEvent> {
  const result = await db.query(
    `INSERT INTO simulation_events (sequence, event) VALUES ($1, $2)
     ON CONFLICT (sequence) DO NOTHING`,
    [event.sequence, event],
  );
  if (result.rowCount === 1) return event;
  const { rows } = await db.query<{ event: SimulationEvent }>(
    'SELECT event FROM simulation_events WHERE sequence = $1', [event.sequence],
  );
  return rows[0].event;
}

export async function latestPlan(db: PoolClient, airport: Airport): Promise<Plan> {
  const { rows } = await db.query<{ plan: Plan }>(
    'SELECT plan FROM schedule_changes ORDER BY version DESC LIMIT 1',
  );
  return rows[0]?.plan ?? initialPlan(airport);
}

export async function loadSchedule(client: PoolClient) {
  const { rows } = await client.query<{ airport: Airport; frame: SimulationEvent }>(`
    SELECT event->'airport' AS airport,
      (SELECT event FROM simulation_events ORDER BY sequence DESC LIMIT 1) AS frame
    FROM simulation_events WHERE sequence = 0
  `);
  const { airport, frame } = rows[0];
  const plan = await latestPlan(client, airport);
  return { airport, frame, plan, schedule: dailyScheduleFor(airport, frame, plan) };
}

export async function restore(db: Pool) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS simulation_events (
      sequence integer PRIMARY KEY CHECK (sequence >= 0),
      event jsonb NOT NULL
    );
    CREATE TABLE IF NOT EXISTS schedule_changes (
      version integer PRIMARY KEY,
      after_sequence integer NOT NULL REFERENCES simulation_events(sequence),
      move jsonb NOT NULL,
      plan jsonb NOT NULL
    );
    CREATE TABLE IF NOT EXISTS schedule_conflicts (
      id bigserial PRIMARY KEY,
      after_sequence integer NOT NULL REFERENCES simulation_events(sequence),
      current_version integer NOT NULL,
      move jsonb NOT NULL,
      conflict jsonb NOT NULL
    );
  `);
  const initial = await append(db, { type: 'snapshot', airport: demo, ...nextFrame(demo) });
  if (initial.type !== 'snapshot') throw new Error('Missing initial simulation snapshot');
  const { rows } = await db.query<{ event: SimulationEvent }>(
    'SELECT event FROM simulation_events ORDER BY sequence DESC LIMIT 1',
  );
  return { airport: initial.airport, current: rows[0].event };
}
