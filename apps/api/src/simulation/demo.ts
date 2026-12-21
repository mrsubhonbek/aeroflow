import type { Airport, Route } from '@aeroflow/shared';

// Each rotation has an inbound and an outbound flight at the demo airport.
const rotations = [
  ['BA284', 'BA285', 'LHR', 'JFK', 'G-AFBA', 'B787-9'],
  ['LH410', 'LH411', 'FRA', 'BOS', 'D-AFLO', 'A350-900'],
  ['EK018', 'EK019', 'DXB', 'MAN', 'A6-AFL', 'B777-300ER'],
  ['KL642', 'KL643', 'AMS', 'CPH', 'PH-AFO', 'B737-800'],
  ['AF156', 'AF157', 'CDG', 'FCO', 'F-AERO', 'A320neo'],
  ['TK321', 'TK322', 'IST', 'VIE', 'TC-AFO', 'A321neo'],
  ['IB504', 'IB505', 'MAD', 'LIS', 'EC-AFL', 'A320-200'],
  ['LX212', 'LX213', 'ZRH', 'OSL', 'HB-AFL', 'A220-300'],
];

const stands = rotations.map((_, i) => ({
  id: `A0${i + 1}`,
  position: { x: 600 + i * 200, y: 560 },
}));

const routes: Route[] = stands.map(({ id, position }) => {
  const entry = { x: 2600, y: 0 };
  const exit = { x: 0, y: 1000 };
  const junction = { x: position.x, y: 420 };
  return {
    id: `R-${id}`,
    landing: [{ x: 0, y: 0 }, entry],
    taxiIn: [entry, { x: entry.x, y: junction.y }, junction, position],
    pushback: [position, junction],
    taxiOut: [junction, { x: exit.x, y: junction.y }, exit],
    takeoff: [exit, { x: 2600, y: exit.y }],
  };
});

export const demo: Airport = {
  startTime: '2026-01-01T08:00:00.000Z',
  stepSeconds: 10,
  cycleSeconds: 4800,
  aircraft: rotations.map(([, , , , id, model]) => ({ id, model })),
  stands,
  routes,
  resources: stands.flatMap(({ id, position }) => [
    { id: `FUEL-${id}`, kind: 'fuel-truck', standId: id, base: { x: position.x + 80, y: 650 } },
    { id: `TUG-${id}`, kind: 'tug', standId: id, base: { x: position.x - 80, y: 650 } },
  ]),
  flights: rotations.map(([inbound, outbound, origin, destination, aircraftId], i) => ({
    id: `F0${i + 1}`,
    inbound, outbound, origin, destination, aircraftId,
    standId: stands[i].id,
    routeId: routes[i].id,
    arrivalOffsetSeconds: -110 - i * 600,
  })),
};
