import {
  flushNotificationOutbox,
  getHealthStats,
  getMeta,
  persistProbeRun,
  setMeta,
  truncateToSlot,
  type TriggerType,
} from "./db";
import { exportStateSnapshotToGit } from "./github";
import { probeAllServices } from "./probe";
import { SERVICES } from "./services";
import { buildSummary } from "./summary";

export interface Env {
  DB: D1Database;
  GITHUB_REPO: string;
  DATA_BRANCH?: string;
  CADENCE_TARGET_MINUTES?: string;
  ENABLE_DAILY_GIT_EXPORT?: string;
  GH_TOKEN?: string;
  MANUAL_TRIGGER_SECRET?: string;
}

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type",
};

const SUMMARY_CACHE_CONTROL =
  "public, max-age=30, s-maxage=60, stale-while-revalidate=300";

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  const n = Number.parseInt(raw ?? "", 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function jsonResponse(
  body: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {}
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...CORS_HEADERS,
      ...extraHeaders,
    },
  });
}

function constantTimeEquals(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  const maxLen = Math.max(ab.length, bb.length);
  let diff = ab.length ^ bb.length;
  for (let i = 0; i < maxLen; i += 1) {
    diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0);
  }
  return diff === 0;
}

function isAuthorizedManualTrigger(request: Request, secret: string): boolean {
  const header = request.headers.get("Authorization") ?? "";
  const prefix = "Bearer ";
  if (!header.startsWith(prefix)) return false;
  return constantTimeEquals(header.slice(prefix.length), secret);
}

async function runProbeCycle(
  env: Env,
  triggerType: TriggerType,
  scheduledTimeMs: number
) {
  const startedAt = new Date().toISOString();
  const cadenceMinutes = parsePositiveInt(env.CADENCE_TARGET_MINUTES, 30);
  const slot =
    triggerType === "cron"
      ? truncateToSlot(new Date(scheduledTimeMs), cadenceMinutes)
      : `manual-${startedAt}`;

  const results = await probeAllServices(SERVICES);
  const finishedAt = new Date().toISOString();

  const persisted = await persistProbeRun(env.DB, {
    slot,
    triggerType,
    startedAt,
    finishedAt,
    results,
  });

  const outbox = await flushNotificationOutbox(env);

  let gitExport: { attempted: boolean; committed: boolean; error?: string } = {
    attempted: false,
    committed: false,
  };

  if (env.ENABLE_DAILY_GIT_EXPORT === "true" && env.GH_TOKEN) {
    const todayUtc = finishedAt.slice(0, 10);
    try {
      const lastExportDate = await getMeta(env.DB, "last_git_export_date");
      if (lastExportDate !== todayUtc) {
        gitExport.attempted = true;
        const summary = await buildSummary(env.DB, cadenceMinutes);
        const branch = env.DATA_BRANCH || "data";
        const exported = await exportStateSnapshotToGit(
          env.GH_TOKEN,
          env.GITHUB_REPO,
          branch,
          JSON.stringify(summary, null, 1) + "\n"
        );
        if (exported.committed) {
          await setMeta(env.DB, "last_git_export_date", todayUtc);
          gitExport.committed = true;
        }
      }
    } catch (err) {
      gitExport.error = err instanceof Error ? err.message : String(err);
      console.error("Daily git snapshot export failed:", gitExport.error);
    }
  }

  const cycleReport = {
    ok: true,
    slot,
    triggerType,
    startedAt,
    finishedAt,
    persisted,
    outbox,
    gitExport,
    services: results.map((r) => ({
      slug: r.service.slug,
      ok: r.ok,
      httpCode: r.httpCode,
      latencyMs: r.latencyMs,
      errorReason: r.errorReason,
      attempts: r.attempts,
    })),
  };

  console.log(JSON.stringify(cycleReport));
  return cycleReport;
}

const worker: ExportedHandler<Env> = {
  async scheduled(controller, env, ctx): Promise<void> {
    ctx.waitUntil(runProbeCycle(env, "cron", controller.scheduledTime));
  },

  async fetch(request, env, _ctx): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    if (request.method === "GET" && url.pathname === "/v1/summary") {
      const cadenceMinutes = parsePositiveInt(env.CADENCE_TARGET_MINUTES, 30);
      const summary = await buildSummary(env.DB, cadenceMinutes);
      return jsonResponse(summary, 200, {
        "Cache-Control": SUMMARY_CACHE_CONTROL,
      });
    }

    if (request.method === "GET" && url.pathname === "/health") {
      const stats = await getHealthStats(env.DB);
      return jsonResponse(
        {
          ok: true,
          service: "pulsedeck-prober",
          updatedAt: stats.updatedAt,
          pendingNotifications: stats.pendingNotifications,
        },
        200,
        { "Cache-Control": "no-store" }
      );
    }

    if (request.method === "POST" && url.pathname === "/v1/probe") {
      if (!env.MANUAL_TRIGGER_SECRET) {
        return jsonResponse(
          { error: "Manual trigger is disabled (MANUAL_TRIGGER_SECRET not set)." },
          503,
          { "Cache-Control": "no-store" }
        );
      }
      if (!isAuthorizedManualTrigger(request, env.MANUAL_TRIGGER_SECRET)) {
        return jsonResponse({ error: "Unauthorized" }, 401, {
          "Cache-Control": "no-store",
        });
      }
      const report = await runProbeCycle(env, "manual", Date.now());
      return jsonResponse(report, 200, { "Cache-Control": "no-store" });
    }

    return jsonResponse({ error: "Not found" }, 404, {
      "Cache-Control": "no-store",
    });
  },
};

export default worker;
