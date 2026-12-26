# PulseDeck Worker (Cloudflare Cron + D1)

Reliable, free-tier replacement for GitHub Actions' best-effort cron prober. Runs every 30 minutes (`*/30 * * * *`), probes all 5 services concurrently with confirmation retries, persists atomically to Cloudflare D1, dispatches GitHub Issue alerts through a retryable outbox, optionally commits a once-daily `state.json` snapshot to the `data` branch, and serves a cached `GET /v1/summary` matching PulseDeck's `ProbeState` v1 contract.

## 5-Step Deploy Guide

All commands run from `worker/`.

### 1. Install deps & create the D1 database

```bash
npm install
npx wrangler d1 create pulsedeck-db
```

Copy the returned `database_id` into `wrangler.toml`, replacing `REPLACE_WITH_D1_DATABASE_ID`.

### 2. Apply the D1 schema migration

```bash
npx wrangler d1 migrations apply pulsedeck-db --remote
```

*(Use `--local` instead for local testing.)*

### 3. Import existing Git history (one-time, idempotent)

Generate SQL from the live `data` branch `state.json` (drops retired services such as `seenbyai` and preserves `github_issue_number` and `last_ok_before`):

```bash
node scripts/import-git-history.mjs --out migrations/0002_seed_history.sql
npx wrangler d1 execute pulsedeck-db --remote --file=migrations/0002_seed_history.sql
```

*(You can also pass a local file path, e.g. `node scripts/import-git-history.mjs ../data/state.json`.)*

### 4. Configure secrets

```bash
# Fine-grained PAT with issues:write (plus contents:write if ENABLE_DAILY_GIT_EXPORT="true")
npx wrangler secret put GH_TOKEN

# Optional: Bearer token for authenticated on-demand POST /v1/probe runs
npx wrangler secret put MANUAL_TRIGGER_SECRET
```

### 5. Deploy Worker & point Vercel at it

```bash
npx wrangler deploy
```

Then set `PULSEDECK_API_URL` in your Vercel project to your Worker URL (e.g. `https://pulsedeck-prober.<your-subdomain>.workers.dev`).

## Endpoints

| Route | Auth | Purpose |
| --- | --- | --- |
| `GET /v1/summary` | Public (CORS `*`) | Canonical `ProbeState` v1 JSON (`source: "worker-d1"`, 90d samples, 120d true single-day `p50`/`p95`, last 50 closed + all open incidents). Cached `max-age=30, s-maxage=60, stale-while-revalidate=300`. |
| `GET /health` | Public (CORS `*`) | `{ ok, service, updatedAt, pendingNotifications }` |
| `POST /v1/probe` | `Authorization: Bearer <MANUAL_TRIGGER_SECRET>` | Trigger an immediate probe cycle on demand. Returns `503` if the secret is unset. |

## Reliability Notes

- **Confirmation retries:** Failed probes wait 15s and retry up to 3 total attempts before recording `DOWN`, eliminating transient network blips. Full response bodies are drained via `arrayBuffer()`, and mid-stream failures are classified as `body_error`.
- **Atomic writes first:** `probe_runs`, `observations`, `incidents`, and `notification_outbox` rows commit in a single `DB.batch()` transaction before any GitHub API call runs.
- **Retryable outbox:** If GitHub is down or `GH_TOKEN` is missing, probe history is never lost. Outbox rows retry up to 5 times while preserving `opened -> closed` ordering and linking `github_issue_number` directly on `incidents`.
- **Daily Git audit snapshot:** When `ENABLE_DAILY_GIT_EXPORT = "true"` and `GH_TOKEN` is set, the Worker writes `state.json` to the `data` branch at most once per UTC day (tracked in `meta.last_git_export_date`).
