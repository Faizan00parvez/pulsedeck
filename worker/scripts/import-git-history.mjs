#!/usr/bin/env node
/**
 * Converts PulseDeck's Git `data` branch state.json into idempotent D1 SQL.
 *
 * Filters strictly to the 5 active services (drops retired services like `seenbyai`).
 * Preserves historical observations and incidents (including github_issue_number and last_ok_before).
 *
 * Usage:
 *   node scripts/import-git-history.mjs [path-or-url] [--out migrations/0002_seed_history.sql]
 *
 * Defaults:
 *   input: https://raw.githubusercontent.com/Faizan00parvez/pulsedeck/data/state.json
 *   output: stdout
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";

const DEFAULT_SOURCE_URL =
  "https://raw.githubusercontent.com/Faizan00parvez/pulsedeck/data/state.json";

const ACTIVE_SLUGS = [
  "portfolio",
  "greet",
  "deploywatch",
  "slip-025",
  "holdpoint",
];
const ACTIVE_SET = new Set(ACTIVE_SLUGS);

function parseArgs(argv) {
  let input = DEFAULT_SOURCE_URL;
  let outPath = null;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--out" || arg === "-o") {
      if (i + 1 >= argv.length) {
        throw new Error(`Missing value for ${arg}`);
      }
      outPath = argv[i + 1];
      i += 1;
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: node scripts/import-git-history.mjs [path-or-url] [--out file.sql]"
      );
      process.exit(0);
    } else if (!arg.startsWith("-")) {
      input = arg;
    } else {
      throw new Error(`Unknown flag: ${arg}`);
    }
  }

  return { input, outPath };
}

function sqlVal(value) {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return "NULL";
    return String(value);
  }
  if (typeof value === "boolean") return value ? "1" : "0";
  return `'${String(value).replaceAll("'", "''")}'`;
}

function classifyLegacyError(code) {
  if (typeof code === "number" && code >= 500) return "http_5xx";
  if (typeof code === "number" && code >= 400 && code < 500) return "http_4xx";
  return "network";
}

function findLastOkBefore(samples, startedAtMs) {
  let bestMs = null;
  for (const s of samples) {
    if (s && s.ok && typeof s.t === "number" && s.t < startedAtMs) {
      if (bestMs === null || s.t > bestMs) {
        bestMs = s.t;
      }
    }
  }
  return bestMs === null ? null : new Date(bestMs).toISOString();
}

function findFailureReasonAt(samples, startedAtMs) {
  let closest = null;
  let closestDiff = Infinity;
  for (const s of samples) {
    if (s && !s.ok && typeof s.t === "number") {
      const diff = Math.abs(s.t - startedAtMs);
      if (diff <= 5 * 60_000 && diff < closestDiff) {
        closestDiff = diff;
        closest = s;
      }
    }
  }
  return closest ? classifyLegacyError(closest.code) : null;
}

async function loadState(source) {
  if (/^https?:\/\//i.test(source)) {
    const res = await fetch(source, {
      headers: {
        "User-Agent":
          "PulseDeck-HistoryImporter/1.0 (+https://github.com/Faizan00parvez/pulsedeck)",
      },
    });
    if (!res.ok) {
      throw new Error(`Failed to fetch ${source}: HTTP ${res.status}`);
    }
    return await res.json();
  }
  const abs = resolve(source);
  return JSON.parse(readFileSync(abs, "utf8"));
}

async function main() {
  const { input, outPath } = parseArgs(process.argv.slice(2));
  const state = await loadState(input);

  if (!state || state.version !== 1 || typeof state.services !== "object") {
    throw new Error("Input JSON is not a valid PulseDeck ProbeState v1 object.");
  }

  const droppedServices = Object.keys(state.services).filter(
    (slug) => !ACTIVE_SET.has(slug)
  );

  const lines = [
    `-- PulseDeck historical seed generated from ${input}`,
    `-- Source updatedAt: ${state.updatedAt ?? "unknown"}`,
    `-- Active services: ${ACTIVE_SLUGS.join(", ")}`,
    `-- Dropped inactive services: ${droppedServices.length ? droppedServices.join(", ") : "none"}`,
    ``,
  ];

  let observationCount = 0;
  let incidentCount = 0;

  for (const slug of ACTIVE_SLUGS) {
    const svc = state.services[slug];
    if (!svc) continue;

    const samples = Array.isArray(svc.samples) ? svc.samples : [];
    const incidents = Array.isArray(svc.incidents) ? svc.incidents : [];

    lines.push(`-- Service: ${slug} (${samples.length} samples, ${incidents.length} incidents)`);

    for (const s of samples) {
      if (typeof s.t !== "number" || !Number.isFinite(s.t)) continue;
      const ok = Boolean(s.ok);
      const latencyMs =
        typeof s.ms === "number" && Number.isFinite(s.ms) ? Math.round(s.ms) : -1;
      const httpCode =
        typeof s.code === "number" && Number.isFinite(s.code)
          ? Math.round(s.code)
          : -1;
      const scheduledSlot = `legacy-${new Date(s.t).toISOString()}`;
      const errorReason = ok ? null : classifyLegacyError(httpCode);

      lines.push(
        `INSERT OR IGNORE INTO observations (service_slug, scheduled_slot, probed_at, ok, latency_ms, http_code, error_reason, attempts) VALUES (${sqlVal(slug)}, ${sqlVal(scheduledSlot)}, ${sqlVal(Math.round(s.t))}, ${sqlVal(ok)}, ${sqlVal(latencyMs)}, ${sqlVal(httpCode)}, ${sqlVal(errorReason)}, 1);`
      );
      observationCount += 1;
    }

    for (const inc of incidents) {
      if (!inc || !inc.id || !inc.startedAt) continue;
      const startedAtMs = Date.parse(inc.startedAt);
      const lastOkBefore =
        typeof inc.lastOkBefore === "string"
          ? inc.lastOkBefore
          : Number.isFinite(startedAtMs)
            ? findLastOkBefore(samples, startedAtMs)
            : null;
      const failedChecks =
        typeof inc.failedChecks === "number" && inc.failedChecks > 0
          ? Math.round(inc.failedChecks)
          : 1;
      const reason =
        typeof inc.reason === "string"
          ? inc.reason
          : Number.isFinite(startedAtMs)
            ? findFailureReasonAt(samples, startedAtMs)
            : null;
      const issueNumber = Number.isInteger(inc.issue)
        ? inc.issue
        : Number.isInteger(inc.github_issue_number)
          ? inc.github_issue_number
          : null;

      lines.push(
        `INSERT OR IGNORE INTO incidents (id, service_slug, started_at, ended_at, last_ok_before, failed_checks, reason, github_issue_number) VALUES (${sqlVal(inc.id)}, ${sqlVal(slug)}, ${sqlVal(inc.startedAt)}, ${sqlVal(inc.endedAt ?? null)}, ${sqlVal(lastOkBefore)}, ${sqlVal(failedChecks)}, ${sqlVal(reason)}, ${sqlVal(issueNumber)});`
      );
      incidentCount += 1;
    }

    lines.push(``);
  }

  lines.push(
    `-- Summary: ${observationCount} observations, ${incidentCount} incidents emitted.`
  );

  const sql = lines.join("\n") + "\n";
  if (outPath) {
    const absOut = resolve(outPath);
    mkdirSync(dirname(absOut), { recursive: true });
    writeFileSync(absOut, sql, "utf8");
    console.error(
      `Wrote ${observationCount} observations and ${incidentCount} incidents to ${absOut}`
    );
  } else {
    process.stdout.write(sql);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
