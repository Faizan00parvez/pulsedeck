"use client";

import Link from "next/link";
import { Fragment, memo } from "react";
import { SERVICES } from "../lib/services";
import {
  coverageStats,
  fleetStatus,
  formatCadence,
  formatDuration,
  formatUtcTimestamp,
  isUp,
  latencyStats,
  serviceStatus,
  staleThresholdMs,
  timeAgoFrom,
  uptimeWindow,
} from "../lib/stats";
import type { FleetStatus, ProbeState } from "../lib/types";
import { formatPct, hostOf, plural } from "./format";
import { ProbeRaster } from "./ProbeRaster";
import { StatusBadge, StatusGlyph } from "./ui";
import { UptimeStrip } from "./UptimeBars";

const STATE_LABEL: Record<FleetStatus, string> = {
  operational: "Operational",
  incident: "Incident",
  stale: "Stale data",
  unknown: "No data",
};

function passSummary(state: ProbeState): string {
  const passing = SERVICES.filter((service) => isUp(state, service.slug) === true).length;
  return passing === SERVICES.length
    ? `All ${SERVICES.length} services passed their last check`
    : `${passing} of ${SERVICES.length} services passed their last check`;
}

function verdict(state: ProbeState, status: FleetStatus, nowMs: number): { title: string; reason?: string } {
  if (status === "unknown") return { title: "No probe results yet", reason: "Status will appear after the first recorded check." };
  if (status === "stale") {
    const updated = Date.parse(state.updatedAt);
    const age = updated > 0 ? `No probe received in ${formatDuration(nowMs - updated)}` : "No valid probe time on record";
    return {
      title: "Status unverified",
      reason: `${age}. Results older than ${formatDuration(staleThresholdMs(state))} count as stale. ${passSummary(state)}.`,
    };
  }
  if (status === "incident") {
    const down = SERVICES.filter((service) => serviceStatus(state, service.slug, nowMs) === "down");
    return {
      title: down.length === 1 ? `${down[0].name} failed its last check` : `${down.length} services failed their last check`,
      reason: down.length > 1 ? down.map((service) => service.name).join(", ") : undefined,
    };
  }
  return { title: passSummary(state) };
}

export function StatusPanel({
  state,
  live,
  refreshError,
  lastPulseAt,
  now,
  statsNow,
}: {
  state: ProbeState;
  live: boolean;
  refreshError: boolean;
  lastPulseAt: number | null;
  now: number;
  statsNow: number;
}) {
  const status = fleetStatus(state, now);
  const { title, reason } = verdict(state, status, now);
  const coverage = coverageStats(state, 7, statsNow);
  const evidence = [
    ...(status === "unknown" ? [] : [`Checked ${timeAgoFrom(state.updatedAt, now)}`]),
    ...(coverage.medianGapMs === null ? [] : [`median gap ${formatCadence(coverage.medianGapMs)}`]),
    `7d coverage ${coverage.coveragePct.toFixed(0)}%`,
    `target ${state.cadenceTargetMinutes ?? 30}m`,
  ];

  return (
    <section className="panel hero" data-status={status} aria-label="Current status">
      <div>
        <p className="hero-state">
          <span className="glyph">
            <StatusGlyph status={status} />
            {lastPulseAt !== null && <span key={lastPulseAt} className="pulse-once" />}
          </span>
          {STATE_LABEL[status]}
        </p>
        <h2>{title}</h2>
        {reason && <p className="reason">{reason}</p>}
        <p className="evidence" title={formatUtcTimestamp(state.updatedAt)}>
          {evidence.map((part, i) => (
            <Fragment key={part}>
              <span>
                {part}
                {i < evidence.length - 1 && " ·"}
              </span>{" "}
            </Fragment>
          ))}
        </p>
        {!live && (
          <p className="note mt-2" role="status">
            {refreshError ? "The last refresh failed. Showing the most recent data received." : "Live data is unreachable. Showing the bundled snapshot."}
          </p>
        )}
      </div>
      <ProbeRaster state={state} nowMs={statsNow} />
    </section>
  );
}

export const ServiceDirectory = memo(function ServiceDirectory({ state, nowMs }: { state: ProbeState; nowMs: number }) {
  const rows = SERVICES.map((service) => ({ service, status: serviceStatus(state, service.slug, nowMs) })).sort(
    (a, b) => Number(b.status === "down") - Number(a.status === "down"),
  );
  // Explicit roles: the grid layout below would otherwise strip table semantics in some browsers.
  return (
    <table className="directory" role="table">
      <caption className="sr-only">Health of each monitored service</caption>
      <thead role="rowgroup">
        <tr role="row">
          <th role="columnheader" scope="col">Service</th>
          <th role="columnheader" scope="col">Status</th>
          <th role="columnheader" scope="col">
            Uptime by day, <span className="only-wide">90d</span>
            <span className="only-narrow">30d</span>
          </th>
          <th role="columnheader" scope="col">30d uptime</th>
          <th role="columnheader" scope="col">Median latency</th>
          <td role="cell" />
        </tr>
      </thead>
      <tbody role="rowgroup">
        {rows.map(({ service, status }) => {
          const uptime = uptimeWindow(state, service.slug, "30d", nowMs);
          const latency = latencyStats(state, service.slug, 30, nowMs);
          return (
            <tr role="row" key={service.slug} data-status={status}>
              <th role="rowheader" scope="row">
                <Link href={`/services/${service.slug}`}>{service.name}</Link>
                <span className="host">{hostOf(service.url)}</span>
              </th>
              <td role="cell" className="cell-status">
                <StatusBadge status={status} />
              </td>
              <td role="cell" className="cell-strip">
                <UptimeStrip state={state} slug={service.slug} name={service.name} nowMs={nowMs} recentOnMobile />
              </td>
              <td role="cell" className="reading">
                <span className="cell-label">30-day uptime</span>
                {uptime.pct === null ? "No data" : formatPct(uptime.pct)}
                <small>
                  <span className="sr-only">over </span>
                  {plural(uptime.total, "check")}
                </small>
              </td>
              <td role="cell" className="reading">
                <span className="cell-label">Median latency</span>
                {latency === null ? "No data" : `${Math.round(latency.p50)} ms`}
                <small>p50, 30d</small>
              </td>
              <td role="cell" className="cell-arrow" aria-hidden="true">
                →
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
});
