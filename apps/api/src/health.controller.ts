import {
  Controller, Get, Header, Logger, OnModuleDestroy, ServiceUnavailableException,
} from '@nestjs/common';
import Redis from 'ioredis';
import type { HealthReport, ServiceCheck } from '@aeroflow/shared';
import { Database } from './database';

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
  private readonly redis = new Redis({
    host: process.env.REDIS_HOST,
    connectTimeout: 1500,
    commandTimeout: 1500,
    enableOfflineQueue: false,
  });

  constructor(private readonly postgres: Database) {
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

  onModuleDestroy() {
    this.redis.disconnect();
  }
}
