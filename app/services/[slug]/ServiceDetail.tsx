"use client";

import Link from "next/link";
import { useState } from "react";
import { describeFailure, formatPct, formatUtcMinute, plural, sourceLabel } from "@/components/format";
import { issueUrl } from "@/components/incident";
import { LatencyChart, RANGES, rangeStart, type ChartRange } from "@/components/LatencyChart";
import { ExternalLink, StatusBadge } from "@/components/ui";
import { UptimeStrip } from "@/components/UptimeBars";
import { useClock } from "@/components/useClock";
import { useProbeState, type ProbeInitialProps } from "@/lib/data";
import { formatDuration, latencyStats, latestSample, serviceStatus, timeAgoFrom, uptimeWindow } from "@/lib/stats";
import type { ServiceDef, ServiceState } from "@/lib/types";

/** Failed days that no incident covers, explained instead of left as an unexplained red bar. */
function unmatchedFailureNotes(svc: ServiceState | undefined): string[] {
  if (!svc) return [];
  const first = svc.samples.reduce<ServiceState["samples"][number] | null>((min, s) => (!min || s.t < min.t ? s : min), null);
  const firstDate = first && !first.ok ? new Date(first.t).toISOString().slice(0, 10) : null;
  return svc.daily
    .filter((day) => day.up < day.total && !svc.incidents.some((i) => i.startedAt.slice(0, 10) <= day.d && (i.endedAt ?? "9999").slice(0, 10) >= day.d))
    .map((day) =>
      day.d === firstDate
        ? `${day.d}: First recorded check failed before baseline established — no incident opened.`
        : `${day.d}: ${plural(day.total - day.up, "failed check")} with no matching incident record.`,
    );
}

export default function ServiceDetail({ service, initialState, initialLive, serverNowIso }: { service: ServiceDef } & ProbeInitialProps) {
  const { slug, name } = service;
  const { state, live, refreshError } = useProbeState(initialState, initialLive, serverNowIso);
  const { now, statsNow } = useClock(serverNowIso);
  const [range, setRange] = useState<ChartRange>(30);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);

  const svc = state.services[slug];
  const last = latestSample(state, slug);
  const latency = latencyStats(state, slug, 30, statsNow);
  const incidents = [...(svc?.incidents ?? [])].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  const notes = unmatchedFailureNotes(svc);

  function selectDate(date: string | null) {
    setSelectedDate(date);
    if (date === null || Date.parse(date) >= rangeStart(range, statsNow)) return;
    setRange(RANGES.find((option) => Date.parse(date) >= rangeStart(option, statsNow)) ?? 90);
  }

  return (
    <div className="shell page">
      <Link href="/" className="link text-sm">
        ←&nbsp;All services
      </Link>
      <div className="heading-row mt-4">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <h1>{name}</h1>
          <span className="tag">
            <StatusBadge status={serviceStatus(state, slug, now)} />
          </span>
        </div>
        <ExternalLink href={service.url}>Open service</ExternalLink>
      </div>
      <p className="lede">{service.description}</p>
      <p className="note mt-2">
        {last ? `${last.ok ? `HTTP ${last.code}` : describeFailure(last)} · last checked ${timeAgoFrom(new Date(last.t).toISOString(), now)}` : "No checks recorded"} ·{" "}
        {sourceLabel(state.source)}
        {!live && (refreshError ? " · last refresh failed" : " · bundled snapshot")}
      </p>

      <dl className="metrics" data-columns="4">
        {(["24h", "7d", "30d"] as const).map((window) => {
          const uptime = uptimeWindow(state, slug, window, statsNow);
          return (
            <div key={window}>
              <dt>{window} uptime</dt>
              <dd className="figure">{uptime.pct === null ? "No data" : formatPct(uptime.pct)}</dd>
              <dd className="sub">{plural(uptime.total, "check")}</dd>
            </div>
          );
        })}
        <div>
          <dt>30d latency</dt>
          <dd className="figure">
            {latency ? (
              <>
                {Math.round(latency.p50)} <small>ms p50</small>
              </>
            ) : (
              "No data"
            )}
          </dd>
          <dd className="sub">{latency ? `${Math.round(latency.p95)} ms p95` : "no successful checks"}</dd>
        </div>
      </dl>

      <section aria-labelledby="latency">
        <h2 id="latency">Response time</h2>
        <LatencyChart
          state={state}
          slug={slug}
          name={name}
          nowMs={statsNow}
          range={range}
          onRangeChange={setRange}
          selectedDate={selectedDate}
          onClearDate={() => setSelectedDate(null)}
        />
      </section>

      <section aria-labelledby="history">
        <div className="heading-row mb-3">
          <h2 id="history">90-day history</h2>
          <p className="note">Select a day to highlight it on the chart above.</p>
        </div>
        <UptimeStrip state={state} slug={slug} name={name} nowMs={statsNow} size="large" selectedDate={selectedDate} onSelect={selectDate} />
        {notes.map((note) => (
          <p className="note mt-3" key={note}>
            {note}
          </p>
        ))}
      </section>

      <section aria-labelledby="incidents">
        <div className="heading-row">
          <h2 id="incidents">Incidents</h2>
          <Link className="link" href="/incidents">
            Full incident log&nbsp;→
          </Link>
        </div>
        {incidents.length === 0 && <p className="lede">No incidents recorded for {name}.</p>}
        {incidents.map((incident) => {
          const from = Date.parse(incident.startedAt);
          return (
            <article className="record" key={incident.id}>
              <div className="record-head">
                <h3>
                  {incident.endedAt ? "Detected to recovered" : "Open since detection"}: {formatDuration((incident.endedAt ? Date.parse(incident.endedAt) : now) - from)}
                </h3>
                {incident.issue !== undefined && <ExternalLink href={issueUrl(incident.issue)}>Issue #{incident.issue}</ExternalLink>}
              </div>
              <p className="record-facts">
                <span className="mono text-[13px]">{formatUtcMinute(from)}</span> to{" "}
                <span className="mono text-[13px]">{incident.endedAt ? formatUtcMinute(incident.endedAt) : "now"}</span>,{" "}
                {plural(incident.failedChecks, "failed check")}
                {incident.reason && `, reason: ${incident.reason}`}.
              </p>
            </article>
          );
        })}
      </section>
    </div>
  );
}
