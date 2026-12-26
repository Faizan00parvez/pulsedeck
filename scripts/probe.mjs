#!/usr/bin/env node
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { validateProbeState } from "../lib/probe-state.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const STATE_PATH = join(process.env.PULSE_STATE_PATH ?? join(ROOT, "data"), "state.json");
const EVENTS_PATH = join(dirname(STATE_PATH), "events.json");
const SERVICES = JSON.parse(readFileSync(join(ROOT, "config/services.json"), "utf8"));
const MAX_SAMPLES = 1600;
const MAX_DAYS = 120;
const MAX_INCIDENTS = 50;
const emptyService = () => ({ samples: [], daily: [], incidents: [] });

export function loadState(path = STATE_PATH) {
  if (!existsSync(path)) return { version: 1, updatedAt: new Date(0).toISOString(), services: {} };
  // Parse/schema errors must stop the run before any history can be overwritten.
  return validateProbeState(JSON.parse(readFileSync(path, "utf8")));
}
export async function probe(url, { fetchImpl = fetch, timeoutMs = 10_000 } = {}) {
  const start = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let code = -1;
  let readingBody = false;
  try {
    const res = await fetchImpl(url, {
      signal: controller.signal, redirect: "follow",
      headers: { "User-Agent": "PulseDeck-prober/1.0 (+https://github.com/Faizan00parvez/pulsedeck)" },
    });
    code = res.status;
    readingBody = true;
    await res.arrayBuffer();
    const ok = code >= 200 && code < 400;
    return { ok, ms: Date.now() - start, code, ...(ok ? {} : { error: `http-${code}` }) };
  } catch (error) {
    const reason = controller.signal.aborted ? "timeout" : readingBody ? "body-read" : error?.cause?.code === "ENOTFOUND" ? "dns" : error?.cause?.code === "ECONNREFUSED" ? "connection-refused" : "network";
    return { ok: false, ms: -1, code, error: reason };
  } finally { clearTimeout(timer); }
}
export async function probeWithRetries(url, { probeImpl = probe, wait = delay } = {}) {
  let result;
  for (let attempts = 1; attempts <= 3; attempts++) {
    result = await probeImpl(url);
    if (result.ok || attempts === 3) return { ...result, attempts };
    await wait(8_000);
  }
}
function percentile(sorted, p) { return sorted[Math.max(0, Math.ceil(p / 100 * sorted.length) - 1)] ?? 0; }
export function updateDaily(svc, sample) {
  const today = new Date(sample.t).toISOString().slice(0, 10);
  let day = svc.daily.find((d) => d.d === today);
  if (!day) { day = { d: today, up: 0, total: 0, p50: 0, p95: 0 }; svc.daily.push(day); }
  day.total++;
  day.up += Number(sample.ok);
  const values = svc.samples.filter((s) => s.ok && s.ms >= 0 && new Date(s.t).toISOString().slice(0, 10) === today).map((s) => s.ms).sort((a, b) => a - b);
  day.p50 = Math.round(percentile(values, 50));
  day.p95 = Math.round(percentile(values, 95));
  svc.daily.sort((a, b) => a.d.localeCompare(b.d));
  svc.daily = svc.daily.slice(-MAX_DAYS);
}
export function detectIncidents(svc, slug, nowIso) {
  const events = [];
  const cur = svc.samples.at(-1);
  if (!cur) return events;
  const open = svc.incidents.find((i) => i.endedAt === null);
  if (!cur.ok && !open) {
    const lastOk = svc.samples.slice(0, -1).findLast((s) => s.ok);
    const incident = { id: `inc-${slug}-${Date.parse(nowIso)}`, startedAt: nowIso, endedAt: null, failedChecks: 1, reason: cur.error ?? `http-${cur.code}`, lastOkBefore: lastOk ? new Date(lastOk.t).toISOString() : null };
    svc.incidents.push(incident);
    events.push({ type: "opened", incident });
  } else if (!cur.ok && open) { open.failedChecks++; }
  else if (cur.ok && open) { open.endedAt = nowIso; events.push({ type: "closed", incident: open }); }
  const closed = svc.incidents.filter((i) => i.endedAt !== null);
  const keep = new Set(closed.slice(-MAX_INCIDENTS).map((i) => i.id));
  svc.incidents = svc.incidents.filter((i) => i.endedAt === null || keep.has(i.id));
  return events;
}
export async function main() {
  const state = loadState();
  const active = new Set(SERVICES.map((s) => s.slug));
  for (const slug of Object.keys(state.services)) if (!active.has(slug)) delete state.services[slug];
  // Preserve pending alert events from an earlier partially failed sync.
  const allEvents = existsSync(EVENTS_PATH) ? JSON.parse(readFileSync(EVENTS_PATH, "utf8")) : [];
  const results = await Promise.allSettled(SERVICES.map(async (def) => {
    const result = await probeWithRetries(def.url);
    return { ...result, t: Date.now() };
  }));
  for (let i = 0; i < SERVICES.length; i++) {
    const def = SERVICES[i];
    const settled = results[i];
    if (settled.status === "rejected") throw settled.reason;
    const sample = settled.value;
    const svc = state.services[def.slug] ?? emptyService();
    svc.samples.push(sample);
    updateDaily(svc, sample);
    for (const event of detectIncidents(svc, def.slug, new Date(sample.t).toISOString())) {
      allEvents.push({ slug: def.slug, name: def.name, url: def.url, code: sample.code, ...event });
    }
    svc.samples = svc.samples.slice(-MAX_SAMPLES);
    state.services[def.slug] = svc;
    console.log(`${sample.ok ? "UP" : "DOWN"} ${def.slug} ${sample.code} ${sample.ms}ms (${sample.attempts} attempts)`);
  }
  state.updatedAt = new Date().toISOString();
  state.source = "github-data";
  state.cadenceTargetMinutes = 30;
  mkdirSync(dirname(STATE_PATH), { recursive: true });
  writeFileSync(STATE_PATH, JSON.stringify(state, null, 1) + "\n");
  writeFileSync(EVENTS_PATH, JSON.stringify(allEvents, null, 1) + "\n");
  console.log(`state written, updatedAt=${state.updatedAt}`);
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => { console.error(error); process.exitCode = 1; });
}
