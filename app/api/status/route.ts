import { NextResponse } from "next/server";
import { fetchLiveProbeState } from "@/lib/server-data";
import { SERVICES } from "@/lib/services";
import { coverageStats, fleetStatus, isStateStale, latencyStats, latestSample, measuredCadenceMs, openIncidents, serviceStatus, staleThresholdMs, totalChecks, uptimeWindow } from "@/lib/stats";

const headers = { "Cache-Control": "public, max-age=30, s-maxage=60, stale-while-revalidate=300" };
const rounded = (n: number | null) => n === null ? null : Math.round(n * 100) / 100;
export async function GET(request: Request) {
  const { state, live, source, fetchedAt } = await fetchLiveProbeState();
  const nowMs = Date.parse(fetchedAt);
  if (new URL(request.url).searchParams.get("full") === "1") {
    return NextResponse.json({ ...state, live, source, serverNow: fetchedAt }, { headers });
  }
  const coverage = coverageStats(state, 7, nowMs);
  const cadence = measuredCadenceMs(state, 12, nowMs);
  return NextResponse.json({
    status: fleetStatus(state, nowMs), live, source, updated_at: state.updatedAt,
    stale: isStateStale(state, nowMs), stale_threshold_minutes: staleThresholdMs(state) / 60_000,
    probe_schedule_target_minutes: 30,
    probe_cadence_minutes: cadence === null ? null : rounded(cadence / 60_000),
    coverage_7d_pct: rounded(coverage.coveragePct), completed_runs_7d: coverage.completedRuns, expected_runs_7d: coverage.expectedRuns,
    total_checks: totalChecks(state), open_incidents: openIncidents(state).length,
    services: SERVICES.map((def) => {
      const last = latestSample(state, def.slug);
      const latency = latencyStats(state, def.slug, 30, nowMs);
      const month = uptimeWindow(state, def.slug, "30d", nowMs);
      return {
        slug: def.slug, name: def.name, url: def.url, status: serviceStatus(state, def.slug, nowMs),
        last_http_code: last?.code ?? null, last_latency_ms: last?.ms ?? null,
        last_checked_at: last ? new Date(last.t).toISOString() : null,
        uptime_24h: rounded(uptimeWindow(state, def.slug, "24h", nowMs).pct),
        uptime_7d: rounded(uptimeWindow(state, def.slug, "7d", nowMs).pct), uptime_30d: rounded(month.pct), checks_30d: month.total,
        latency_p50_ms: latency?.p50 ?? null, latency_p95_ms: latency?.p95 ?? null, latency_avg_ms: latency?.avg ?? null,
      };
    }),
  }, { headers });
}
