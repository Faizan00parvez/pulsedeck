<div align="center">

# PulseDeck

**Everything I ship, monitored in public.**

A live status page I built and operate like production: a Cloudflare Worker probes my sites every 30 minutes, commits results atomically to D1, opens and closes GitHub Issues on state transitions, and optionally snapshots `state.json` to the `data` branch once a day. Next.js on Vercel serves the dashboard with automatic fallback to GitHub when `PULSEDECK_API_URL` is unset.

**Live:** https://faizanxbuilds-status.vercel.app &nbsp;·&nbsp; **JSON API:** https://faizanxbuilds-status.vercel.app/api/status

![PulseDeck dashboard](public/screenshot-dashboard.png)

</div>

---

## How it works

```text
┌──────────┐    ┌─────────┐    ┌─────────┐    ┌─────────┐    ┌─────────┐
│ Schedule │───▶│  Probe  │───▶│  Store  │───▶│  Alert  │───▶│  Serve  │
└──────────┘    └─────────┘    └─────────┘    └─────────┘    └─────────┘
Cloudflare      Concurrent     Cloudflare     Retryable      Next.js ISR
Cron Trigger    HTTP checks    D1 batch       outbox →       on Vercel
(*/30 * * * *)  + 3x retries   (+ daily git)  GitHub Issues  (+ fallback)
```

| Stage | Primary path (Worker + D1) | Backup / fallback |
|-------|----------------------------|-------------------|
| **Schedule** | Cloudflare Worker Cron (`*/30 * * * *`) rounds timestamps down to a 30-minute UTC slot (`worker/wrangler.toml`, `worker/src/index.ts`). | `.github/workflows/probe.yml` runs on GitHub Actions at `:17` and `:47` UTC (best-effort scheduler). |
| **Probe** | All 5 services are checked concurrently with a 10s timeout; full response bodies are drained via `arrayBuffer()` so mid-stream failures fail cleanly as `body_error` (`worker/src/probe.ts`). | `scripts/probe.mjs` (zero-dependency Node prober) reads the same `config/services.json` catalog. |
| **Store** | `probe_runs`, `observations`, `incidents`, and `notification_outbox` commit in one atomic D1 `DB.batch()` transaction, keyed by `(service_slug, scheduled_slot)` to prevent duplicate checks (`worker/src/db.ts`). | Once per UTC day (when `ENABLE_DAILY_GIT_EXPORT="true"`), the Worker snapshots `state.json` to the orphan `data` branch; the backup workflow also commits `state.json` there. |
| **Alert** | Only state transitions emit alerts: `up → down` opens a GitHub Issue, `down → up` comments and closes it. A retryable outbox retries up to 5 times without losing observations (`worker/src/github.ts`). | `scripts/sync-issues.mjs` reconciles pending events stored in `events.json` on the `data` branch. |
| **Serve** | `GET /v1/summary` serves the canonical `ProbeState` v1 envelope. Next.js Server Components/ISR (`revalidate = 60`) validate it and refresh open tabs every minute (`lib/server-data.ts`). | When `PULSEDECK_API_URL` is unset or unreachable, the app falls back to the GitHub `data` branch (`raw.githubusercontent.com`), then to the bundled `data/state.json` snapshot. |

## Reliability & honest reporting

- **Confirmation retries:** A failed probe is retried up to **3 total attempts** before recording `DOWN` (15s retry delay in `worker/src/probe.ts`; 8s in the backup `scripts/probe.mjs`), filtering out transient network blips.
- **Slug-scoped incident IDs:** Incidents use `inc-<slug>-<timestamp>` IDs, link directly to their GitHub issue number when filed, and keep `lastOkBefore` so outages never collide across services.
- **Four fleet health states:** `operational` (all active services passing), `incident` (an active outage or open incident), `stale` (data older than 90m for `worker-d1` or 14h for `github-data`/`fallback`), and `unknown` (no samples yet). Individual services resolve to `operational`, `down`, `stale`, or `unknown`.
- **Success rate vs. coverage:** Uptime percentages strictly measure *passed checks ÷ recorded checks*. Separately, 7-day coverage compares *completed probe runs ÷ expected 30-minute slots* alongside the measured median gap between runs, so skipped or delayed schedules are never disguised as 100% reliability.

## What it monitors

Defined in [`config/services.json`](config/services.json):

| Service | URL | Why |
|---------|-----|-----|
| Portfolio | faizanxbuilds.github.io | My DevOps & cloud portfolio site |
| GREET Teacher Training College | greetteachertrainingcollege.in | Production college website I built and maintain |
| DeployWatch | faizanxbuilds.github.io/DeployWatch/ | Kubernetes delivery watcher (Flask, Docker, Helm, ArgoCD) |
| Slip 025 | checkout-incident-lab.vercel.app | Checkout tracing lab |
| Holdpoint | faizan00parvez.github.io/holdpoint/ | Canary rollout replay |

[Run the incident drill](https://faizanxbuilds-status.vercel.app/demo) to walk through simulated probe results and inspect how an incident opens and resolves.

## Worker + D1 setup & history backfill

See **[`worker/README.md`](worker/README.md)** for the 5-step Cloudflare Worker deployment guide:

- Provisioning `pulsedeck-db` and applying `worker/migrations/0001_init.sql`.
- Backfilling existing Git `data` branch history with [`worker/scripts/import-git-history.mjs`](worker/scripts/import-git-history.mjs) (idempotent, drops retired services, preserves GitHub issue links).
- Configuring `GH_TOKEN`, optional `MANUAL_TRIGGER_SECRET`, and `PULSEDECK_API_URL` on Vercel.
- Endpoint contracts: `GET /v1/summary`, `GET /health`, and authenticated `POST /v1/probe`.

## Run it yourself

```bash
npm install
npm test           # run Node test suite (tests/*.test.mjs)
npm run dev        # site at http://localhost:3000 (uses GitHub data branch / fallback)
npm run probe      # run the backup prober once locally (writes data/state.json)
```

To typecheck the Worker locally:

```bash
cd worker && npm install && npx tsc --noEmit
```

## Project structure

```text
pulsedeck/
├── app/
│   ├── api/status/route.ts    # Public JSON endpoint (/api/status)
│   ├── architecture/          # Interactive 5-stage pipeline & design decisions
│   ├── demo/                  # Interactive incident drill & replay
│   ├── incidents/             # Filterable incident history
│   ├── services/[slug]/       # Per-service detail, uptime bars & latency chart
│   ├── globals.css
│   ├── layout.tsx
│   └── page.tsx               # System overview (/)
├── components/
│   ├── OverviewClient.tsx     # Live-refreshing overview layout & metrics
│   ├── IncidentsClient.tsx    # Filterable incident timeline UI
│   ├── ProbeRaster.tsx        # 7-day probe raster at real check timestamps
│   ├── LatencyChart.tsx       # Hand-rolled SVG latency chart (p50/p95)
│   ├── ArchitectureDiagram.tsx# Interactive 5-stage pipeline explorer
│   ├── UptimeBars.tsx         # 90-day daily uptime bars
│   ├── Nav.tsx · Proof.tsx · Status.tsx · ui.tsx
│   └── format.ts · incident.ts · useClock.ts
├── config/
│   └── services.json          # Shared service catalog
├── data/
│   └── state.json             # Bundled fallback snapshot
├── lib/
│   ├── server-data.ts         # Worker → GitHub data branch → fallback loader
│   ├── data.ts                # Client live-refresh hook
│   ├── probe-state.mjs        # Shared runtime ProbeState v1 validator
│   ├── services.ts            # Service registry & source URLs
│   ├── stats.ts               # Health states, uptime windows, coverage & gaps
│   └── types.ts               # Shared TypeScript contracts
├── worker/                    # Primary Cloudflare Worker + D1 prober & API
│   ├── migrations/0001_init.sql
│   ├── scripts/import-git-history.mjs
│   ├── src/                   # index, probe, db, github, summary, services
│   ├── wrangler.toml
│   └── README.md              # Worker + D1 deploy guide & history backfill
├── scripts/
│   ├── probe.mjs              # Backup GitHub Actions prober (zero deps)
│   └── sync-issues.mjs        # Backup incident → GitHub Issue sync
├── tests/
│   └── stats.test.mjs         # Node test suite for health, stats & validation
└── .github/workflows/
    ├── probe.yml              # Backup scheduled workflow (cron 17,47)
    └── ci.yml                 # Lint + build on push and pull requests
```

---

<div align="center">

Built and operated by [Faizan Parvez](https://github.com/Faizan00parvez) · DevOps & Cloud Engineer

</div>
