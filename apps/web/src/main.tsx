import { lazy, Suspense, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Activity, ArrowRight, CalendarDays, ChartColumn, ChartGantt, Database, Globe2, History, Layers3, LayoutGrid, Map,
  RadioTower, RefreshCw, Server, Timer,
} from 'lucide-react';
import type { ServiceCheck } from '@aeroflow/shared';
import { readHealth, summary, type Snapshot } from './health';
import '@fontsource-variable/inter/wght.css';
import './styles.css';
import { Planning } from './schedule/Planning';
import { Operations } from './Operations';

const LiveMap = lazy(() => import('./map/LiveMap'));
const Analytics = lazy(() => import('./history/Analytics'));
const Replay = lazy(() => import('./history/Replay'));

const services = [
  { id: 'api', name: 'Operations API', icon: Server, check: 'GET /api/health', detail: 'Browser round trip, including dependency checks.' },
  { id: 'postgres', name: 'PostgreSQL', icon: Database, check: 'SELECT 1', detail: 'Database query from the operations API.' },
  { id: 'redis', name: 'Redis', icon: Layers3, check: 'PING', detail: 'Connectivity to the schedule message broker.' },
] as const;

const dateFormat = new Intl.DateTimeFormat('en-GB', { dateStyle: 'full', timeZone: 'UTC' });

function AirportClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);

  const iso = now.toISOString();
  return (
    <section className="clock" aria-label="Airport clock">
      <div className="eyebrow"><Globe2 size={16} /> Coordinated Universal Time</div>
      <time dateTime={iso}>
        {iso.slice(11, 16)}<span>{iso.slice(16, 19)}</span><b>UTC</b>
      </time>
      <div>{dateFormat.format(now)}</div>
    </section>
  );
}

function Badge({ check }: { check?: ServiceCheck }) {
  if (!check) return <span className="badge">Unknown</span>;
  return check.available
    ? <span className="badge good">Online</span>
    : <span className="badge bad">Offline</span>;
}

function App() {
  const [hash, setHash] = useState(location.hash);
  const details = hash === '#status';
  const screen = hash === '#map' ? <LiveMap /> : hash === '#analytics' ? <Analytics />
    : hash === '#replay' ? <Replay /> : null;
  const planning = hash === '#schedule' || hash === '#timeline';
  const [result, setResult] = useState<Snapshot>();
  const [checked, setChecked] = useState('');
  const [checking, setChecking] = useState(false);

  async function refresh() {
    setChecking(true);
    setResult(await readHealth());
    setChecked(new Date().toISOString().slice(11, 19));
    setChecking(false);
  }

  useEffect(() => {
    const navigate = () => {
      setHash(location.hash);
      window.scrollTo(0, 0);
    };
    window.addEventListener('hashchange', navigate);
    void refresh();
    return () => window.removeEventListener('hashchange', navigate);
  }, []);

  useEffect(() => {
    if (checking) return;
    const timer = setTimeout(refresh, 30000);
    return () => clearTimeout(timer);
  }, [checking]);

  const status = summary(result);
  return (
    <>
      <header>
        <div className="wrap bar">
          <a className="brand" href="#overview"><img src="/mark.svg" alt="" />AeroFlow</a>
          <nav aria-label="Main">
            <a href="#overview" aria-current={!details && !screen && !planning ? 'page' : undefined}><LayoutGrid />Overview</a>
            <a href="#map" aria-current={hash === '#map' ? 'page' : undefined}><Map />Live Map</a>
            <a href="#schedule" aria-current={hash === '#schedule' ? 'page' : undefined}><CalendarDays />Schedule</a>
            <a href="#timeline" aria-current={hash === '#timeline' ? 'page' : undefined}><ChartGantt />Timeline</a>
            <a href="#analytics" aria-current={hash === '#analytics' ? 'page' : undefined}><ChartColumn />Analytics</a>
            <a href="#replay" aria-current={hash === '#replay' ? 'page' : undefined}><History />Replay</a>
            <a href="#status" aria-current={details ? 'page' : undefined}><Activity />System status</a>
          </nav>
          <div className="workspace"><RadioTower />Demo workspace</div>
        </div>
      </header>
      {planning ? <Planning timeline={hash === '#timeline'} /> : screen ? (
        <Suspense fallback={<main className="wrap"><p className="waiting">Loading…</p></main>}>{screen}</Suspense>
      ) : <main className="wrap">
        <div className="row title">
          <h1>{details ? 'System status' : 'Operations overview'}</h1>
          <span role="status" className={`summary ${status.tone}`}>{status.label}</span>
        </div>
        {!details && <><AirportClock /><Operations /></>}
        <section aria-label="Services">
          <div className="row section-heading">
            <h2>{details ? 'Connection checks' : 'Service health'}</h2>
            {!details && <a className="link" href="#status">View details <ArrowRight /></a>}
          </div>
          <div className={details ? 'checks' : 'cards'}>
            {services.map(({ id, name, icon: Icon, check, detail }) => {
              const reading = result?.[id];
              return (
                <article key={id} className={id}>
                  <div className="service">
                    <span className="icon"><Icon size={20} /></span>
                    <h3>{name}</h3>
                  </div>
                  {details && <div className="description"><code>{check}</code><p>{detail}</p></div>}
                  {!result ? <span className="badge">Checking</span> : <Badge check={reading} />}
                  <div className="duration">
                    <Timer size={15} />Response time
                    <strong>{reading?.available ? `${reading.durationMs || '<1'} ms` : '—'}</strong>
                  </div>
                </article>
              );
            })}
          </div>
          <div className="row controls">
            <div>{checked && <>Last checked {checked} UTC <span>·</span> </>}Refreshes every 30s</div>
            <button type="button" disabled={checking} onClick={refresh}>
              <RefreshCw />{checking ? 'Checking…' : 'Refresh'}
            </button>
          </div>
        </section>
      </main>}
    </>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
