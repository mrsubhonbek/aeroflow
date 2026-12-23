# AeroFlow

An interactive airport operations demo. Follow aircraft on the apron, reassign a stand with another dispatcher watching, then inspect the decision in the recorded simulation.

![AeroFlow overview with live stand occupancy, fleet activity and service health](docs/images/overview.png)

## Run locally

From the repository root, with Docker running and a recent Docker Compose plugin:

```sh
docker compose up --build --wait --wait-timeout 90
```

Open **[http://127.0.0.1:3000](http://127.0.0.1:3000)** in a WebGL-capable browser. No host Node.js installation, account, API key or manual seed step is required. The first build needs access to the base images and npm packages. Only the app port is published, on loopback. `docker compose ps` should show `app`, `postgres` and `redis` as healthy. See **System status** or `docker compose logs app` if startup fails.

- If port 3000 is taken, set `AEROFLOW_PORT=13000` in your shell before starting and use port 13000 in the URL.
- `docker compose down` stops the stack and keeps PostgreSQL history. Starting again resumes the last saved frame.
- For a fresh demo without deleting history, start with a different Compose project name, e.g. `docker compose -p aeroflow-tour up --build --wait --wait-timeout 90` after stopping the other stack. Use the same `-p` when stopping it.

This is a shared, simulated workspace with a single simulation writer, not a production airport system. It uses synthetic flights, local development credentials and no authentication. Do not expose it publicly.

## Two-dispatcher walkthrough

Start with a **fresh project**. Open the app in two separate browser profiles, A and B. The airport clock shows real UTC; **Model time** is the simulation clock. Every committed step advances it by 10 seconds, roughly once per real second. The first run starts at 08:00 UTC on 1 January 2026.

![Captured two-session walkthrough: map, conflict, corrected drop, peer update, analytics and replay](docs/images/dispatch.gif)

The GIF uses actual browser captures with edited timing. The following actions work without waiting for a full simulation cycle.

1. **A — Overview → Explore airfield.** Compare occupied stands with **Live Map**. Select an aircraft, zoom, drag the map and use **Fit airport**. Flight details show the last committed position; the marker interpolates between steps.
2. **Both — Schedule.** In A use **Flight Schedule** on the map. In B choose **Schedule** from the navigation. Search for `BA284` in both. Leave B on that result.
3. **A — Timeline.** Click `A01` in the **Stand** column. Drag the `BA284` reservation vertically onto `A02`. If the reservation wraps around the 80-minute Gantt cycle, either segment represents the same booking. **Both** sessions show the overlap with `LH410`. The assignment stays `A01`.
4. **A — Correct the conflict.** Drag the same reservation to `A05`. B should now show `A05` without a refresh, with the filter intact and no conflict. **Assigned to** is an alternative to dragging. Fuel trucks and tugs have their own lanes.
5. **B — Live Map.** Leave this session running. **A — Analytics.** With just the two moves above, expect one accepted change and one rejected resource overlap. Utilization is measured from elapsed intervals, not proposed moves. Use **Refresh** to include more history.
6. **A — Review dispatch history.** Use **Next dispatch** in the dispatch log to locate the rejection and correction. Actions can share a step. Compare **Frame plan** and **After edits**, then advance one frame. Use the time slider, enter a UTC model time and press **Go**, or **Play** and pause. B continues moving independently. Replay ends at the recording boundary captured when you opened it; reopen to include later frames.

### Screens

| Live Map | Flight Schedule |
|---|---|
| [![Live aircraft and ground vehicles](docs/images/map.png)](docs/images/map.png) | [![Virtualized flight assignments](docs/images/schedule.png)](docs/images/schedule.png) |
| **Resource Timeline** | **Analytics** |
| [![Stand reservations on the repeating Gantt](docs/images/timeline.png)](docs/images/timeline.png) | [![Recorded decisions and busy time](docs/images/analytics.png)](docs/images/analytics.png) |
| **Event Replay** | **System status** |
| [![Recorded frame with an accepted dispatch](docs/images/replay.png)](docs/images/replay.png) | [![API and connectivity checks](docs/images/status.png)](docs/images/status.png) |

## Architecture

```mermaid
flowchart LR
    A[Dispatcher A] <-->|HTTP and WebSocket| API[NestJS API and static web app]
    B[Dispatcher B] <-->|HTTP and WebSocket| API
    A <-->|Search and sort| W[Dedicated Web Worker]
    API -->|Validate and commit moves| DB[(PostgreSQL)]
    API -->|Run one simulation clock| Engine[Flight and vehicle engine]
    Engine -->|Append complete frames| DB
    DB -->|Plans, analytics and replay| API
    API -->|Notify after commit| Redis[(Redis Pub/Sub)]
    Redis -->|Invalidate schedule| API
```

- **Browser:** React and TypeScript, built with Vite. Live Map and Event Replay share one PixiJS WebGL renderer implementation. Only Overview and Live Map subscribe to `/ws/simulation`. A snapshot establishes geometry and current state; subsequent frames carry the moving entities.
- **Dispatch:** `GET /api/schedule` reads the current plan. `PATCH /api/schedule` carries a flight, resource kind, target and expected version. Simulation ticks and edits share a PostgreSQL transaction lock. The server checks the version and overlapping intervals across cycle boundaries. A rejected edit returns `409` (`overlap` or `stale`) and is recorded without advancing the plan version.
- **Collaboration:** Redis channel `aeroflow:schedule` signals committed changes and rejections. The API reads back authoritative state and broadcasts via `/ws/schedule`. Periodic reconciliation and a fresh read on reconnect recover missed notifications. Clients ignore older versions and older rejection IDs.
- **History:** `GET /api/analytics` covers the last 80 model minutes or the available portion. Each completed interval uses its starting frame. A vehicle is busy while approaching, working or returning. Movement, occupancy and dispatch decisions come from PostgreSQL, not the forecast table. `GET /api/replay` captures the action log and last frame number; `/api/replay/frames?from=0` reads up to 60 frames at a time. A time between ticks selects the preceding frame. Edits recorded **after** frame N affect frame N+1, in commit order. Playback never sends writes or advances the server clock.

## Flight Schedule benchmark

**100,000 rotations = 8 operational + 99,992 read-only forecasts.** Each rotation pairs an arrival and a departure. The forecast extends the operational plan with a repeating synthetic daily program; it is not 100,000 simulated aircraft or 100,000 database rows. A dedicated worker indexes, filters and sorts the full set and transfers a `Uint32Array` of indices. The page renders only the visible rows plus up to seven on either side.

To reproduce, leave the production Compose stack running. In another shell at the repository root, use Node.js 22.12+ and npm. Set the same `AEROFLOW_PORT` if you changed it. Do not run smoke tests or edit the plan during measurement.

```sh
npm ci
npx playwright install --with-deps chromium --only-shell
node scripts/benchmark.mjs
```

**Example local run:** Linux on WSL2, Intel Core 5 210H, 8 logical CPUs and 23 GiB visible, Node 22.22.1, Playwright 1.66.1, headless Chromium 161.0.8219.4, 1440 × 940 CSS pixels, DPR 1. No artificial throttling. Click to first visible row: **151.34 ms**, one observation including Playwright overhead.

| Start offset (CSS px) | FPS | Frame p95 | Max mounted rows | Uncovered samples |
|---:|---:|---:|---:|---:|
| 0 | 60.00 | 16.7 ms | 24 | 0 |
| 3,400,000 | 60.00 | 16.7 ms | 24 | 0 |
| 6,700,000 | 60.00 | 16.7 ms | 24 | 0 |

The script warms up for five frames at each offset, then drives `scrollTop` at 2,000 CSS px/s for five seconds. FPS is `requestAnimationFrame` intervals divided by elapsed seconds (301 intervals per run). It measures main-thread cadence, **not** physical display presentation or WebGL throughput. Viewport coverage is sampled from the first and last mounted data rows.

| Interaction, median / p95 (ms) | First animation frame | DOM update | Display proxy |
|---|---:|---:|---:|
| Filter | 7.35 / 11.80 | 13.75 / 18.50 | 38.40 / 42.40 |
| Sort | 13.45 / 14.20 | 45.05 / 79.00 | 63.80 / 108.30 |

Ten search changes including clearing the field, then ten sort-direction changes by inbound flight on the full set. Times start at the input or click event timestamp. DOM update means `aria-busy` returned to `false`; the display proxy is the second animation frame after that mutation, not INP. With ten samples the nearest-rank p95 is the maximum. No main-thread long tasks were observed during these scrolls or queries. Results vary with host load: a separate development run recorded 59.01–59.80 FPS, a 135.65 ms median sort update and one 187 ms long task.

| Retained JS heap (MiB) | Page | Schedule worker |
|---|---:|---:|
| Overview | 2.33 | — |
| Schedule ready | 2.95 | 7.21 |
| After scrolling | 3.38 | 7.21 |
| After queries | 3.96 | 7.19 |
| Back on Overview | 3.85 | — |

The script requests garbage collection and reads Chromium's `Runtime.getHeapUsage` separately for the page and worker. It reports backing storage separately (0.86 MiB on the open page) and checks that the worker exits. These are retained snapshots, not peak memory, GPU usage or process RSS.

## Verification

The [GitHub Actions workflow](.github/workflows/ci.yml) defines checks for pushes and pull requests. The following is a **local** reproduction, not a claim about a hosted run. Use a disposable project and a free port, since the browser tests perform real dispatches and leave recorded history. Run from a clean source directory:

```sh
export COMPOSE_PROJECT_NAME=aeroflow-check AEROFLOW_PORT=13008
npm ci
npm run typecheck
npm test
npm run build
npx playwright install --with-deps chromium --only-shell
docker compose up --build --wait --wait-timeout 90
npm run smoke
docker compose down
```

For a focused two-session run, use `npm run smoke -- tests/map.spec.ts -g 'two dispatchers follow'` while the test stack is running. For repeated WebGL checks use `npm run smoke -- tests/map.spec.ts -g 'picks aircraft' --repeat-each=3 --workers=1`. Headless rendering speed depends on the host. On failure inspect `docker compose logs` before stopping the stack. Only for a disposable project, `docker compose down --volumes` also deletes its database.
