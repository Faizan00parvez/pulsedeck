import {
  closeIncidentIssue,
  openIncidentIssue,
  type ClosedIncidentNotification,
  type OpenedIncidentNotification,
} from "./github";
import type { ProbeResult } from "./probe";

export type TriggerType = "cron" | "manual";

export interface PersistProbeInput {
  slot: string;
  triggerType: TriggerType;
  startedAt: string;
  finishedAt: string;
  results: ProbeResult[];
}

export interface PersistProbeSummary {
  inserted: number;
  skipped: number;
  incidentsOpened: number;
  incidentsClosed: number;
}

export interface OutboxFlushEnv {
  DB: D1Database;
  GITHUB_REPO: string;
  GH_TOKEN?: string;
}

export interface OutboxFlushSummary {
  sent: number;
  failed: number;
  skipped: number;
  pausedNoToken: boolean;
}

interface OpenIncidentRow {
  id: string;
  service_slug: string;
  started_at: string;
  last_ok_before: string | null;
  failed_checks: number;
  reason: string | null;
  github_issue_number: number | null;
}

interface LastOkRow {
  service_slug: string;
  last_ok_ms: number | null;
}

interface ExistingSlotRow {
  service_slug: string;
}

interface PendingOutboxRow {
  id: number;
  incident_id: string;
  service_slug: string;
  event_type: "opened" | "closed";
  payload_json: string;
  attempts: number;
  github_issue_number: number | null;
}

const MAX_OUTBOX_ATTEMPTS = 5;
const OUTBOX_BATCH_LIMIT = 20;

/**
 * Truncate a Date to the start of its UTC cadence bucket (e.g., 30-minute boundary).
 * Example: 2026-12-26T15:47:12.345Z -> "2026-12-26T15:30:00Z"
 */
export function truncateToSlot(date: Date, cadenceMinutes = 30): string {
  const safeCadence = Math.max(1, Math.min(60, Math.floor(cadenceMinutes)));
  const bucketMs = safeCadence * 60_000;
  const truncatedMs = Math.floor(date.getTime() / bucketMs) * bucketMs;
  return new Date(truncatedMs).toISOString().replace(/\.\d{3}Z$/, "Z");
}

function formatError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return raw.slice(0, 500);
}

/**
 * Persist probe results and incident state transitions atomically using D1 batch.
 * Never calls external APIs; notifications are enqueued into notification_outbox.
 */
export async function persistProbeRun(
  db: D1Database,
  input: PersistProbeInput
): Promise<PersistProbeSummary> {
  const [existingRes, openIncRes, lastOkRes] = await db.batch([
    db
      .prepare("SELECT service_slug FROM observations WHERE scheduled_slot = ?")
      .bind(input.slot),
    db.prepare(
      `SELECT id, service_slug, started_at, last_ok_before, failed_checks, reason, github_issue_number
       FROM incidents
       WHERE ended_at IS NULL`
    ),
    db.prepare(
      `SELECT service_slug, MAX(probed_at) AS last_ok_ms
       FROM observations
       WHERE ok = 1
       GROUP BY service_slug`
    ),
  ]);

  const existingSlugs = new Set(
    ((existingRes.results ?? []) as ExistingSlotRow[]).map((r) => r.service_slug)
  );
  const openBySlug = new Map<string, OpenIncidentRow>();
  for (const row of (openIncRes.results ?? []) as OpenIncidentRow[]) {
    openBySlug.set(row.service_slug, row);
  }
  const lastOkBySlug = new Map<string, number>();
  for (const row of (lastOkRes.results ?? []) as LastOkRow[]) {
    if (typeof row.last_ok_ms === "number" && Number.isFinite(row.last_ok_ms)) {
      lastOkBySlug.set(row.service_slug, row.last_ok_ms);
    }
  }

  const failures = input.results.filter((r) => !r.ok).length;
  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT OR IGNORE INTO probe_runs (slot, started_at, finished_at, trigger_type, services_checked, failures)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .bind(
        input.slot,
        input.startedAt,
        input.finishedAt,
        input.triggerType,
        input.results.length,
        failures
      ),
  ];

  let inserted = 0;
  let skipped = 0;
  let incidentsOpened = 0;
  let incidentsClosed = 0;

  for (const result of input.results) {
    const slug = result.service.slug;
    if (existingSlugs.has(slug)) {
      skipped += 1;
      continue;
    }

    inserted += 1;
    const occurredAtIso = new Date(result.probedAt).toISOString();

    statements.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO observations
             (service_slug, scheduled_slot, probed_at, ok, latency_ms, http_code, error_reason, attempts)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          slug,
          input.slot,
          result.probedAt,
          result.ok ? 1 : 0,
          result.latencyMs,
          result.httpCode,
          result.errorReason,
          result.attempts
        )
    );

    const openIncident = openBySlug.get(slug);

    if (!result.ok && openIncident) {
      // Service still down — increment failed check count and keep original trigger reason.
      statements.push(
        db
          .prepare(
            `UPDATE incidents
             SET failed_checks = failed_checks + 1,
                 reason = COALESCE(reason, ?)
             WHERE id = ? AND ended_at IS NULL`
          )
          .bind(result.errorReason, openIncident.id)
      );
    } else if (result.ok && openIncident) {
      // Service recovered — close incident and enqueue 'closed' notification.
      const closedPayload: ClosedIncidentNotification = {
        incidentId: openIncident.id,
        serviceSlug: slug,
        serviceName: result.service.name,
        serviceUrl: result.service.url,
        startedAt: openIncident.started_at,
        endedAt: occurredAtIso,
        lastOkBefore: openIncident.last_ok_before,
        failedChecks: openIncident.failed_checks,
        reason: openIncident.reason,
        recoveredHttpCode: result.httpCode,
        recoveredLatencyMs: result.latencyMs,
      };

      statements.push(
        db
          .prepare(
            `UPDATE incidents
             SET ended_at = ?
             WHERE id = ? AND ended_at IS NULL`
          )
          .bind(occurredAtIso, openIncident.id),
        db
          .prepare(
            `INSERT OR IGNORE INTO notification_outbox
               (incident_id, service_slug, event_type, payload_json, attempts, last_error, created_at, sent_at)
             VALUES (?, ?, 'closed', ?, 0, NULL, ?, NULL)`
          )
          .bind(
            openIncident.id,
            slug,
            JSON.stringify(closedPayload),
            occurredAtIso
          )
      );
      incidentsClosed += 1;
    } else if (!result.ok && !openIncident) {
      // New outage (including first-ever failure with no prior observation).
      const incidentId = `inc-${slug}-${result.probedAt}`;
      const lastOkMs = lastOkBySlug.get(slug);
      const lastOkBefore =
        lastOkMs !== undefined ? new Date(lastOkMs).toISOString() : null;

      const openedPayload: OpenedIncidentNotification = {
        incidentId,
        serviceSlug: slug,
        serviceName: result.service.name,
        serviceUrl: result.service.url,
        startedAt: occurredAtIso,
        lastOkBefore,
        failedChecks: 1,
        reason: result.errorReason,
        httpCode: result.httpCode,
        attempts: result.attempts,
      };

      statements.push(
        db
          .prepare(
            `INSERT OR IGNORE INTO incidents
               (id, service_slug, started_at, ended_at, last_ok_before, failed_checks, reason, github_issue_number)
             VALUES (?, ?, ?, NULL, ?, 1, ?, NULL)`
          )
          .bind(
            incidentId,
            slug,
            occurredAtIso,
            lastOkBefore,
            result.errorReason
          ),
        db
          .prepare(
            `INSERT OR IGNORE INTO notification_outbox
               (incident_id, service_slug, event_type, payload_json, attempts, last_error, created_at, sent_at)
             VALUES (?, ?, 'opened', ?, 0, NULL, ?, NULL)`
          )
          .bind(incidentId, slug, JSON.stringify(openedPayload), occurredAtIso)
      );
      incidentsOpened += 1;
    }
  }

  await db.batch(statements);
  return { inserted, skipped, incidentsOpened, incidentsClosed };
}

/**
 * Dispatch pending GitHub Issue open/close notifications from the D1 outbox.
 * Failures are recorded per row and retried on subsequent runs without affecting stored probe data.
 */
export async function flushNotificationOutbox(
  env: OutboxFlushEnv
): Promise<OutboxFlushSummary> {
  if (!env.GH_TOKEN) {
    return { sent: 0, failed: 0, skipped: 0, pausedNoToken: true };
  }

  const pendingRes = await env.DB.prepare(
    `SELECT o.id, o.incident_id, o.service_slug, o.event_type, o.payload_json, o.attempts,
            i.github_issue_number
     FROM notification_outbox o
     LEFT JOIN incidents i ON i.id = o.incident_id
     WHERE o.sent_at IS NULL AND o.attempts < ?
     ORDER BY o.id ASC
     LIMIT ?`
  )
    .bind(MAX_OUTBOX_ATTEMPTS, OUTBOX_BATCH_LIMIT)
    .all<PendingOutboxRow>();

  const rows = pendingRes.results ?? [];
  let sent = 0;
  let failed = 0;
  let skipped = 0;

  // Preserve open -> close ordering within a single flush pass.
  const openedIssueNumbers = new Map<string, number>();
  const pendingOpenedIncidents = new Set<string>();
  for (const row of rows) {
    if (row.event_type === "opened") {
      pendingOpenedIncidents.add(row.incident_id);
    }
  }

  for (const row of rows) {
    const nowIso = new Date().toISOString();

    if (row.event_type === "opened") {
      try {
        if (row.github_issue_number !== null) {
          openedIssueNumbers.set(row.incident_id, row.github_issue_number);
          pendingOpenedIncidents.delete(row.incident_id);
          await env.DB.prepare(
            `UPDATE notification_outbox
             SET sent_at = ?, last_error = NULL
             WHERE id = ?`
          )
            .bind(nowIso, row.id)
            .run();
          sent += 1;
          continue;
        }

        const payload = JSON.parse(row.payload_json) as OpenedIncidentNotification;
        const created = await openIncidentIssue(
          env.GH_TOKEN,
          env.GITHUB_REPO,
          payload
        );
        openedIssueNumbers.set(row.incident_id, created.number);
        pendingOpenedIncidents.delete(row.incident_id);

        await env.DB.batch([
          env.DB.prepare(
            `UPDATE incidents
             SET github_issue_number = ?
             WHERE id = ?`
          ).bind(created.number, row.incident_id),
          env.DB.prepare(
            `UPDATE notification_outbox
             SET sent_at = ?, last_error = NULL
             WHERE id = ?`
          ).bind(nowIso, row.id),
        ]);
        sent += 1;
      } catch (err) {
        failed += 1;
        await env.DB.prepare(
          `UPDATE notification_outbox
           SET attempts = attempts + 1, last_error = ?
           WHERE id = ?`
        )
          .bind(formatError(err), row.id)
          .run();
      }
      continue;
    }

    // event_type === 'closed'
    const issueNumber =
      openedIssueNumbers.get(row.incident_id) ?? row.github_issue_number;

    if (issueNumber === null) {
      if (pendingOpenedIncidents.has(row.incident_id)) {
        // Wait for the 'opened' event to succeed on a future retry.
        skipped += 1;
        continue;
      }

      const openRow = await env.DB.prepare(
        `SELECT id FROM notification_outbox
         WHERE incident_id = ? AND event_type = 'opened' AND sent_at IS NULL AND attempts < ?
         LIMIT 1`
      )
        .bind(row.incident_id, MAX_OUTBOX_ATTEMPTS)
        .first<{ id: number }>();

      if (openRow) {
        skipped += 1;
        continue;
      }

      // No GitHub issue exists for this incident (e.g., imported legacy incident or exhausted open retries).
      await env.DB.prepare(
        `UPDATE notification_outbox
         SET sent_at = ?, last_error = 'skipped: no github_issue_number'
         WHERE id = ?`
      )
        .bind(nowIso, row.id)
        .run();
      skipped += 1;
      continue;
    }

    try {
      const payload = JSON.parse(row.payload_json) as ClosedIncidentNotification;
      await closeIncidentIssue(
        env.GH_TOKEN,
        env.GITHUB_REPO,
        issueNumber,
        payload
      );
      await env.DB.prepare(
        `UPDATE notification_outbox
         SET sent_at = ?, last_error = NULL
         WHERE id = ?`
      )
        .bind(nowIso, row.id)
        .run();
      sent += 1;
    } catch (err) {
      failed += 1;
      await env.DB.prepare(
        `UPDATE notification_outbox
         SET attempts = attempts + 1, last_error = ?
         WHERE id = ?`
      )
        .bind(formatError(err), row.id)
        .run();
    }
  }

  return { sent, failed, skipped, pausedNoToken: false };
}

export async function getMeta(
  db: D1Database,
  key: string
): Promise<string | null> {
  const row = await db
    .prepare("SELECT value FROM meta WHERE key = ?")
    .bind(key)
    .first<{ value: string }>();
  return row ? row.value : null;
}

export async function setMeta(
  db: D1Database,
  key: string,
  value: string
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO meta (key, value)
       VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`
    )
    .bind(key, value)
    .run();
}

export async function getHealthStats(db: D1Database): Promise<{
  updatedAt: string | null;
  pendingNotifications: number;
}> {
  const [latestObsRes, pendingRes] = await db.batch([
    db.prepare("SELECT MAX(probed_at) AS max_probed_at FROM observations"),
    db.prepare(
      `SELECT COUNT(*) AS cnt
       FROM notification_outbox
       WHERE sent_at IS NULL AND attempts < ?`
    ).bind(MAX_OUTBOX_ATTEMPTS),
  ]);

  const maxRow = (latestObsRes.results?.[0] ?? null) as {
    max_probed_at: number | null;
  } | null;
  const cntRow = (pendingRes.results?.[0] ?? null) as { cnt: number } | null;

  return {
    updatedAt:
      maxRow && typeof maxRow.max_probed_at === "number"
        ? new Date(maxRow.max_probed_at).toISOString()
        : null,
    pendingNotifications: cntRow ? Number(cntRow.cnt) : 0,
  };
}
