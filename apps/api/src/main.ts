import 'reflect-metadata';
import { resolve } from 'node:path';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { HealthController } from './health.controller';
import { Database } from './database';
import { SimulationService } from './simulation/simulation.service';
import { ScheduleController } from './simulation/schedule.controller';

@Module({ controllers: [HealthController, ScheduleController], providers: [Database, SimulationService] })
class AppModule {}

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  app.useStaticAssets(resolve(__dirname, '../../web/dist'));
  app.enableShutdownHooks();
  await app.listen(Number(process.env.PORT ?? 3000), '0.0.0.0');
}

void bootstrap();
