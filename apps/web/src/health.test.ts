import { afterEach, expect, test, vi } from 'vitest';
import { readHealth, summary } from './health';

afterEach(() => {
  vi.unstubAllGlobals();
});

const online = { available: true, durationMs: 1 };

test('requires a complete health report before showing success', async () => {
  expect(summary().label).toBe('Checking services');
  vi.stubGlobal('fetch', async () => Response.json({ postgres: online, redis: online }));
  expect(summary(await readHealth()).label).toBe('All systems operational');
});

test('a dependency failure does not mark the responding API offline', async () => {
  const redis = { available: false, durationMs: 1500 };
  vi.stubGlobal('fetch', async () => Response.json({ postgres: online, redis }, { status: 503 }));
  const result = await readHealth();
  expect(summary(result).label).toBe('Service disruption');
  expect(result.api.available).toBe(true);
  expect(result.redis).toEqual(redis);
  expect(result.postgres).toEqual(online);
});

test('does not infer database or cache status from an invalid or failed API request', async () => {
  for (const fetcher of [
    () => Response.json({ postgres: online }),
    () => new Response('Bad Gateway', { status: 502 }),
    () => Promise.reject(new Error('Network error')),
  ]) {
    vi.stubGlobal('fetch', fetcher);
    const result = await readHealth();
    expect(summary(result).label).toBe('API unavailable');
    expect(result.postgres).toBeUndefined();
    expect(result.redis).toBeUndefined();
  }
});
