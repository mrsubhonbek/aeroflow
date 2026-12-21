import { Injectable, Logger, OnApplicationShutdown } from '@nestjs/common';
import { Pool, type PoolClient } from 'pg';

@Injectable()
export class Database extends Pool implements OnApplicationShutdown {
  constructor() {
    super({ connectionTimeoutMillis: 1500, query_timeout: 1500 });
    this.on('error', () => Logger.warn('PostgreSQL connection lost'));
  }

  // Ticks and assignment changes share a single ordered simulation history.
  // Read the latest version only after the previous writer has committed.
  async serialized<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(41004)');
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async onApplicationShutdown() {
    await this.end();
  }
}
