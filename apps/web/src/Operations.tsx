import { ArrowRight, Fuel, Plane, SquareParking, Truck } from 'lucide-react';
import type { Resource } from '@aeroflow/shared';
import { useSimulation } from './map/useSimulation';

export function Operations() {
  const { feed, live, state } = useSimulation();
  const frame = feed?.frame;
  const vehicles = (kind: Resource['kind']) => {
    const fleet = feed?.airport.resources.filter(r => r.kind === kind) ?? [];
    const active = frame?.resources.filter(r =>
      r.status !== 'idle' && fleet.some(unit => unit.id === r.resourceId));
    return [active?.length, fleet.length];
  };
  const metrics = [
    { title: 'On the ground', icon: Plane, counts: [frame?.flights.filter(f => f.position).length, frame?.flights.length] },
    { title: 'Occupied stands', icon: SquareParking, counts: [frame?.stands.filter(s => s.occupiedBy).length, frame?.stands.length] },
    { title: 'Active fuel trucks', icon: Fuel, counts: vehicles('fuel-truck') },
    { title: 'Active tugs', icon: Truck, counts: vehicles('tug') },
  ];
  return (
    <section aria-label="Airside activity" className="airside">
      <div className="row section-heading">
        <h2>Airside activity</h2>
        <span className={`summary ${live ? 'good' : ''}`}>{state}</span>
        {frame && <span className="model-stamp">Model time · {frame.modelTime.slice(0, 19).replace('T', ' ')} UTC</span>}
        <a className="link" href="#map">Explore airfield <ArrowRight /></a>
      </div>
      <div className="activity-panel">
        <dl className="metrics">
          {metrics.map(({ title, icon: Icon, counts: [value, total] }) => (
            <div key={title}>
              <dt><Icon size={18} />{title}</dt>
              <dd>{value ?? '—'}{frame && <span> / {total}</span>}</dd>
            </div>
          ))}
        </dl>
        {frame ? <dl className="stand-strip" aria-label="Stand occupancy">
          {frame.stands.map(({ standId, occupiedBy }) => {
            const flight = feed.airport.flights.find(f => f.id === occupiedBy);
            return (
              <div key={standId} className={flight ? 'occupied' : ''}>
                <dt>{standId}</dt>
                <dd>{flight ? `${flight.inbound} / ${flight.outbound}` : 'Available'}</dd>
              </div>
            );
          })}
        </dl> : <p>Waiting for the airport snapshot…</p>}
      </div>
    </section>
  );
}
