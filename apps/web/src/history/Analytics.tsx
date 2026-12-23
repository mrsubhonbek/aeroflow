import { ArrowRight, Fuel, RefreshCw, SquareParking, Truck } from 'lucide-react';
import type { Analytics as Report, Utilization } from '@aeroflow/shared';
import { timestamp, useHistory } from './useHistory';
import './history.css';

function duration(seconds: number) {
  return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`;
}

function UtilizationChart({ title, rows, icon: Icon, tone }: {
  title: string; rows: Utilization[]; icon: typeof Fuel; tone: string;
}) {
  const average = rows.reduce((sum, r) => sum + r.percent, 0) / rows.length;
  return (
    <section className={`history-panel utilization ${tone}`} aria-label={title}>
      <div className="row">
        <h2><Icon />{title}</h2>
        <strong>{average.toFixed(1)}%</strong>
      </div>
      <div className="row utilization-label"><span>Unit · busy time</span><span>Utilization</span></div>
      {rows.map(r => (
        <div className="usage" key={r.id}>
          <div className="row">
            <span>{r.id}</span><small>{duration(r.busySeconds)}</small><b>{r.percent.toFixed(1)}%</b>
          </div>
          <div className="meter"><div style={{ width: `${r.percent}%` }} /></div>
        </div>
      ))}
    </section>
  );
}

function Decisions({ report }: { report: Report }) {
  const { accepted, rejected: { overlap, stale, infeasible = 0 } } = report;
  const rejected = overlap + stale + infeasible;
  const total = accepted + rejected;
  return (
    <section className="history-panel decisions" aria-label="Dispatch decisions">
      <div className="row">
        <h2>Dispatch decisions</h2>
        <span>{total} {total === 1 ? 'attempt' : 'attempts'} · {rejected} rejected</span>
      </div>
      <div className="meter" aria-hidden="true">
        <div className="accepted" style={{ flex: accepted }} />
        <div className="overlap" style={{ flex: overlap }} />
        <div className="stale" style={{ flex: stale }} />
        <div className="infeasible" style={{ flex: infeasible }} />
      </div>
      <div className="decision-key">
        <span className="accepted">Accepted <strong>{accepted}</strong></span>
        <span className="overlap">Resource overlap <strong>{overlap}</strong></span>
        <span className="stale">Stale version <strong>{stale}</strong></span>
        <span className="infeasible">Infeasible <strong>{infeasible}</strong></span>
        <a className="link" href="#replay">Review dispatch history <ArrowRight /></a>
      </div>
    </section>
  );
}

export default function Analytics() {
  const { data, loading, failed, refresh } = useHistory<Report>('/api/analytics');
  return (
    <main className="wrap history">
      <div className="row history-title">
        <div>
          <h1>Analytics</h1>
          {data && <p>{timestamp(data.startTime)} – {timestamp(data.endTime)} UTC</p>}
        </div>
        <button disabled={loading} onClick={refresh}><RefreshCw />{loading ? 'Loading…' : 'Refresh'}</button>
      </div>
      {loading && !data && <p className="waiting">Loading recorded activity…</p>}
      {failed && <p role="alert">Could not load the latest report. Try refreshing.</p>}
      {data && <>
        <Decisions report={data} />
        <div className="row utilization-heading">
          <h2>Capacity utilization</h2>
          <span>{duration(data.durationSeconds)} recorded · Last {data.cycleSeconds / 60} model minutes</span>
        </div>
        {data.durationSeconds > 0 ? <div className="charts">
          <UtilizationChart title="Stands" rows={data.stands} icon={SquareParking} tone="stand-chart" />
          <UtilizationChart title="Fuel trucks" rows={data.fuel} icon={Fuel} tone="fuel-chart" />
          <UtilizationChart title="Tugs" rows={data.tugs} icon={Truck} tone="tug-chart" />
        </div> : <p className="waiting">No completed intervals yet. Refresh after the next simulation step.</p>}
        <p className="history-note">Group percentages average all units. Busy time includes stand occupancy or vehicle work and travel. Rejected moves do not change assignments.</p>
      </>}
    </main>
  );
}
