import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import type { Move, ScheduleSnapshot } from '@aeroflow/shared';
import Redis from 'ioredis';
import { WebSocket, WebSocketServer } from 'ws';
import { Database } from '../database';
import { loadSchedule } from './history';

const channel = 'aeroflow:schedule';

@Injectable()
export class ScheduleSync implements OnModuleDestroy {
  readonly server = new WebSocketServer({ noServer: true, maxPayload: 1024 });
  private readonly publisher = new Redis({
    host: process.env.REDIS_HOST, connectTimeout: 1500, commandTimeout: 1500, enableOfflineQueue: false,
  });
  private readonly subscriber = this.publisher.duplicate({ autoResubscribe: false });
  private readonly timer: NodeJS.Timeout;

  constructor(private readonly db: Database) {
    this.server.on('connection', socket => socket.on('error', () => socket.terminate()));
    this.publisher.on('error', () => Logger.warn('Schedule publisher unavailable'));
    this.subscriber.on('error', () => Logger.warn('Schedule subscriber unavailable'));
    this.subscriber.on('ready', () => {
      this.subscriber.subscribe(channel)
        .then(() => this.refresh())
        .catch(() => Logger.warn('Schedule subscription failed'));
    });
    this.subscriber.on('message', () => void this.refresh());
    // Pub/Sub is at-most-once. Reconcile even if the last notification was lost.
    this.timer = setInterval(() => void this.refresh(), 5000);
  }

  read(): Promise<ScheduleSnapshot> {
    return this.db.serialized(async client => {
      const { schedule } = await loadSchedule(client);
      const { rows } = await client.query<NonNullable<ScheduleSnapshot['rejection']> & { current_version: number }>(
        'SELECT id, current_version, move, conflict FROM schedule_conflicts ORDER BY id DESC LIMIT 1',
      );
      const last = rows[0];
      if (last?.current_version !== schedule.version) return schedule;
      const { id, move, conflict } = last;
      return { ...schedule, rejection: { id, move, conflict } };
    });
  }

  // Called only after COMMIT. Redis failure must not undo or misreport a committed edit.
  publish(move: Move, schedule: ScheduleSnapshot) {
    const { version, rejection } = schedule;
    const message = JSON.stringify(rejection
      ? { type: 'rejected', version, rejection }
      : { type: 'assigned', version, move });
    this.publisher.publish(channel, message).catch(() => {
      Logger.warn('Schedule notification failed; reconciling from PostgreSQL');
      void this.refresh();
    });
  }

  private async refresh() {
    if (!this.server.clients.size) return;
    try {
      // Re-read committed state rather than trusting payloads or publication order.
      const message = JSON.stringify(await this.read());
      for (const socket of this.server.clients) {
        if (socket.bufferedAmount > 1024 * 1024) socket.terminate();
        else if (socket.readyState === WebSocket.OPEN) socket.send(message);
      }
    } catch (error) {
      Logger.error('Schedule reconciliation failed', error);
    }
  }

  onModuleDestroy() {
    clearInterval(this.timer);
    this.subscriber.disconnect();
    this.publisher.disconnect();
    this.server.close();
    this.server.clients.forEach(socket => socket.terminate());
  }
}
