-- PulseDeck Worker D1 schema (Option A: Cron + D1 Observability Backend)

CREATE TABLE IF NOT EXISTS probe_runs (
  slot TEXT PRIMARY KEY,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  trigger_type TEXT NOT NULL,
  services_checked INTEGER NOT NULL DEFAULT 0,
  failures INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS observations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  service_slug TEXT NOT NULL,
  scheduled_slot TEXT NOT NULL,
  probed_at INTEGER NOT NULL,
  ok INTEGER NOT NULL,
  latency_ms INTEGER NOT NULL,
  http_code INTEGER NOT NULL,
  error_reason TEXT,
  attempts INTEGER NOT NULL DEFAULT 1,
  UNIQUE(service_slug, scheduled_slot)
);

CREATE INDEX IF NOT EXISTS idx_observations_slug_probed_at
  ON observations(service_slug, probed_at DESC);

CREATE INDEX IF NOT EXISTS idx_observations_probed_at
  ON observations(probed_at DESC);

CREATE TABLE IF NOT EXISTS incidents (
  id TEXT PRIMARY KEY,
  service_slug TEXT NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  last_ok_before TEXT,
  failed_checks INTEGER NOT NULL DEFAULT 1,
  reason TEXT,
  github_issue_number INTEGER
);

CREATE INDEX IF NOT EXISTS idx_incidents_slug_ended_at
  ON incidents(service_slug, ended_at);

CREATE TABLE IF NOT EXISTS notification_outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  incident_id TEXT NOT NULL,
  service_slug TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK(event_type IN ('opened', 'closed')),
  payload_json TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at TEXT NOT NULL,
  sent_at TEXT,
  UNIQUE(incident_id, event_type)
);

CREATE INDEX IF NOT EXISTS idx_outbox_pending
  ON notification_outbox(sent_at, attempts, id);

CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
