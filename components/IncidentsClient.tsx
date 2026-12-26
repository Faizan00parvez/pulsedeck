"use client";

import Link from "next/link";
import { Fragment, memo } from "react";
import { useProbeState, type ProbeInitialProps } from "../lib/data";
import { SERVICES } from "../lib/services";
import { allIncidents, formatDuration, historyDays, uptimeWindow } from "../lib/stats";
import type { Incident, ProbeState } from "../lib/types";
import { DAY_MS, formatDay, formatUtcMinute, plural, shortName, timePct } from "./format";
import { incidentEvidence, issueUrl } from "./incident";
import { ExternalLink, StatusBadge } from "./ui";
import { useClock } from "./useClock";

const DAYS = 90;
const nameOf = (slug: string) => SERVICES.find((service) => service.slug === slug)?.name ?? slug;

function summarise(state: ProbeState, nowMs: number): string {
  const incidents = allIncidents(state);
  const period = plural(historyDays(state, nowMs), "day");
  if (!incidents.length) return `No incidents recorded over ${period}.`;
  const names = [...new Set(incidents.map(({ slug }) => nameOf(slug)))];
  const open = incidents.filter(({ incident }) => incident.endedAt === null).length;
  return `${plural(incidents.length, "recorded incident")} over ${period}, affecting ${names.join(", ")}.${open ? ` ${open} still open.` : ""}`;
}

const FleetTimeline = memo(function FleetTimeline({ state, nowMs }: { state: ProbeState; nowMs: number }) {
  const start = Math.floor(nowMs / DAY_MS) * DAY_MS - (DAYS - 1) * DAY_MS;
  const ticks: number[] = [];
  for (let t = Math.floor(nowMs / DAY_MS) * DAY_MS; t >= start; t -= 15 * DAY_MS) ticks.unshift(t);

  return (
    <section className="panel" aria-labelledby="timeline">
      <h2 id="timeline">Last 90 days, all services</h2>
      <div className="lanes">
        {SERVICES.map((service) => {
          const svc = state.services[service.slug];
          const since = uptimeWindow(state, service.slug, "90d", nowMs).monitoredSince;
          const sinceMs = since ? Date.parse(since) : null;
          const startsLate = sinceMs !== null && sinceMs > start + DAY_MS;
          const from = startsLate ? sinceMs : start;
          const labelBefore = (from - start) / (nowMs - start) > 0.45;
          const incidents = (svc?.incidents ?? []).filter((i) => (i.endedAt ? Date.parse(i.endedAt) : nowMs) >= start);
          const loose = (svc?.samples ?? []).filter(
            (s) => !s.ok && s.t >= start && !incidents.some((i) => s.t >= Date.parse(i.startedAt) && s.t <= (i.endedAt ? Date.parse(i.endedAt) : nowMs)),
          );
          return (
            <Fragment key={service.slug}>
              <span>{shortName(service.name)}</span>
              <div className="lane">
                <svg className="lane-svg" aria-hidden="true">
                  {ticks.map((t) => (
                    <line key={t} x1={timePct(t, start, nowMs)} x2={timePct(t, start, nowMs)} y1="0" y2="100%" stroke="var(--panel-rule)" strokeOpacity="0.6" />
                  ))}
                  {sinceMs !== null && <line x1={timePct(from, start, nowMs)} x2="100%" y1="50%" y2="50%" stroke="var(--accent)" strokeWidth="2" />}
                  {startsLate && (
                    <>
                      <line x1={timePct(from, start, nowMs)} x2={timePct(from, start, nowMs)} y1="25%" y2="75%" stroke="var(--accent)" strokeWidth="2" />
                      <text x={timePct(from, start, nowMs)} dx={labelBefore ? -8 : 7} y="50%" dy={labelBefore ? 4 : -6} textAnchor={labelBefore ? "end" : "start"}>
                        Monitored since {formatDay(from)}
                      </text>
                    </>
                  )}
                  {loose.map((s) => (
                    <svg key={s.t} x={timePct(s.t, start, nowMs)} y="50%" width="1" height="1" overflow="visible">
                      <path d="M0-6 6 0 0 6-6 0z" fill="var(--panel)" stroke="var(--trace-fail)" strokeWidth="2" />
                    </svg>
                  ))}
                </svg>
                {incidents.map((incident) => {
                  const a = Math.max(start, Date.parse(incident.startedAt));
                  const b = incident.endedAt ? Date.parse(incident.endedAt) : nowMs;
                  return (
                    <a
                      key={incident.id}
                      className="lane-incident"
                      href={`#${incident.id}`}
                      style={{ left: `min(${timePct(a, start, nowMs)}, 100% - 12px)`, width: `${(((b - a) / (nowMs - start)) * 100).toFixed(3)}%` }}
                      aria-label={`${service.name} incident, detected ${formatUtcMinute(incident.startedAt)}, ${incident.endedAt ? `recovery detected ${formatUtcMinute(incident.endedAt)}` : "still open"}`}
                    />
                  );
                })}
                {loose.length > 0 && (
                  <span className="sr-only">
                    {plural(loose.length, "failed check")} without an incident: {loose.map((s) => formatUtcMinute(s.t)).join(", ")}
                  </span>
                )}
              </div>
            </Fragment>
          );
        })}
        <span />
        <svg className="lane-axis" width="100%" aria-hidden="true">
          {ticks.map((t, i) => (
            <text key={t} className={(ticks.length - 1 - i) % 2 ? "tick-minor" : undefined} x={timePct(t, start, nowMs)} y="18" textAnchor={i === ticks.length - 1 ? "end" : "middle"}>
              {formatDay(t)}
            </text>
          ))}
        </svg>
      </div>
      <ul className="legend">
        <li>
          <svg aria-hidden="true">
            <rect x="3" width="12" height="12" rx="2" fill="var(--trace-fail)" />
          </svg>
          Incident, detected to recovered
        </li>
        <li>
          <svg aria-hidden="true">
            <path d="M9 1 14 6 9 11 4 6z" fill="none" stroke="var(--trace-fail)" strokeWidth="2" />
          </svg>
          Failed check, no incident opened
        </li>
        <li>Dates in UTC</li>
      </ul>
    </section>
  );
});

function IncidentRecord({ state, slug, incident, now }: { state: ProbeState; slug: string; incident: Incident; now: number }) {
  const { lastOk, firstFail, lastFail, recovered } = incidentEvidence(state, slug, incident, now);
  const end = recovered ?? now;
  const before = lastOk === null ? 0 : firstFail - lastOk;
  const confirmed = lastFail - firstFail;
  const after = end - lastFail;
  const issue = incident.issue === undefined ? null : `Issue #${incident.issue}`;
  const steps: { tone?: "ok" | "fail"; title: string; detail: string }[] = [
    { tone: "ok", title: "Last OK", detail: lastOk === null ? "No earlier passing check on record" : formatUtcMinute(lastOk) },
    { tone: "fail", title: "First failure", detail: formatUtcMinute(firstFail) },
    { tone: "fail", title: issue ? `${issue} opened` : "Issue pending", detail: issue ? "After the failed check was stored" : "No issue number on record" },
    recovered ? { tone: "ok", title: "Recovery detected", detail: formatUtcMinute(recovered) } : { title: "Awaiting recovery", detail: "No passing check yet" },
    recovered && issue ? { tone: "ok", title: "Issue closed", detail: "After the passing check was stored" } : { title: issue ? "Issue open" : "No issue to close", detail: issue ? "Closes on recovery" : "None was recorded" },
  ];

  return (
    <article className="record" id={incident.id} aria-labelledby={`${incident.id}-title`}>
      <div className="record-head">
        <h3 id={`${incident.id}-title`}>
          <Link className="link" href={`/services/${slug}`}>
            {nameOf(slug)}
          </Link>
        </h3>
        {recovered ? <span className="tag">Resolved</span> : <StatusBadge status="down" />}
        {incident.issue !== undefined && <ExternalLink href={issueUrl(incident.issue)}>Issue #{incident.issue}</ExternalLink>}
      </div>
      <p className="record-facts">
        <strong>
          {recovered ? "Detected to recovered" : "Open since detection"}: {formatDuration(end - firstFail)}
        </strong>
        , with {plural(incident.failedChecks, "failed check")}
        {incident.reason && ` (${incident.reason})`}. PulseDeck only knows the state at each check.{" "}
        {recovered && lastOk !== null && `Between the last OK and the recovery, the service was down for at most ${formatDuration(recovered - lastOk)}.`}
      </p>

      <div className="window" aria-hidden="true">
        {lastOk !== null && (
          <>
            <span className="edge" />
            <span className="unsure" style={{ flexGrow: before }} />
          </>
        )}
        <span className="seen" style={{ flexGrow: confirmed, flexShrink: 1 }} />
        <span className="unsure" style={{ flexGrow: after }} />
        {recovered && <span className="edge" />}
      </div>
      <div className="window-labels">
        {lastOk !== null && <span>{formatDuration(before)} unobserved before the failure</span>}
        <span>
          {confirmed > 0 && `${formatDuration(confirmed)} between failed checks, then `}
          {formatDuration(after)} unobserved {recovered ? "before recovery" : "since the last check"}
        </span>
      </div>

      <ol className="steps">
        {steps.map((step) => (
          <li key={step.title} data-tone={step.tone}>
            <strong>{step.title}</strong>
            <span>{step.detail}</span>
          </li>
        ))}
      </ol>
    </article>
  );
}

export default function IncidentsClient({ initialState, initialLive, serverNowIso }: ProbeInitialProps) {
  const { state, live, refreshError } = useProbeState(initialState, initialLive, serverNowIso);
  const { now, statsNow } = useClock(serverNowIso);
  const incidents = allIncidents(state);

  return (
    <div className="shell page">
      <h1>Incidents</h1>
      <p className="lede">{summarise(state, statsNow)}</p>
      {!live && <p className="note mt-2">{refreshError ? "The last refresh failed. Showing the most recent data received." : "Live data is unreachable. Showing the bundled snapshot."}</p>}
      <FleetTimeline state={state} nowMs={statsNow} />
      <section aria-labelledby="records">
        <h2 id="records">Incident records</h2>
        {incidents.length === 0 && <p className="lede">A record appears here when a service fails a check after its confirmation retries.</p>}
        {incidents.map(({ slug, incident }) => (
          <IncidentRecord key={`${slug}-${incident.id}`} state={state} slug={slug} incident={incident} now={now} />
        ))}
      </section>
    </div>
  );
}
