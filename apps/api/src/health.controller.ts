import {
  Controller, Get, Header, Logger, OnModuleDestroy, ServiceUnavailableException,
} from '@nestjs/common';
import Redis from 'ioredis';
import { Pool } from 'pg';
import type { HealthReport, ServiceCheck } from '@aeroflow/shared';

async function measure(check: () => Promise<unknown>): Promise<ServiceCheck> {
  const start = performance.now();
  let available = true;
  try {
    await check();
  } catch {
    available = false;
  }
  return { available, durationMs: Math.round(performance.now() - start) };
}

@Controller('api/health')
export class HealthController implements OnModuleDestroy {
  private readonly postgres = new Pool({ connectionTimeoutMillis: 1500, query_timeout: 1500 });
  private readonly redis = new Redis({
    host: process.env.REDIS_HOST,
    connectTimeout: 1500,
    commandTimeout: 1500,
    enableOfflineQueue: false,
  });

  constructor() {
    this.postgres.on('error', () => Logger.warn('PostgreSQL connection lost'));
    this.redis.on('error', () => Logger.warn('Redis connection failed'));
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  async health(): Promise<HealthReport> {
    const [postgres, redis] = await Promise.all([
      measure(() => this.postgres.query('SELECT 1')),
      measure(() => this.redis.ping()),
    ]);
    const report = { postgres, redis };
    if (!postgres.available || !redis.available) {
      throw new ServiceUnavailableException(report);
    }
    return report;
  }

  async onModuleDestroy() {
    this.redis.disconnect();
    await this.postgres.end();
  }
}
