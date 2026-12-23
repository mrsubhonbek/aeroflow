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
- `docker compose down` stops the stack and keeps PostgreSQL history. Starting the same project again resumes the last saved frame with the committed plan, including individual booking changes.
- For a fresh demo without touching a running stack, use a new project name and a free port, e.g. `AEROFLOW_PORT=13000 docker compose -p aeroflow-tour up --build --wait --wait-timeout 90`. Open `http://127.0.0.1:13000` and use `docker compose -p aeroflow-tour down` to stop that project.

This is a shared, simulated workspace with a single simulation writer, not a production airport system. It uses synthetic flights, local development credentials and no authentication. Do not expose it publicly.

## Two-dispatcher walkthrough

Start with a **fresh project**. Open the app in two separate browser profiles, A and B. The airport clock shows real UTC; **Model time** is the simulation clock. Every committed step advances it by 10 seconds, roughly once per real second. The first run starts at 08:00 UTC on 1 January 2026.

![Two sessions: a stand conflict on the daily timeline, a corrected booking, the peer update, Analytics and Replay](docs/images/dispatch.gif)

The GIF uses actual browser captures with edited timing. The following actions work without waiting for a full simulation cycle.

1. **A — Overview → Explore airfield.** Compare occupied stands with **Live Map**. Select an aircraft, zoom, drag the map and use **Fit airport**. Flight details show the last committed position; the marker interpolates between steps.
2. **Both — Schedule.** In A use **Flight Schedule** on the map. In B choose **Schedule** from the navigation. Search for `BA284` in both. Leave B on that result.
3. **A — Timeline.** Click `A01` in the **Stand** column. Check that the selected `BA284` card reads **08:06:10 – 08:38:10 UTC**. Before it ends, drag its middle onto the pinned `A02` row label. **Both** sessions report a conflict with `LH410`. The blocking booking is highlighted; `BA284` stays on `A01`.
4. **A — Correct the conflict.** Drag the same card onto the `A05` label, or use **Assigned to**. B should see `A05` without refreshing or losing the filter. Scroll right in A: the next `BA284` stand booking at **09:26:10** is still on `A01`.
5. **B — Live Map.** Leave this session running. **A — Analytics.** With just the two moves above, expect one accepted change and one rejected resource overlap. Utilization is measured from elapsed intervals, not proposed moves. Use **Refresh** to include more history.
6. **A — Review dispatch history.** Use **Next dispatch** to find the rejection and correction. The log shows the booking ID and UTC intervals: **Proposed** for the rejection, **After** for the accepted edit. Actions can share a step. Compare **Frame plan** and **After edits**, then advance one frame. B continues moving independently. Replay ends at the recording boundary captured when you opened it; reopen to include later frames.

### Edit one visit on the Resource Timeline

The timeline covers the current **UTC model day**, 00:00–24:00, in **288 five-minute cells**. Scroll horizontally to find another visit. The resource names stay pinned. At midnight the day changes automatically. A booking that crosses midnight is clipped at the edge; the footer shows its full interval and the day offset.

| Gesture | Result |
|---|---|
| Drag the middle left or right | Move the interval without changing its duration. One cell shifts **both** times by five minutes; `09:26:10` becomes `09:21:10` or `09:31:10`, not a rounded clock time. |
| Drag vertically or diagonally | Change the resource, or change resource and time in one drop. Drop on a pinned row label to change only the resource. |
| Drag the left or right edge | Change just the start or end. There are no separate handles, even on a four-minute tug card. Minimum durations: **stand 32 min**, **fuel truck 18 min**, **tug 4 min**. |
| Press **Esc** during a drag | Cancel the preview. Only a drop submits an edit. |

Try a later `BA284` visit whose landing is still in the future. Moving its stand in time shifts that visit's fuel and tug bookings together. Switch to **Fuel trucks** or **Tugs** to check them. Resizing the stand does **not** move those bookings. Vehicle intervals include one minute each for approach and return. The server checks that work still fits in order, resources are free and the aircraft is available between visits.

An **Upcoming** booking can be moved or resized, but an edit cannot rewrite a phase that has already started. **Active** bookings allow resource changes only; **Completed** bookings are read-only. If the operation starts during a drag, the preview is cancelled. Editing a later visit does not reroute the aircraft on the Live Map until that visit's landing begins.

### Screens

| Live Map | Flight Schedule |
|---|---|
| [![Live aircraft and ground vehicles](docs/images/map.png)](docs/images/map.png) | [![Virtualized flight assignments](docs/images/schedule.png)](docs/images/schedule.png) |
| **Resource Timeline** | **Analytics** |
| [![Individual stand bookings on the daily UTC timeline](docs/images/timeline.png)](docs/images/timeline.png) | [![Recorded decisions and busy time](docs/images/analytics.png)](docs/images/analytics.png) |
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
- **Dispatch:** `GET /api/schedule` returns the plan version, model time and `day.bookings`. Send `PATCH /api/schedule` with `{ bookingId, version, edit }` using the booking's `id` and the version seen at pickup. For example, `edit` can be `{"type":"move","steps":1,"resourceId":"A05"}` or `{"type":"resize","edge":"end","steps":1}`. Steps are signed five-minute offsets. Omit `resourceId` to keep the resource; use zero steps for a resource-only move. The ID stays tied to the original arrival. The old series-wide PATCH is no longer accepted.
- **Collaboration:** Simulation ticks and edits share a PostgreSQL transaction lock. A rejected edit returns `409` (`overlap`, `stale` or `infeasible`) and is recorded without advancing the plan version. Redis channel `aeroflow:schedule` signals decisions. The API broadcasts committed state via `/ws/schedule`, including changes of visit, booking eligibility and UTC day even at the same version. Periodic reconciliation and a fresh read on reconnect recover missed notifications.
- **History:** `GET /api/analytics` covers the last 80 model minutes or the available portion. Each completed interval uses its starting frame. A vehicle is busy while approaching, working or returning. Movement, occupancy and dispatch decisions come from PostgreSQL, not the forecast table. `GET /api/replay` captures the action log and last frame number; `/api/replay/frames?from=0` reads up to 60 frames at a time. A time between ticks selects the preceding frame. Edits recorded **after** frame N affect frame N+1, in commit order. Playback never sends writes or advances the server clock.

## Flight Schedule benchmark

**100,000 rotations = 8 operational + 99,992 read-only forecasts.** Each rotation pairs an arrival and a departure. Operational rows show the times and resources of the actual visit. Links open that visit's booking if it intersects the displayed day. The forecast uses the repeating base plan, not individual edits; it is not 100,000 simulated aircraft or 100,000 database rows. A dedicated worker indexes, filters and sorts the full set and transfers a `Uint32Array` of indices. The page renders only the visible rows plus up to seven on either side.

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
