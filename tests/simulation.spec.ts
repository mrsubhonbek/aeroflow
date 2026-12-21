import { expect, test } from '@playwright/test';
import type { SimulationEvent } from '@aeroflow/shared';

test('the simulation socket starts with a snapshot and broadcasts consecutive live frames', async ({ page }) => {
  await page.goto('/');
  const [snapshot, first, second] = await page.evaluate(() => new Promise<SimulationEvent[]>((resolve, reject) => {
    const socket = new WebSocket('/ws/simulation');
    const events: SimulationEvent[] = [];
    socket.onmessage = ({ data }) => {
      events.push(JSON.parse(data));
      if (events.length === 3) {
        resolve(events);
        socket.close();
      }
    };
    socket.onclose = () => reject(new Error('Simulation connection closed early'));
  }));
  if (snapshot.type !== 'snapshot') throw new Error('Expected initial airport snapshot');
  expect(snapshot.airport.flights.length).toBeGreaterThan(0);
  expect(snapshot.flights.length).toBe(snapshot.airport.flights.length);
  expect(snapshot.resources.length).toBe(snapshot.airport.resources.length);
  let previous = snapshot as SimulationEvent;
  for (const event of [first, second]) {
    expect(event.type).toBe('tick');
    expect(event.sequence).toBe(previous.sequence + 1);
    expect(Date.parse(event.modelTime) - Date.parse(previous.modelTime)).toBe(snapshot.airport.stepSeconds * 1000);
    expect(event.flights.map(f => f.position)).not.toEqual(previous.flights.map(f => f.position));
    previous = event;
  }
});
