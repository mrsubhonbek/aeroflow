import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import type { Server } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import { Database } from '../database';
import { nextFrame } from './engine';
import { append, latestPlan, restore } from './history';
import { ScheduleSync } from './schedule-sync.service';

@Injectable()
export class SimulationService implements OnApplicationBootstrap, OnModuleDestroy {
  private server?: WebSocketServer;
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly db: Database, private readonly adapter: HttpAdapterHost, private readonly sync: ScheduleSync,
  ) {}

  async onApplicationBootstrap() {
    const state = await restore(this.db);
    const server = new WebSocketServer({ noServer: true, maxPayload: 1024 });
    const http: Server = this.adapter.httpAdapter.getHttpServer();
    http.on('upgrade', (request, socket, head) => {
      const path = request.url?.split('?')[0];
      const target = path === '/ws/simulation' ? server : path === '/ws/schedule' ? this.sync.server : undefined;
      if (!target) return socket.destroy();
      target.handleUpgrade(request, socket, head, ws => target.emit('connection', ws, request));
    });
    this.server = server;
    server.on('connection', socket => {
      socket.on('error', () => socket.terminate());
      const flights = state.airport.flights.map(f => {
        const allocation = state.current.plan?.assignments[f.id];
        return allocation ? { ...f, standId: allocation.stand, routeId: allocation.routeId } : f;
      });
      socket.send(JSON.stringify({ ...state.current, type: 'snapshot', airport: { ...state.airport, flights } }));
    });

    // One writer, one outstanding insert. A failed write freezes model time.
    const tick = async () => {
      try {
        const previous = state.current;
        state.current = await this.db.serialized(async client => {
          const plan = await latestPlan(client, state.airport);
          return append(client, { type: 'tick', ...nextFrame(state.airport, state.current, plan) });
        });
        const message = JSON.stringify(state.current);
        for (const socket of server.clients) {
          if (socket.bufferedAmount > 1024 * 1024) socket.terminate();
          else if (socket.readyState === WebSocket.OPEN) socket.send(message);
        }
        // Eligibility and the set of operational visits can change between
        // periodic reconciliations, without a new dispatch version.
        const { modelTime, transitions, stands, resources } = state.current;
        if (previous.modelTime.slice(0, 10) !== modelTime.slice(0, 10) ||
            transitions.some(t => t.to === 'landing') ||
            stands.some((s, i) => s.occupiedBy !== previous.stands[i].occupiedBy) ||
            resources.some((r, i) => r.flightId !== previous.resources[i].flightId)) {
          void this.sync.refresh();
        }
      } catch (error) {
        Logger.error('Simulation tick failed', error);
      }
      if (this.server) this.timer = setTimeout(tick, 1000);
    };
    this.timer = setTimeout(tick, 1000);
  }

  onModuleDestroy() {
    clearTimeout(this.timer);
    this.server?.close();
    this.server?.clients.forEach(socket => socket.terminate());
    this.server = undefined;
  }
}
