import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import ts from "typescript";
import { loadState, detectIncidents, updateDaily, probe, probeWithRetries } from "../scripts/probe.mjs";

// Compile the real TypeScript module in memory, with no build or generated files.
function loadTs(path, overrides = {}) {
  const filename = resolve(path);
  const code = ts.transpileModule(readFileSync(filename, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  const compiled = { exports: {} };
  const localRequire = createRequire(filename);
  const requireTs = (id) => Object.hasOwn(overrides, id) ? overrides[id] : id === "./services" ? loadTs("lib/services.ts") : localRequire(id);
  new Function("require", "module", "exports", code)(requireTs, compiled, compiled.exports);
  return compiled.exports;
}
const stats = loadTs("lib/stats.ts");
const now = Date.parse("2026-12-26T00:00:00.000Z");
const sample = (t = now, ok = true, ms = 100) => ({ t, ok, ms, code: ok ? 200 : 503 });
const service = (samples = []) => ({ samples, daily: [], incidents: [] });
const state = (services = {}) => ({ version: 1, updatedAt: new Date(now).toISOString(), services });

test("simultaneous outages have slug-scoped IDs and recover independently", () => {
  const a = service([sample(now, false)]), b = service([sample(now, false)]);
  detectIncidents(a, "portfolio", new Date(now).toISOString());
  detectIncidents(b, "greet", new Date(now).toISOString());
  assert.notEqual(a.incidents[0].id, b.incidents[0].id);
  assert.equal(a.incidents[0].id, `inc-portfolio-${now}`);
  a.samples.push(sample(now + 1000));
  detectIncidents(a, "portfolio", new Date(now + 1000).toISOString());
  assert.notEqual(a.incidents[0].endedAt, null);
  assert.equal(b.incidents[0].endedAt, null);
});
test("first failed check opens incident with reason and no previous success", () => {
  const svc = service([{ ...sample(now, false), error: "timeout" }]);
  const events = detectIncidents(svc, "portfolio", new Date(now).toISOString());
  assert.equal(events[0].type, "opened");
  assert.equal(events[0].incident.reason, "timeout");
  assert.equal(events[0].incident.lastOkBefore, null);
});
test("existing corrupt or invalid state fails without changing history", () => {
  const dir = mkdtempSync(join(tmpdir(), "pulsedeck-test-"));
  try {
    const path = join(dir, "state.json");
    for (const content of ["{broken", '{"version":2,"services":{}}', '{"version":1,"updatedAt":"x","services":{"portfolio":{}}}']) {
      writeFileSync(path, content);
      assert.throws(() => loadState(path));
      assert.equal(readFileSync(path, "utf8"), content);
    }
    assert.deepEqual(loadState(join(dir, "missing.json")).services, {});
  } finally { rmSync(dir, { recursive: true }); }
});
test("daily latency percentiles include only the successful samples of that UTC day", () => {
  const svc = service([sample(now - 1, true, 9000), sample(now, true, 10), sample(now + 1, true, 20), sample(now + 2, false, 5000)]);
  updateDaily(svc, svc.samples.at(-1));
  assert.equal(svc.daily[0].p95, 20);
  assert.equal(svc.daily[0].p50, 10);
});
test("uptime windows respect missing days, rolling 24h and UTC midnight", () => {
  const svc = service([sample(now - 86400001, false), sample(now - 86400000), sample(now, false), sample(now + 1)]);
  svc.daily = [{ d: "2026-12-19", up: 0, total: 100, p95: 0 }, { d: "2026-12-20", up: 1, total: 2, p95: 1 }, { d: "2026-12-26", up: 1, total: 1, p95: 1 }, { d: "2026-12-27", up: 0, total: 100, p95: 0 }];
  const s = state({ portfolio: svc });
  assert.equal(stats.uptimeWindow(s, "portfolio", "24h", now).pct, 50);
  const week = stats.uptimeWindow(s, "portfolio", "7d", now);
  assert.equal(week.total, 3);
  assert.equal(week.daysWithData, 2);
  assert.equal(week.pct, 2 / 3 * 100);
  assert.equal(stats.dailyTimeline(s, "portfolio", 7, now)[0].date, "2026-12-20");
  assert.equal(stats.dailyBars(s, "portfolio", 7, now)[1], null);
});
test("fleet and service status distinguish unknown, stale, incident and operational", () => {
  assert.equal(stats.fleetStatus(state(), now), "unknown");
  const s = state({ portfolio: service([sample(now, false)]) });
  assert.equal(stats.fleetStatus(s, now), "incident");
  assert.equal(stats.serviceStatus(s, "portfolio", now), "down");
  assert.equal(stats.fleetStatus(s, now + 14 * 3600000 + 1), "stale");
  s.source = "worker-d1";
  assert.equal(stats.fleetStatus(s, now + 90 * 60000), "incident");
  assert.equal(stats.fleetStatus(s, now + 90 * 60000 + 1), "stale");
  s.updatedAt = new Date(0).toISOString();
  assert.equal(stats.isStateStale(s, now), true);
  s.updatedAt = "invalid";
  assert.equal(stats.isStateStale(s, now), true);
  assert.equal(stats.fleetStatus(state({ portfolio: service([sample()]) }), now), "operational");
});
test("fleet checks, incidents and run cadence exclude orphan services", () => {
  const a = service([sample(now - 1800000), sample()]);
  a.daily = [{ d: "2026-12-26", up: 5, total: 5, p95: 1 }];
  const b = service([sample(now - 1800000 + 10), sample(now + 10)]);
  const orphan = service([sample(now - 100), sample(now - 50)]);
  orphan.daily = [{ d: "2026-12-26", up: 999, total: 999, p95: 1 }];
  orphan.incidents.push({ id: "old", startedAt: new Date(now).toISOString(), endedAt: null, failedChecks: 1 });
  const s = state({ portfolio: a, greet: b, seenbyai: orphan });
  assert.equal(stats.totalChecks(s), 7);
  assert.equal(stats.totalRuns(s), 2);
  assert.equal(stats.allIncidents(s).length, 0);
  assert.equal(stats.openIncidents(s).length, 0);
  assert.equal(stats.measuredCadenceMs(s, 12, now + 10), 1800000);
  const coverage = stats.coverageStats(s, 7, now + 10);
  assert.equal(coverage.completedRuns, 2);
  assert.equal(coverage.expectedRuns, 336);
  assert.equal(coverage.medianGapMs, 1800000);
});
test("latency and timelines use explicit deterministic calendar windows", () => {
  const svc = service([sample(now - 86400000, true, 999), sample(now, true, 10)]);
  const s = state({ portfolio: svc });
  assert.equal(stats.latencyStats(s, "portfolio", 1, now).p95, 10);
  assert.equal(stats.latencyStats(s, "portfolio", 0, now).count, 2);
  assert.deepEqual(stats.dailyBars(s, "portfolio", 3), stats.dailyBars(s, "portfolio", 3, now));
  assert.equal(stats.dailyTimeline(s, "portfolio", 3, now)[0].beforeMonitoring, true);
  assert.equal(stats.formatUtcTimestamp(now), "2026-12-26 00:00:00 UTC");
});
test("body read errors fail the probe and retries require two confirmations", async () => {
  const result = await probe("https://example.test", { fetchImpl: async () => ({ status: 200, arrayBuffer: async () => { throw new Error("truncated body"); } }) });
  assert.equal(result.ok, false);
  assert.equal(result.error, "body-read");
  let calls = 0;
  const waits = [];
  const failed = await probeWithRetries("test", { probeImpl: async () => { calls++; return { ok: false, code: 503, ms: 1 }; }, wait: async (ms) => { waits.push(ms); } });
  assert.equal(calls, 3);
  assert.equal(failed.attempts, 3);
  assert.deepEqual(waits, [8000, 8000]);
  const recovered = await probeWithRetries("test", { probeImpl: async () => ({ ok: true, code: 200, ms: 1 }), wait: async () => assert.fail("must not retry success") });
  assert.equal(recovered.attempts, 1);
});

test("server fetch prefers Worker, strips orphaned records and uses bounded cached requests", async () => {
  const oldFetch = globalThis.fetch;
  const oldUrl = process.env.PULSEDECK_API_URL;
  const requests = [];
  try {
    process.env.PULSEDECK_API_URL = "https://worker.example/";
    globalThis.fetch = async (url, options) => {
      requests.push({ url, options });
      return { ok: true, json: async () => state({ portfolio: service([sample()]), seenbyai: { invalid: true } }) };
    };
    const { validateProbeState } = await import("../lib/probe-state.mjs");
    const { fetchLiveProbeState } = loadTs("lib/server-data.ts", { "server-only": {}, "./probe-state.mjs": { validateProbeState } });
    const result = await fetchLiveProbeState();
    assert.equal(result.source, "worker-d1");
    assert.equal(result.live, true);
    assert.deepEqual(Object.keys(result.state.services), ["portfolio"]);
    assert.equal(requests[0].url, "https://worker.example/v1/summary");
    assert.deepEqual(requests[0].options.next, { revalidate: 60 });
    assert.ok(requests[0].options.signal instanceof AbortSignal);
  } finally {
    globalThis.fetch = oldFetch;
    if (oldUrl === undefined) delete process.env.PULSEDECK_API_URL;
    else process.env.PULSEDECK_API_URL = oldUrl;
  }
});
test("invalid Worker response falls through to GitHub, then local fallback if both fail", async () => {
  const oldFetch = globalThis.fetch;
  const oldUrl = process.env.PULSEDECK_API_URL;
  try {
    process.env.PULSEDECK_API_URL = "https://worker.example";
    const { validateProbeState } = await import("../lib/probe-state.mjs");
    const { fetchLiveProbeState } = loadTs("lib/server-data.ts", { "server-only": {}, "./probe-state.mjs": { validateProbeState } });
    let calls = 0;
    globalThis.fetch = async () => ({ ok: true, json: async () => ++calls === 1 ? { version: 1, services: {} } : state({ portfolio: service([sample()]) }) });
    const github = await fetchLiveProbeState();
    assert.equal(github.source, "github-data");
    assert.equal(github.live, true);
    assert.equal(calls, 2);
    globalThis.fetch = async () => { throw new Error("offline"); };
    const fallback = await fetchLiveProbeState();
    assert.equal(fallback.source, "fallback");
    assert.equal(fallback.state.source, "fallback");
    assert.equal(fallback.live, false);
    assert.ok(!Object.hasOwn(fallback.state.services, "seenbyai"));
  } finally {
    globalThis.fetch = oldFetch;
    if (oldUrl === undefined) delete process.env.PULSEDECK_API_URL;
    else process.env.PULSEDECK_API_URL = oldUrl;
  }
});
test("status API reports contract fields and full refresh state with cache headers", async () => {
  const s = state({ portfolio: service([sample(now, false)]), seenbyai: service([sample()]) });
  s.source = "worker-d1";
  const { SERVICES } = loadTs("lib/services.ts");
  const { GET } = loadTs("app/api/status/route.ts", {
    "next/server": { NextResponse: { json: (body, init) => ({ body, ...init }) } },
    "@/lib/server-data": { fetchLiveProbeState: async () => ({ state: s, live: true, source: "worker-d1", fetchedAt: new Date(now).toISOString() }) },
    "@/lib/services": { SERVICES }, "@/lib/stats": stats,
  });
  const response = await GET(new Request("http://localhost/api/status"));
  assert.equal(response.body.status, "incident");
  assert.equal(response.body.total_checks, 1);
  assert.equal(response.body.services.length, 5);
  assert.equal(response.body.services[0].status, "down");
  assert.equal(response.body.services[0].uptime_24h, 0);
  assert.equal(response.body.stale_threshold_minutes, 90);
  assert.equal(response.body.expected_runs_7d, 336);
  assert.equal(response.headers["Cache-Control"], "public, max-age=30, s-maxage=60, stale-while-revalidate=300");
  const full = await GET(new Request("http://localhost/api/status?full=1"));
  assert.equal(full.body.version, 1);
  assert.equal(full.body.live, true);
  assert.equal(full.body.serverNow, new Date(now).toISOString());
});
