import type { Booking, Lane, Schedule } from '@aeroflow/shared';

export const total = 100_000;

export interface Query {
  search: string;
  scope: 'all' | 'operational' | 'forecast';
  sort: 'arrival' | 'inbound' | 'origin' | 'stand';
  descending: boolean;
}

export interface Request {
  id: number;
  schedule?: Schedule;
  query: Query;
}

export interface Result {
  id: number;
  order: Uint32Array;
}

const destinations = ['DUB', 'BCN', 'ARN', 'PRG', 'EDI', 'ATH', 'BER', 'HEL', 'MXP',
  'BUD', 'WAW', 'BRU', 'GVA', 'NCE', 'HAM', 'RIX', 'VCE', 'OPO'];

// An index identifies one rotation, not its position in the current sort.
// The first cycle is the server plan. Later cycles reuse its resource windows
// with a daily flight programme anchored to UTC, not to the time of page load.
export function rotationAt(schedule: Schedule, index: number) {
  const { rows, cycleSeconds } = schedule;
  const source = rows[index % rows.length];
  const cycle = Math.floor(index / rows.length);
  const offset = cycle * cycleSeconds * 1000;
  const arrival = Date.parse(source.arrivalTime) + offset;
  const departure = Date.parse(source.departureTime) + offset;
  const { origin, assignment } = source;
  if (!cycle) {
    const bookings: Partial<Record<Lane, Booking>> = {};
    const current = { ...(source.visit?.assignment ?? assignment) };
    for (const b of schedule.day?.bookings ?? []) {
      if (b.flightId !== source.flightId || b.originalArrival !== arrival) continue;
      bookings[b.kind] = b;
      current[b.kind] = b.resourceId;
    }
    return {
      arrival: source.visit?.arrival ?? arrival, departure: source.visit?.departure ?? departure,
      origin, assignment: current, operational: source, bookings,
      inbound: source.inbound, outbound: source.outbound,
      destination: source.destination, aircraftId: source.aircraftId,
    };
  }

  const bank = Math.floor((arrival % 86_400_000) / (cycleSeconds * 1000));
  const carrier = source.inbound.slice(0, 2);
  const number = 700 + bank * 2;
  const letter = String.fromCharCode(65 + bank);
  return {
    arrival, departure, origin, assignment, operational: undefined,
    inbound: `${carrier}${number}`, outbound: `${carrier}${number + 1}`,
    destination: destinations[(bank + index % rows.length) % destinations.length],
    aircraftId: `${source.aircraftId.slice(0, -2)}Z${letter}`,
  };
}

// The demo's 80-minute cycle repeats 18 times a day. Share the daily
// programme's search strings rather than allocating 100,000 copies.
export function buildIndex(schedule: Schedule) {
  const live = schedule.rows.length;
  const perDay = live * (86_400 / schedule.cycleSeconds);
  const templates = Array.from({ length: live + perDay }, (_, index) => {
    const r = rotationAt(schedule, index);
    const { stand, tug, fuel } = r.assignment;
    return {
      arrival: r.arrival, inbound: r.inbound, origin: r.origin, stand,
      operational: !!r.operational,
      text: `${r.inbound} ${r.outbound} ${r.origin} ${r.destination} ${r.aircraftId} ${stand} ${fuel} ${tug}`,
    };
  });
  const dates: string[] = [];
  return Array.from({ length: total }, (_, i) => {
    const days = i < live ? 0 : Math.floor((i - live) / perDay);
    const template = templates[i - days * perDay];
    const arrival = template.arrival + days * 86_400_000;
    const day = Math.floor(arrival / 86_400_000);
    const date = dates[day] ??= new Date(arrival).toISOString().slice(0, 10);
    return { ...template, arrival, date };
  });
}

const months: Record<string, string> = {
  JAN: '01', FEB: '02', MAR: '03', APR: '04', MAY: '05', JUN: '06',
  JUL: '07', AUG: '08', SEP: '09', SEPT: '09', OCT: '10', NOV: '11', DEC: '12',
};

export function findRotations(records: ReturnType<typeof buildIndex>, query: Query) {
  // Match a displayed UTC date as one ISO term, not three unrelated fields.
  const search = query.search.toUpperCase().replace(/\b(\d{2})\s+([A-Z]{3,4})\s+(\d{4})\b/g,
    (text, day, month, year) => months[month] ? `${year}-${months[month]}-${day}` : text);
  const terms = search.split(/\s+/).filter(Boolean);
  const matches: number[] = [];
  for (let i = 0; i < records.length; i++) {
    const record = records[i];
    if (query.scope !== 'all' && record.operational !== (query.scope === 'operational')) continue;
    if (terms.every(term => record.text.includes(term) || record.date.includes(term))) matches.push(i);
  }
  const sign = query.descending ? -1 : 1;
  matches.sort((a, b) => {
    const left = records[a][query.sort];
    const right = records[b][query.sort];
    if (left === right) return records[a].arrival - records[b].arrival || a - b;
    return left < right ? -sign : sign;
  });
  return Uint32Array.from(matches);
}

export function visibleRange(count: number, top: number, height: number, rowHeight: number) {
  const first = Math.max(0, Math.min(count, Math.floor(top / rowHeight)));
  const end = Math.min(count, Math.ceil((Math.max(0, top) + height) / rowHeight));
  return { first, end, from: Math.max(0, first - 7), to: Math.min(count, end + 7) };
}
