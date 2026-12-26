import { ACTIVE_SLUGS } from "./services";
import type { CoverageSummary, DayAggregate, FleetStatus, LatencySummary, ProbeState, Sample, ServiceHealthStatus, ServiceState, WindowUptime } from "./types";

const DAY = 86_400_000;
const stateNow = (state: ProbeState) => Date.parse(state.updatedAt) || 0;
const dateKey = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const dayStart = (ms: number) => Math.floor(ms / DAY) * DAY;
function activeServices(state: ProbeState): [string, ServiceState][] {
  return Object.entries(state.services).filter(([slug]) => ACTIVE_SLUGS.has(slug));
}
export function emptyServiceState(): ServiceState { return { samples: [], daily: [], incidents: [] }; }
function percentile(sorted: number[], p: number): number {
  return sorted[Math.max(0, Math.ceil(p / 100 * sorted.length) - 1)] ?? 0;
}
function median(sorted: number[]): number | null {
  if (!sorted.length) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
export function latestSample(state: ProbeState, slug: string): Sample | null {
  return (state.services[slug]?.samples ?? []).reduce<Sample | null>((last, sample) => !last || sample.t >= last.t ? sample : last, null);
}
export function isUp(state: ProbeState, slug: string): boolean | null { return latestSample(state, slug)?.ok ?? null; }
export function staleThresholdMs(state: ProbeState): number { return state.source === "worker-d1" ? 90 * 60_000 : 14 * 3_600_000; }
export function isStateStale(state: ProbeState, nowMs = stateNow(state)): boolean {
  const updated = Date.parse(state.updatedAt);
  return !Number.isFinite(updated) || updated <= 0 || nowMs - updated > staleThresholdMs(state);
}
export function fleetStatus(state: ProbeState, nowMs = stateNow(state)): FleetStatus {
  if (!activeServices(state).some(([, svc]) => svc.samples.length)) return "unknown";
  if (isStateStale(state, nowMs)) return "stale";
  return activeServices(state).some(([slug, svc]) => svc.incidents.some((i) => i.endedAt === null) || latestSample(state, slug)?.ok === false) ? "incident" : "operational";
}
export function serviceStatus(state: ProbeState, slug: string, nowMs = stateNow(state)): ServiceHealthStatus {
  if (!ACTIVE_SLUGS.has(slug) || !latestSample(state, slug)) return "unknown";
  if (isStateStale(state, nowMs)) return "stale";
  return state.services[slug].incidents.some((i) => i.endedAt === null) || latestSample(state, slug)?.ok === false ? "down" : "operational";
}
function monitoredSince(state: ProbeState, slug: string): string | null {
  const svc = state.services[slug];
  const dates = [...(svc?.samples ?? []).filter((s) => Number.isFinite(s.t)).map((s) => new Date(s.t).toISOString()), ...(svc?.daily ?? []).filter((d) => d.total > 0).map((d) => `${d.d}T00:00:00.000Z`)];
  return dates.sort()[0] ?? null;
}
export function uptimeWindow(state: ProbeState, slug: string, window: "24h" | "7d" | "30d" | "90d", nowMs = stateNow(state)): WindowUptime {
  let up = 0, total = 0;
  const dates = new Set<string>();
  if (window === "24h") {
    for (const s of state.services[slug]?.samples ?? []) {
      if (s.t <= nowMs && nowMs - s.t <= DAY) { total++; up += Number(s.ok); dates.add(dateKey(s.t)); }
    }
  } else {
    const start = dateKey(dayStart(nowMs) - (Number.parseInt(window) - 1) * DAY);
    const today = dateKey(nowMs);
    for (const d of state.services[slug]?.daily ?? []) {
      if (d.d >= start && d.d <= today) { total += d.total; up += d.up; if (d.total > 0) dates.add(d.d); }
    }
  }
  return { pct: total ? up / total * 100 : null, up, total, daysWithData: dates.size, monitoredSince: monitoredSince(state, slug) };
}
export function uptimePct(state: ProbeState, slug: string, days: number, nowMs = stateNow(state)): number | null {
  const window = days === 1 ? "24h" : days <= 7 ? "7d" : days <= 30 ? "30d" : "90d";
  return uptimeWindow(state, slug, window, nowMs).pct;
}
export function latencyStats(state: ProbeState, slug: string, days = 30, nowMs = stateNow(state)): LatencySummary | null {
  const start = dayStart(nowMs) - (days - 1) * DAY;
  const values = (state.services[slug]?.samples ?? []).filter((s) => s.ok && s.ms >= 0 && (days <= 0 || (s.t >= start && s.t <= nowMs))).map((s) => s.ms).sort((a, b) => a - b);
  if (!values.length) return null;
  return { p50: percentile(values, 50), p95: percentile(values, 95), avg: Math.round(values.reduce((a, b) => a + b, 0) / values.length), min: values[0], max: values[values.length - 1], count: values.length };
}
export function dailyTimeline(state: ProbeState, slug: string, days = 90, nowMs = stateNow(state)): { date: string; data: DayAggregate | null; beforeMonitoring: boolean }[] {
  const byDay = new Map((state.services[slug]?.daily ?? []).map((d) => [d.d, d]));
  const since = monitoredSince(state, slug)?.slice(0, 10);
  return Array.from({ length: Math.max(0, days) }, (_, i) => {
    const date = dateKey(dayStart(nowMs) - (days - 1 - i) * DAY);
    return { date, data: byDay.get(date) ?? null, beforeMonitoring: since ? date < since : false };
  });
}
export function dailyBars(state: ProbeState, slug: string, days = 90, nowMs = stateNow(state)): (DayAggregate | null)[] {
  return dailyTimeline(state, slug, days, nowMs).map((day) => day.data);
}
export function allIncidents(state: ProbeState) {
  return activeServices(state).flatMap(([slug, svc]) => svc.incidents.map((incident) => ({ slug, incident }))).sort((a, b) => b.incident.startedAt.localeCompare(a.incident.startedAt));
}
export function openIncidents(state: ProbeState) { return allIncidents(state).filter(({ incident }) => incident.endedAt === null); }
export function totalChecks(state: ProbeState): number {
  return activeServices(state).reduce((sum, [, svc]) => sum + Math.max(svc.samples.length, svc.daily.reduce((n, d) => n + d.total, 0)), 0);
}
/** Concurrent probes have separate timestamps. Group checks within a five-minute cycle,
 * while never combining two checks from the same service. The target cadence is 30m. */
function runTimes(state: ProbeState): number[] {
  const checks = activeServices(state).flatMap(([slug, svc]) => svc.samples.filter((s) => Number.isFinite(s.t)).map((s) => ({ slug, t: s.t }))).sort((a, b) => a.t - b.t);
  const runs: { t: number; slugs: Set<string> }[] = [];
  for (const check of checks) {
    const last = runs[runs.length - 1];
    if (last && check.t - last.t <= 300_000 && !last.slugs.has(check.slug)) last.slugs.add(check.slug);
    else runs.push({ t: check.t, slugs: new Set([check.slug]) });
  }
  return runs.map((r) => r.t);
}
export function totalRuns(state: ProbeState): number { return runTimes(state).length; }
function gaps(times: number[]): number[] { return times.slice(1).map((t, i) => t - times[i]).filter((g) => g > 0).sort((a, b) => a - b); }
export function coverageStats(state: ProbeState, windowDays = 7, nowMs = stateNow(state)): CoverageSummary {
  const times = runTimes(state).filter((t) => t >= nowMs - windowDays * DAY && t <= nowMs);
  const intervals = gaps(times);
  const cadence = state.cadenceTargetMinutes && state.cadenceTargetMinutes > 0 ? state.cadenceTargetMinutes : 30;
  const expectedRuns = windowDays * (1440 / cadence);
  return { completedRuns: times.length, expectedRuns, coveragePct: expectedRuns > 0 ? times.length / expectedRuns * 100 : 0, windowDays, medianGapMs: median(intervals), p95GapMs: intervals.length ? percentile(intervals, 95) : null, maxGapMs: intervals.at(-1) ?? null };
}
export function measuredCadenceMs(state: ProbeState, lookback = 12, nowMs = stateNow(state)): number | null {
  return median(gaps(runTimes(state).filter((t) => t <= nowMs).slice(-lookback)));
}
export function recentProbeTimes(state: ProbeState, n = 8, nowMs = stateNow(state)): number[] { return runTimes(state).filter((t) => t <= nowMs).slice(-n).reverse(); }
export function historyDays(state: ProbeState, nowMs = stateNow(state)): number {
  const dates = activeServices(state).map(([slug]) => monitoredSince(state, slug)).filter((s): s is string => s !== null).map(Date.parse).filter((t) => t <= nowMs);
  return dates.length ? Math.max(1, Math.floor((dayStart(nowMs) - dayStart(Math.min(...dates))) / DAY) + 1) : 0;
}
export function formatCadence(ms: number): string {
  const mins = Math.round(ms / 60_000);
  return mins < 60 ? `~${mins}m` : `~${Math.round(mins / 60 * 2) / 2}h`;
}
export function formatDuration(ms: number): string {
  const mins = Math.max(0, Math.floor(ms / 60_000));
  if (mins < 1) return "<1 min";
  if (mins < 60) return `${mins} min`;
  const hrs = Math.floor(mins / 60);
  return hrs < 24 ? `${hrs}h ${mins % 60}m` : `${Math.floor(hrs / 24)}d ${hrs % 24}h`;
}
export function timeAgoFrom(iso: string, nowMs: number): string {
  const ms = nowMs - Date.parse(iso);
  if (!Number.isFinite(ms)) return "unknown";
  if (ms < 10_000) return "just now";
  if (ms < 60_000) return `${Math.floor(ms / 1000)}s ago`;
  if (ms < 3_600_000) return `${Math.floor(ms / 60_000)}m ago`;
  if (ms < DAY) return `${Math.floor(ms / 3_600_000)}h ago`;
  return `${Math.floor(ms / DAY)}d ago`;
}
export function timeAgo(iso: string, nowMs: number): string { return timeAgoFrom(iso, nowMs); }
export function formatUtcTimestamp(isoOrMs: string | number): string {
  const date = new Date(isoOrMs);
  return Number.isFinite(date.getTime()) ? date.toISOString().replace("T", " ").replace(/\.\d{3}Z$/, " UTC") : "unknown";
}
