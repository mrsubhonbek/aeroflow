import { useEffect, useState } from 'react';
import type { SimulationEvent } from '@aeroflow/shared';
import type { Feed } from './renderer';

// Overview and Live Map consume the same stream. Replay never opens it.
export function useSimulation() {
  const [feed, setFeed] = useState<Feed>();
  const [live, setLive] = useState(false);
  useEffect(() => {
    let socket: WebSocket;
    let retry: number;
    let stale: number;
    function connect() {
      socket = new WebSocket('/ws/simulation');
      socket.onmessage = ({ data }) => {
        const frame: SimulationEvent = JSON.parse(data);
        const received = performance.now();
        setFeed(last => {
          if (frame.type === 'snapshot') return { airport: frame.airport, frame, received, connectedAt: received };
          if (!last || frame.sequence <= last.frame.sequence) return last;
          return { ...last, frame, previous: last.frame, received };
        });
        setLive(true);
        clearTimeout(stale);
        stale = window.setTimeout(() => setLive(false), 3500);
      };
      socket.onclose = () => {
        setLive(false);
        retry = window.setTimeout(connect, 2000);
      };
    }
    connect();
    return () => {
      clearTimeout(retry);
      clearTimeout(stale);
      socket.onclose = socket.onmessage = null;
      socket.close();
    };
  }, []);
  return { feed, live, state: live ? 'Live' : feed ? 'Paused' : 'Connecting' };
}
