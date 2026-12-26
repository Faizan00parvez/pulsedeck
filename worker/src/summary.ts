import { SERVICES } from "./services";

export interface Sample {
  /** epoch ms */
  t: number;
  /** true = HTTP 2xx/3xx with full body read within timeout */
  ok: boolean;
  /** round-trip latency in ms (-1 when no full response) */
  ms: number;
  /** HTTP status code (-1 when no HTTP response) */
  code: number;
  error?: string;
  attempts?: number;
}

export interface DayAggregate {
  /** YYYY-MM-DD (UTC) */
  d: string;
  up: number;
  total: number;
  /** True single-day p50 latency of successful checks, ms */
  p50: number;
  /** True single-day p95 latency of successful checks, ms */
  p95: number;
}

export interface Incident {
  id: string;
  startedAt: string;
  endedAt: string | null;
  failedChecks: number;
  /** GitHub issue number filed for this incident */
  issue?: number;
  lastOkBefore?: string | null;
  reason?: string;
}

export interface ServiceState {
  samples: Sample[];
  daily: DayAggregate[];
  incidents: Incident[];
}

export interface ProbeStateSummary {
  version: 1;
  updatedAt: string;
  source: "worker-d1";
  cadenceTargetMinutes: number;
  services: Record<string, ServiceState>;
}

interface ObservationRow {
  probed_at: number;
  ok: number;
  latency_ms: number;
  http_code: number;
  error_reason: string | null;
  attempts: number;
}

interface IncidentRow {
  id: string;
  service_slug: string;
  started_at: string;
  ended_at: string | null;
  last_ok_before: string | null;
  failed_checks: number;
  reason: string | null;
  github_issue_number: number | null;
}

const SAMPLE_WINDOW_DAYS = 90;
const MAX_SAMPLES_PER_SERVICE = 4_320; // 90 days * 48 checks/day
const DAILY_WINDOW_DAYS = 120;
const MAX_CLOSED_INCIDENTS_PER_SERVICE = 50;
const MS_PER_DAY = 86_400_000;

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)
  );
  return Math.round(sorted[idx]);
}

function toIncident(row: IncidentRow): Incident {
  const incident: Incident = {
    id: row.id,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    failedChecks: row.failed_checks,
  };
  if (row.github_issue_number !== null) {
    incident.issue = row.github_issue_number;
  }
  if (row.last_ok_before !== null) {
    incident.lastOkBefore = row.last_ok_before;
  }
  if (row.reason !== null) {
    incident.reason = row.reason;
  }
  return incident;
}

/**
 * Build the canonical PulseDeck ProbeState v1 summary straight from Cloudflare D1.
 * Computes true single-day p50 and p95 strictly from each UTC day's successful checks.
 */
export async function buildSummary(
  db: D1Database,
  cadenceTargetMinutes = 30
): Promise<ProbeStateSummary> {
  const now = new Date();
  const nowMs = now.getTime();
  const sampleCutoffMs = nowMs - SAMPLE_WINDOW_DAYS * MS_PER_DAY;
  const dailyCutoffMs =
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) -
    (DAILY_WINDOW_DAYS - 1) * MS_PER_DAY;

  const statements: D1PreparedStatement[] = [];
  for (const svc of SERVICES) {
    statements.push(
      db
        .prepare(
          `SELECT probed_at, ok, latency_ms, http_code, error_reason, attempts
           FROM observations
           WHERE service_slug = ? AND probed_at >= ?
           ORDER BY probed_at ASC`
        )
        .bind(svc.slug, dailyCutoffMs),
      db
        .prepare(
          `SELECT id, service_slug, started_at, ended_at, last_ok_before, failed_checks, reason, github_issue_number
           FROM incidents
           WHERE service_slug = ? AND ended_at IS NULL
           ORDER BY started_at ASC`
        )
        .bind(svc.slug),
      db
        .prepare(
          `SELECT id, service_slug, started_at, ended_at, last_ok_before, failed_checks, reason, github_issue_number
           FROM incidents
           WHERE service_slug = ? AND ended_at IS NOT NULL
           ORDER BY started_at DESC
           LIMIT ?`
        )
        .bind(svc.slug, MAX_CLOSED_INCIDENTS_PER_SERVICE)
    );
  }

  const batchResults = await db.batch(statements);
  const services: Record<string, ServiceState> = {};
  let maxProbedAtMs = 0;

  for (let i = 0; i < SERVICES.length; i += 1) {
    const slug = SERVICES[i].slug;
    const obsRows = (batchResults[i * 3].results ?? []) as ObservationRow[];
    const openIncRows = (batchResults[i * 3 + 1].results ?? []) as IncidentRow[];
    const closedIncRows = (batchResults[i * 3 + 2].results ?? []) as IncidentRow[];

    const recentSamples: Sample[] = [];
    const dayBuckets = new Map<
      string,
      { up: number; total: number; latencies: number[] }
    >();

    for (const row of obsRows) {
      if (row.probed_at > maxProbedAtMs) {
        maxProbedAtMs = row.probed_at;
      }

      const ok = row.ok === 1;
      const dayKey = new Date(row.probed_at).toISOString().slice(0, 10);
      let bucket = dayBuckets.get(dayKey);
      if (!bucket) {
        bucket = { up: 0, total: 0, latencies: [] };
        dayBuckets.set(dayKey, bucket);
      }
      bucket.total += 1;
      if (ok) {
        bucket.up += 1;
        if (row.latency_ms >= 0) {
          bucket.latencies.push(row.latency_ms);
        }
      }

      if (row.probed_at >= sampleCutoffMs) {
        const sample: Sample = {
          t: row.probed_at,
          ok,
          ms: row.latency_ms,
          code: row.http_code,
          attempts: row.attempts,
        };
        if (row.error_reason !== null) {
          sample.error = row.error_reason;
        }
        recentSamples.push(sample);
      }
    }

    const samples =
      recentSamples.length > MAX_SAMPLES_PER_SERVICE
        ? recentSamples.slice(-MAX_SAMPLES_PER_SERVICE)
        : recentSamples;

    const daily: DayAggregate[] = [...dayBuckets.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .slice(-DAILY_WINDOW_DAYS)
      .map(([d, bucket]) => {
        const sorted = bucket.latencies.sort((a, b) => a - b);
        return {
          d,
          up: bucket.up,
          total: bucket.total,
          p50: percentile(sorted, 50),
          p95: percentile(sorted, 95),
        };
      });

    const incidents = [...closedIncRows.reverse(), ...openIncRows]
      .sort((a, b) => a.started_at.localeCompare(b.started_at))
      .map(toIncident);

    services[slug] = { samples, daily, incidents };
  }

  return {
    version: 1,
    updatedAt:
      maxProbedAtMs > 0
        ? new Date(maxProbedAtMs).toISOString()
        : new Date(0).toISOString(),
    source: "worker-d1",
    cadenceTargetMinutes,
    services,
  };
}
