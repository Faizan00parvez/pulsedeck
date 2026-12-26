"use client";

import { Fragment, useEffect, useState } from "react";
import { describeFailure, formatUtcMinute, plural, timePct } from "@/components/format";
import { issueUrl } from "@/components/incident";
import { ExternalLink } from "@/components/ui";
import { SERVICES } from "@/lib/services";
import { formatDuration } from "@/lib/stats";
import type { Incident, Sample } from "@/lib/types";

export interface RecordedIncident {
  slug: string;
  incident: Incident;
  samples: Sample[];
}

interface DrillIssue {
  number: string;
  incidentId: string;
  opened: Sample;
  lastOk: Sample | null;
  failedChecks: number;
  closed: Sample | null;
}

const STEP = 30 * 60_000;
const WINDOW_STEPS = 12;
const START = Date.UTC(2026, 0, 1, 9);
const BASELINE: Sample = { t: START, ok: true, ms: 118, code: 200, attempts: 1 };

function nextSample(previous: Sample, ok: boolean): Sample {
  const t = previous.t + STEP;
  return ok
    ? { t, ok, ms: 96 + ((t / STEP) % 7) * 11, code: 200, attempts: 1 }
    : { t, ok, ms: 84, code: 503, error: "http_5xx", attempts: 3 };
}

/** Applies the prober's transition rules: open on up→down, count while down, close on recovery. */
function evaluate(samples: Sample[], slug: string): { issue: DrillIssue | null; events: string[] } {
  let issue: DrillIssue | null = null;
  let lastOk: Sample | null = null;
  let opened = 0;
  const events = samples.map((sample, i) => {
    const open: DrillIssue | null = issue && !issue.closed ? issue : null;
    if (sample.ok) {
      lastOk = sample;
      if (!open) return i === 0 ? "Baseline check passed" : "Passed, no change";
      issue = { ...open, closed: sample };
      return "Recovered, issue closed";
    }
    if (open) {
      issue = { ...open, failedChecks: open.failedChecks + 1 };
      return `Still down, failed checks now ${open.failedChecks + 1}`;
    }
    opened += 1;
    issue = { number: `SIM-${opened}`, incidentId: `inc-${slug}-${sample.t}`, opened: sample, lastOk, failedChecks: 1, closed: null };
    return "Went down, issue opened";
  });
  return { issue, events };
}

function Scope({ samples, start, end }: { samples: Sample[]; start: number; end: number }) {
  const visible = samples.filter((s) => s.t >= start);
  const x = (t: number) => timePct(t, start, end);
  const level = (s: Sample) => (s.ok ? 26 : 76);
  return (
    <svg width="100%" height="122" aria-hidden="true">
      {[26, 76].map((y) => (
        <line key={y} x1="0" x2="100%" y1={y} y2={y} stroke="var(--panel-rule)" />
      ))}
      <text x="0" y="16">
        pass
      </text>
      <text x="0" y="94">
        fail
      </text>
      {visible.map((s, i) => {
        const previous = visible[i - 1];
        const colour = s.ok ? "var(--trace-pass)" : "var(--trace-fail)";
        const gap = previous ? s.t - previous.t : 0;
        const long = gap > 2 * STEP;
        return (
          <Fragment key={s.t}>
            {previous && (
              <>
                <line
                  x1={x(previous.t)}
                  x2={x(s.t)}
                  y1={level(previous)}
                  y2={level(previous)}
                  stroke={previous.ok ? "var(--trace-pass)" : "var(--trace-fail)"}
                  strokeWidth={long ? 1.25 : 2}
                  strokeDasharray={long ? "2 6" : undefined}
                />
                {previous.ok !== s.ok && <line x1={x(s.t)} x2={x(s.t)} y1="26" y2="76" stroke={colour} strokeWidth="2" />}
                {long && (
                  <text x={timePct((previous.t + s.t) / 2, start, end)} y={level(previous) + (previous.ok ? 20 : -10)} textAnchor="middle">
                    {formatDuration(gap)}
                  </text>
                )}
              </>
            )}
            <svg x={x(s.t)} y={level(s)} width="1" height="1" overflow="visible">
              {s.ok ? <path d="M-1.5-8h3V8h-3z" fill={colour} /> : <path d="M-6-9H6L1.5-1V9h-3v-10z" fill={colour} />}
            </svg>
          </Fragment>
        );
      })}
      <text x="0" y="119">
        {formatUtcMinute(start).slice(5, 16)}
      </text>
      <text x="100%" y="119" textAnchor="end">
        {formatUtcMinute(end).slice(5)}
      </text>
    </svg>
  );
}

function IssueCard({ issue, service, recorded }: { issue: DrillIssue | null; service: { slug: string; name: string; url: string }; recorded: Incident | null }) {
  if (!issue) {
    return (
      <div className="issue">
        <div className="issue-head">
          <h2>No issue open</h2>
          <p className="note">The first failed check after a passing one opens an issue titled “[incident] {service.name} is down”.</p>
        </div>
        <p className="issue-counter">Repeated failures update D1 state only — no extra issue comments.</p>
      </div>
    );
  }
  const { opened, lastOk, closed } = issue;
  const reason = opened.error ?? recorded?.reason ?? "unknown";
  return (
    <div className="issue">
      <div className="issue-head">
        <h2>
          [incident] {service.name} is down <span>#{issue.number}</span>
        </h2>
        <span className="issue-state" data-state={closed ? "closed" : "open"}>
          {closed ? "✓ Closed" : "● Open"}
        </span>
        <span className="tag ml-2">incident</span>
      </div>
      <div className="issue-block">
        <p className="author">PulseDeck · {formatUtcMinute(opened.t)}</p>
        <p>
          Incident <code>{issue.incidentId}</code> — <strong>{service.name}</strong> is unreachable.
        </p>
        <ul>
          <li>
            Service: <code>{service.slug}</code>
          </li>
          <li>URL: {service.url}</li>
          <li>First failed check: {new Date(opened.t).toISOString()}</li>
          <li>Last healthy check before outage: {lastOk ? new Date(lastOk.t).toISOString() : "unknown (no prior healthy sample)"}</li>
          <li>
            Failure reason: <code>{reason}</code> (HTTP <code>{opened.code}</code>, {opened.attempts ?? "unrecorded"} attempts)
          </li>
          <li>Confirmed failed checks: 1</li>
        </ul>
        <p>Opened automatically by the PulseDeck Worker prober. It will close automatically when the service recovers.</p>
      </div>
      <p className="issue-counter">
        <strong>Failed checks stored: {issue.failedChecks}.</strong> Repeated failures update D1 state only — no extra issue comments.
      </p>
      {closed && (
        <div className="issue-block border-t border-b-0! border-rule">
          <p className="author">PulseDeck commented · {formatUtcMinute(closed.t)}</p>
          <p>
            Recovered at {new Date(closed.t).toISOString()} (HTTP <code>{closed.code}</code>, {closed.ms}ms).
          </p>
          <ul>
            <li>
              Incident: <code>{issue.incidentId}</code>
            </li>
            <li>Duration: {formatDuration(closed.t - opened.t)}</li>
            <li>Failed checks: {issue.failedChecks}</li>
            <li>
              Initial reason: <code>{reason}</code>
            </li>
          </ul>
          <p>Auto-closed by PulseDeck Worker.</p>
        </div>
      )}
      {recorded?.issue !== undefined && (
        <p className="issue-counter border-t border-rule">
          This card uses today’s issue format with the recorded data. The earlier GitHub Actions prober filed the original.{" "}
          <ExternalLink href={issueUrl(recorded.issue)}>Real issue #{recorded.issue}</ExternalLink>
        </p>
      )}
    </div>
  );
}

export default function Replay({ recorded }: { recorded: RecordedIncident }) {
  const [slug, setSlug] = useState(SERVICES[0].slug);
  const [drill, setDrill] = useState<Sample[]>([BASELINE]);
  /** Number of recorded checks revealed so far; null means manual drill. */
  const [step, setStep] = useState<number | null>(null);
  const replaying = step !== null;
  const playing = replaying && step < recorded.samples.length;

  useEffect(() => {
    if (!playing) return;
    const timer = setTimeout(() => setStep((current) => (current === null ? null : current + 1)), 1_400);
    return () => clearTimeout(timer);
  }, [playing, step]);

  const service = SERVICES.find((entry) => entry.slug === slug) ?? SERVICES[0];
  const samples = replaying ? recorded.samples.slice(0, step) : drill;
  const last = samples[samples.length - 1];
  const evaluated = evaluate(samples, slug);
  const issue = replaying && evaluated.issue ? { ...evaluated.issue, number: "1", incidentId: recorded.incident.id } : evaluated.issue;
  const { events } = evaluated;

  const pad = replaying ? (recorded.samples[recorded.samples.length - 1].t - recorded.samples[0].t) * 0.02 : 0;
  const end = replaying ? recorded.samples[recorded.samples.length - 1].t + pad : Math.max(START + WINDOW_STEPS * STEP, last.t);
  const start = replaying ? recorded.samples[0].t - pad : end - WINDOW_STEPS * STEP;

  function reset(nextSlug = slug) {
    setSlug(nextSlug);
    setDrill([BASELINE]);
    setStep(null);
  }
  function send(ok: boolean) {
    const base = replaying ? [BASELINE] : drill;
    setStep(null);
    setDrill([...base, nextSample(base[base.length - 1], ok)]);
  }
  function replay() {
    setSlug(recorded.slug);
    setDrill([BASELINE]);
    setStep(matchMedia("(prefers-reduced-motion: reduce)").matches ? recorded.samples.length : 1);
  }

  const issueText = !issue
    ? "No issue is open."
    : issue.closed
      ? `Issue #${issue.number} is closed after ${plural(issue.failedChecks, "failed check")}.`
      : `Issue #${issue.number} is open with ${plural(issue.failedChecks, "failed check")}.`;

  return (
    <div className="drill">
      <section aria-label="Prober console">
        <div className="drill-controls">
          <label>
            Target
            <select value={slug} onChange={(event) => reset(event.target.value)}>
              {SERVICES.map((entry) => (
                <option key={entry.slug} value={entry.slug}>
                  {entry.name}
                </option>
              ))}
            </select>
          </label>
          <button type="button" className="btn btn-fail" onClick={() => send(false)}>
            Send 503 failure
          </button>
          <button type="button" className="btn btn-primary" onClick={() => send(true)}>
            Send 200 success
          </button>
          <button type="button" className="btn" onClick={() => reset()}>
            Reset
          </button>
          <button type="button" className="btn" onClick={replay}>
            Replay Incident #1
          </button>
        </div>

        <div className="panel scope">
          <p className="scope-top">
            <span>{replaying ? "REPLAY OF RECORDED CHECKS" : "SIMULATION"}</span>
            <span>{formatUtcMinute(last.t)}</span>
          </p>
          <p className="scope-result" data-fail={!last.ok}>
            {last.ok ? `HTTP ${last.code} in ${last.ms} ms` : describeFailure(last)}
          </p>
          <p className="note">{service.name}</p>
          <Scope samples={samples} start={start} end={end} />
        </div>

        <p className="drill-status" role="status" aria-live="polite">
          {events[events.length - 1]}. {issueText}
          {replaying && !playing && " Dotted stretches are hours with no check, so the real outage could have been shorter or longer than recorded."}
        </p>

        <h2 className="mt-4 text-[17px]">Probe log</h2>
        <ol className="drill-log" tabIndex={0} aria-label="Probe log, newest first">
          {samples
            .map((s, i) => (
              <li key={s.t}>
                <time className="mono" dateTime={new Date(s.t).toISOString()}>
                  {formatUtcMinute(s.t)}
                </time>
                <b className="mono font-medium">{s.code > 0 ? s.code : "none"}</b>
                <span>{events[i]}</span>
              </li>
            ))
            .reverse()}
        </ol>
      </section>
      <section aria-label="Simulated GitHub issue">
        <IssueCard issue={issue} service={service} recorded={replaying ? recorded.incident : null} />
      </section>
    </div>
  );
}
