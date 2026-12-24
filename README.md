<h1 align="center">
  <img src="apps/web/public/mark.svg" width="64" alt=""><br>
  AeroFlow
</h1>

<p align="center">
  <strong>Airport Operations Platform</strong><br>
  Real-time airport operations. One unified workspace.
</p>

<p align="center">
  <a href="#demo">Demo</a>&nbsp;·&nbsp;<a href="#quick-start">Quick Start</a> ·
  <a href="#architecture">Architecture</a>&nbsp;·&nbsp;<a href="#performance">Performance</a>
</p>

![AeroFlow operations overview with the UTC clock, occupied stands, active ground vehicles and service health](docs/images/overview.png)

## Demo

**Two dispatchers, one stand conflict.** Dispatcher A tries to move BA284 to A02, but LH410 already has the stand. Both dispatchers see the rejection. A chooses A05 instead, and B’s filtered schedule updates without a refresh.

![Dispatcher A moves BA284 from A01 to A05 after a conflict on A02. Dispatcher B sees the new stand, and Analytics and Replay show both decisions.](docs/images/dispatch.gif)

*Captured in two browser sessions with edited timing. [Run the simulation locally](#quick-start) and follow the [two-dispatcher walkthrough](#technical-documentation).*

## Key Features

- **Follow a turnaround.** Select an aircraft on the Live Map and track its route from landing to departure alongside fuel trucks and tugs.
- **Dispatch one visit at a time.** Open a flight’s stand booking from the schedule. Move or resize it on the daily timeline without changing later visits.
- **Resolve conflicts together.** See which booking blocks a move. Other dispatchers receive the decision while keeping their own search filters.
- **Review the shift.** Compare resource utilization with accepted and rejected edits. Step through recorded frames without interrupting the live simulation.

## Product Gallery

**Resource Timeline** · The card shows arrival and departure. The bar spans the time booked on the stand.

[![Stand timeline with BA284 and BA285 selected on A01, status icons on each booking and the exact stand interval below](docs/images/timeline.png)](docs/images/timeline.png)

| Operations Overview | Live Map |
|:---:|:---:|
| [![Eight stands with their current flights and counts of active ground vehicles](docs/images/overview.png)](docs/images/overview.png) | [![Aircraft positions on the apron and taxiways with details for the selected flight](docs/images/map.png)](docs/images/map.png) |
| **Flight Schedule** | **Analytics** |
| [![Paired arrivals and departures with aircraft, stand, fuel truck and tug assignments](docs/images/schedule.png)](docs/images/schedule.png) | [![Dispatch decisions and busy time by stand, fuel truck and tug](docs/images/analytics.png)](docs/images/analytics.png) |
| **Event Replay** | **System Status** |
| [![Recorded airfield frame alongside the accepted BA284 reassignment from A01 to A05](docs/images/replay.png)](docs/images/replay.png) | [![Connectivity checks and response times for the operations API, PostgreSQL and Redis](docs/images/status.png)](docs/images/status.png) |

## Tech Stack

| Layer | Technologies |
|---|---|
| Web app | React, TypeScript, Vite |
| Map and schedule | PixiJS, WebGL, Web Workers |
| API and simulation | Node.js, NestJS, WebSocket |
| History and notifications | PostgreSQL, Redis Pub/Sub |
| Delivery and testing | Docker Compose, GitHub Actions, Vitest, Playwright |

## Architecture

```mermaid
flowchart TD
    A[Dispatcher A] <-->|HTTP + WebSocket| API[NestJS API]
    B[Dispatcher B] <-->|HTTP + WebSocket| API
    API -->|Run one clock| Sim[Simulation engine]
    Sim -->|Save frames| DB[(PostgreSQL)]
    API <-->|Plan and history| DB
    API -->|After commit| Bus[(Redis Pub/Sub)]
    Bus -->|Notify| API
```

NestJS serves the web app and runs a single simulation clock. PostgreSQL holds the plan, simulation frames and dispatch history. When Redis signals a decision, the API reads the committed schedule and sends it to connected browsers.

## Performance

The Flight Schedule contains **100,000 rotations**: **8 operational** and **99,992 read-only forecasts**. Each rotation pairs an arrival with a departure. A Web Worker handles search and sorting while the browser renders just the rows in and around the viewport.

| Local schedule benchmark | Result |
|---|---:|
| Click to first visible row | 141.05 ms |
| Median filter update | 9.50 ms |
| Median sort update | 39.45 ms |
| Peak mounted rows | 24 |
| Samples with visible gaps | 0 |

In one headless Chromium run on WSL2 at 1440 × 940, all three scroll tests averaged **60.00 FPS**. This measures `requestAnimationFrame` timing, not display output or WebGL performance. Results vary by machine and load. See [Technical Documentation](#technical-documentation) for the method and full results.

## Quick Start

With Docker running and a recent Docker Compose plugin, run **one command** from the repository root:

```sh
docker compose up --build --wait --wait-timeout 90
```

Open **[http://127.0.0.1:3000](http://127.0.0.1:3000)** in a WebGL-capable browser. The first build downloads base images and npm packages. No host Node.js installation, account, API key or manual seed step is required.

> **Local demo only.** AeroFlow uses synthetic flights, shared data and development credentials. There is **no authentication**. Only the app port is published, on loopback. Do not expose this stack publicly or use it for real airport operations.

`docker compose down` stops the stack **without deleting history**. Restarting the same project resumes the last saved frame and committed plan, including individual booking changes.

## Technical Documentation

<details>
<summary><strong>Local setup and troubleshooting</strong></summary>

`docker compose ps` should show `app`, `postgres` and `redis` as healthy. Check **System status** or `docker compose logs app` if startup fails. If port 3000 is taken, set `AEROFLOW_PORT=13000` in your shell before starting and use port 13000 in the URL.

For a fresh walkthrough alongside an existing stack, choose an unused project name and a free port. For example, in a POSIX shell:

```sh
AEROFLOW_PORT=13000 docker compose -p aeroflow-tour up --build --wait --wait-timeout 90
```

Open `http://127.0.0.1:13000`. Stop only that project with `docker compose -p aeroflow-tour down`. A different port alone does not give you a new PostgreSQL volume.

</details>

<details>
<summary><strong>Two-dispatcher walkthrough</strong></summary>

Start with a **fresh project**. Open the app in two separate browser profiles, A and B. The airport clock shows real UTC; **Model time** is the simulation clock. Every committed step advances it by 10 seconds, roughly once per real second. The first run starts at 08:00 UTC on 1 January 2026.

1. **A — Overview → Explore airfield.** Compare occupied stands with **Live Map**. Select an aircraft, zoom, drag the map and use **Fit airport**. Flight details show the last committed position; the marker interpolates between steps.
2. **Both — Schedule.** In A use **Flight Schedule** on the map. In B choose **Schedule** from the navigation. Search for `BA284` in both. Leave B on that result.
3. **A — Timeline.** Click `A01` in the **Stand** column. The card shows **ARR BA284 · 07:58:10** and **DEP BA285 · 08:46:10** UTC. The **Booking** field in the bottom panel shows the shorter stand interval: **08:06:10–08:38:10 UTC**. Before that booking ends, drag the middle of the card onto the pinned `A02` row label. Both sessions report a conflict with `LH410`. The timeline highlights the blocking booking; `BA284` stays on `A01`.
4. **A — Correct the conflict.** Drag the same card onto the `A05` label, or use **Assigned to**. B should see `A05` without refreshing or losing the filter. Scroll right in A: the next `BA284` stand booking at **09:26:10** is still on `A01`.
5. **B — Live Map.** Leave this session running. **A — Analytics.** With just the two moves above, expect one accepted change and one rejected resource overlap. Utilization is measured from elapsed intervals, not proposed moves. Use **Refresh** to include more history.
6. **A — Review dispatch history.** Use **Next dispatch** to find the rejection and correction. The log shows the booking ID and UTC intervals: **Proposed** for the rejection, **After** for the accepted edit. Actions can share a step. Compare **Frame plan** and **After edits**, then advance one frame. B continues moving independently. Replay ends at the recording boundary captured when you opened it; reopen to include later frames.

</details>

<details>
<summary><strong>Resource Timeline and booking rules</strong></summary>

The timeline covers the current **UTC model day**, 00:00–24:00, in **288 five-minute cells**. Scroll horizontally to find another visit. The resource names stay pinned. At midnight the day changes automatically. A booking that crosses midnight is clipped at the edge; the footer shows its full interval and the day offset.

| Gesture | Result |
|---|---|
| Drag the middle left or right | Move the interval without changing its duration. One cell shifts **both** times by five minutes; `09:26:10` becomes `09:21:10` or `09:31:10`, not a rounded clock time. |
| Drag vertically or diagonally | Change the resource, or change resource and time in one drop. Drop on a pinned row label to change only the resource. |
| Drag the left or right edge | Change just the start or end. There are no separate handles, even on a four-minute tug card. Minimum durations: **stand 32 min**, **fuel truck 18 min**, **tug 4 min**. |
| Press **Esc** during a drag | Cancel the preview. Only a drop submits an edit. |

Try a later `BA284` visit whose landing is still in the future. Moving its stand in time shifts that visit's fuel and tug bookings together. Switch to **Fuel trucks** or **Tugs** to check them. Resizing the stand does **not** move those bookings. Vehicle intervals include one minute each for approach and return. The server checks that work still fits in order, resources are free and the aircraft is available between visits.

The **pencil** marks an **Upcoming** booking. It can be moved or resized, but an edit cannot rewrite a phase that has already started. **Active** bookings (vertical arrows) allow resource changes only; **Completed** bookings (lock) are read-only. If the operation starts during a drag, the preview is cancelled. Editing a later visit does not reroute the aircraft on the Live Map until that visit's landing begins.

</details>

<details>
<summary><strong>API and WebSocket streams</strong></summary>

Live Map and Event Replay share a PixiJS WebGL renderer. Only Overview and Live Map subscribe to `/ws/simulation`. A snapshot establishes geometry and current state; subsequent frames carry the moving entities.

**Dispatch.** `GET /api/schedule` returns the plan version, model time, `visitTimes` and `day.bookings`. Send `PATCH /api/schedule` with `{ bookingId, version, edit }` using the booking’s `id` and the version seen at pickup. The ID stays tied to the original arrival. The old series-wide PATCH is no longer accepted.

| Example `edit` | Effect |
|---|---|
| `{"type":"move","steps":0,"resourceId":"A05"}` | Change the resource only |
| `{"type":"move","steps":1,"resourceId":"A05"}` | Move five minutes later and change the resource |
| `{"type":"resize","edge":"end","steps":1}` | Extend the booking by five minutes |

Steps are signed five-minute offsets. Omit `resourceId` to keep the resource. Malformed requests return `400`. Simulation ticks and edits share a PostgreSQL transaction lock. A conflict returns `409` (`overlap`, `stale` or `infeasible`) and is recorded without advancing the plan version.

**Collaboration.** The Redis channel `aeroflow:schedule` signals decisions. The API broadcasts committed state via `/ws/schedule`, including changes of visit, booking eligibility and UTC day even at the same version. Periodic reconciliation and a fresh read on reconnect recover missed notifications.

**Analytics.** `GET /api/analytics` covers the last 80 model minutes or the available portion. Each completed interval uses its starting frame. A vehicle is busy while approaching, working or returning. Movement, occupancy and dispatch decisions come from PostgreSQL, not the forecast table.

**Replay.** `GET /api/replay` captures the action log and last frame number. `GET /api/replay/frames?from=0` reads up to 60 frames at a time. A time between ticks selects the preceding frame. Accepted edits recorded **after** frame N affect frame N+1, in commit order. Playback never sends writes or advances the server clock.

</details>

<details>
<summary><strong>Flight Schedule benchmark</strong></summary>

Operational rows show the times and resources of the actual visit. Links open that visit's booking if it intersects the displayed day. Forecasts use the repeating base plan, not individual edits. The 100,000 rows do not represent 100,000 simulated aircraft or database records.

A dedicated worker indexes, filters and sorts the full set and transfers a `Uint32Array` of indices. The page renders only the visible rows plus up to seven on either side.

To reproduce the [benchmark](scripts/benchmark.mjs), leave the production build running in Compose. In another shell at the repository root, use Node.js 22.12+ and npm. Set the same `AEROFLOW_PORT` if you changed it. Do not run smoke tests or edit the plan during measurement.

```sh
npm ci
npx playwright install --with-deps chromium --only-shell
node scripts/benchmark.mjs
```

**Example local run:** Linux on WSL2, Intel Core 5 210H, 8 logical CPUs and 23 GiB visible, Node 22.22.1, Playwright 1.66.1, headless Chromium 161.0.8219.4, 1440 × 940 CSS pixels, DPR 1. No artificial throttling. Click to first visible row: **141.05 ms**, one observation including Playwright overhead.

| Start offset (CSS px) | FPS | Frame p95 | Max mounted rows | Uncovered samples |
|---:|---:|---:|---:|---:|
| 0 | 60.00 | 16.7 ms | 24 | 0 |
| 3,400,000 | 60.00 | 16.7 ms | 24 | 0 |
| 6,700,000 | 60.00 | 16.8 ms | 24 | 0 |

The script warms up for five frames at each offset, then drives `scrollTop` at 2,000 CSS px/s for five seconds. FPS is `requestAnimationFrame` intervals divided by elapsed seconds (301 intervals per run). It measures main-thread cadence, **not** physical display presentation or WebGL throughput. Viewport coverage is sampled from the first and last mounted data rows.

| Interaction, median / p95 (ms) | First animation frame | DOM update | Display proxy |
|---|---:|---:|---:|
| Filter | 4.55 / 11.40 | 9.50 / 16.60 | 35.95 / 38.10 |
| Sort | 11.75 / 14.30 | 39.45 / 45.80 | 62.60 / 75.20 |

Ten search changes including clearing the field, then ten sort-direction changes by inbound flight on the full set. Times start at the input or click event timestamp. DOM update means `aria-busy` returned to `false`; the display proxy is the second animation frame after that mutation, not INP. With ten samples the nearest-rank p95 is the maximum. No main-thread long tasks were observed during these scrolls or queries. Results vary with host load: a separate development run recorded 59.01–59.80 FPS, a 135.65 ms median sort update and one 187 ms long task.

| Retained JS heap (MiB) | Page | Schedule worker |
|---|---:|---:|
| Overview | 2.34 | — |
| Schedule ready | 3.06 | 7.21 |
| After scrolling | 3.45 | 7.21 |
| After queries | 4.03 | 7.20 |
| Back on Overview | 3.86 | — |

The script requests garbage collection and reads Chromium's `Runtime.getHeapUsage` separately for the page and worker. It reports backing storage separately (0.88 MiB on the open page) and checks that the worker exits. These are retained snapshots, not peak memory, GPU usage or process RSS.

</details>

<details>
<summary><strong>Verification and browser checks</strong></summary>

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

</details>
