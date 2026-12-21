import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { WebSocket, WebSocketServer } from 'ws';
import { Database } from '../database';
import { nextFrame } from './engine';
import { append, latestPlan, restore } from './history';

@Injectable()
export class SimulationService implements OnApplicationBootstrap, OnModuleDestroy {
  private server?: WebSocketServer;
  private timer?: NodeJS.Timeout;

  constructor(private readonly db: Database, private readonly adapter: HttpAdapterHost) {}

  async onApplicationBootstrap() {
    const state = await restore(this.db);
    const server = new WebSocketServer({
      server: this.adapter.httpAdapter.getHttpServer(),
      path: '/ws/simulation',
      maxPayload: 1024,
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
        state.current = await this.db.serialized(async client => {
          const plan = await latestPlan(client, state.airport);
          return append(client, { type: 'tick', ...nextFrame(state.airport, state.current, plan) });
        });
        const message = JSON.stringify(state.current);
        for (const socket of server.clients) {
          if (socket.bufferedAmount > 1024 * 1024) socket.terminate();
          else if (socket.readyState === WebSocket.OPEN) socket.send(message);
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
