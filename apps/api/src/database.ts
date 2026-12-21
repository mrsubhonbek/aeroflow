import { Injectable, Logger, OnApplicationShutdown } from '@nestjs/common';
import { Pool } from 'pg';

@Injectable()
export class Database extends Pool implements OnApplicationShutdown {
  constructor() {
    super({ connectionTimeoutMillis: 1500, query_timeout: 1500 });
    this.on('error', () => Logger.warn('PostgreSQL connection lost'));
  }

  async onApplicationShutdown() {
    await this.end();
  }
}
