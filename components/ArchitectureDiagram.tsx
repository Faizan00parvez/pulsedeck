"use client";

import { useRef, useState, type KeyboardEvent } from "react";
import { GITHUB_REPO } from "../lib/services";
import { formatCadence, timeAgoFrom } from "../lib/stats";
import type { ProbeState } from "../lib/types";
import { formatCount, formatUtcMinute, sourceLabel } from "./format";
import { ExternalLink, StatusGlyph } from "./ui";
import { useClock } from "./useClock";

export interface PipelineFacts {
  source: ProbeState["source"];
  updatedAt: string;
  targetMinutes: number;
  medianGapMs: number | null;
  coveragePct: number;
  completedRuns: number;
  expectedRuns: number;
  totalChecks: number;
  openIncidents: number;
  closedIncidents: number;
  results: { name: string; ok: boolean | null }[];
}

interface Stage {
  id: string;
  name: string;
  what: string;
  input: string;
  output: string;
  failure: string;
  worker: string[];
  backup: string[];
}

const STAGES: Stage[] = [
  {
    id: "schedule",
    name: "Schedule",
    what: "A Cloudflare cron trigger fires at :00 and :30. The Worker rounds the time down to a 30-minute slot, which names the run. The GitHub Actions workflow is the backup and aims for :17 and :47.",
    input: "UTC clock",
    output: "One run, named by its slot",
    failure: "GitHub can delay or skip scheduled workflows. A skipped run leaves a visible gap and lowers coverage. Nothing fills it in.",
    worker: ["worker/wrangler.toml", "worker/src/index.ts"],
    backup: [".github/workflows/probe.yml"],
  },
  {
    id: "probe",
    name: "Probe",
    what: "All five services are requested at the same time with a 10-second timeout, and the full body is read. HTTP 2xx and 3xx pass. Anything else is retried, up to three attempts in total.",
    input: "Service list and URLs",
    output: "Pass or fail, latency, HTTP code, reason, attempts",
    failure: "One slow or broken service can't block the others. A service is marked down only after its third attempt fails.",
    worker: ["worker/src/probe.ts", "worker/src/services.ts"],
    backup: ["scripts/probe.mjs", "config/services.json"],
  },
  {
    id: "store",
    name: "Store",
    what: "The run, its observations, any incident change and any pending alert are written to D1 in one batch. The backup path commits state.json to the data branch.",
    input: "Five probe results",
    output: "Observations, incident state, queued alerts",
    failure: "The batch commits completely or not at all. Repeating a slot can't create duplicate checks, because each service and slot pair is unique.",
    worker: ["worker/src/db.ts", "worker/migrations/0001_init.sql"],
    backup: ["scripts/probe.mjs"],
  },
  {
    id: "alert",
    name: "Alert",
    what: "This stage runs only when a service changes state. Going down opens a GitHub issue. Recovering comments on that issue and closes it. Repeated failures only raise the stored count.",
    input: "Queued opened or closed event",
    output: "GitHub issue opened, or commented on and closed",
    failure: "Outbox retries up to 5× without losing observations, because the check is stored before GitHub is called.",
    worker: ["worker/src/db.ts", "worker/src/github.ts"],
    backup: ["scripts/sync-issues.mjs"],
  },
  {
    id: "serve",
    name: "Serve",
    what: "The Worker publishes a summary. Next.js reads it, validates it and re-renders pages at most once a minute. Open tabs also refresh every minute.",
    input: "Stored checks and incidents",
    output: "These pages and /api/status",
    failure: "If the Worker can't be reached, the site reads the data branch. If that fails too, it shows the bundled snapshot and says so.",
    worker: ["worker/src/summary.ts", "lib/server-data.ts", "app/api/status/route.ts"],
    backup: ["lib/server-data.ts", "data/state.json"],
  },
];

function Files({ paths }: { paths: string[] }) {
  return (
    <ul className="files">
      {paths.map((path) => (
        <li key={path}>
          <ExternalLink href={`https://github.com/${GITHUB_REPO}/blob/main/${path}`}>{path}</ExternalLink>
        </li>
      ))}
    </ul>
  );
}

export function ArchitectureDiagram({ facts, serverNowIso }: { facts: PipelineFacts; serverNowIso: string }) {
  const { now } = useClock(serverNowIso);
  const [selected, setSelected] = useState(0);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const stage = STAGES[selected];
  const known = facts.results.filter((result) => result.ok !== null).length;
  const passed = facts.results.filter((result) => result.ok).length;
  const hasRun = Date.parse(facts.updatedAt) > 0;
  const age = hasRun ? timeAgoFrom(facts.updatedAt, now) : "no run yet";

  const readings: Record<string, string[]> = {
    schedule: [`Target every ${facts.targetMinutes}m`, facts.medianGapMs === null ? "No recent gap to measure" : `Median gap ${formatCadence(facts.medianGapMs)}`],
    probe: known ? [`${passed} of ${facts.results.length} passed`, "on the last run"] : ["No results yet"],
    store: [`${formatCount(facts.totalChecks)} checks`, "recorded so far"],
    alert: ["Only on a state change", `${facts.openIncidents} open, ${facts.closedIncidents} closed`],
    serve: ["Data last updated", age],
  };

  function onKeyDown(event: KeyboardEvent) {
    const target = {
      ArrowRight: (selected + 1) % STAGES.length,
      ArrowDown: (selected + 1) % STAGES.length,
      ArrowLeft: (selected + STAGES.length - 1) % STAGES.length,
      ArrowUp: (selected + STAGES.length - 1) % STAGES.length,
      Home: 0,
      End: STAGES.length - 1,
    }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    setSelected(target);
    tabs.current[target]?.focus();
  }

  const workerActive = facts.source === "worker-d1";
  return (
    <>
      <div className="panel mt-8">
        <dl className="live-facts">
          <div>
            <dt>Active engine</dt>
            <dd>{sourceLabel(facts.source)}</dd>
          </div>
          <div>
            <dt>Last run</dt>
            <dd>
              {hasRun ? `${formatUtcMinute(facts.updatedAt)} (${age})` : "None recorded"}
            </dd>
          </div>
          <div>
            <dt>7-day coverage</dt>
            <dd>
              {facts.coveragePct.toFixed(0)}%, {facts.completedRuns} of {facts.expectedRuns} runs
            </dd>
          </div>
          <div>
            <dt>Latest results</dt>
            <dd>
              <ul className="results">
                {facts.results.map(({ name, ok }) => {
                  const status = ok === null ? "unknown" : ok ? "operational" : "incident";
                  return (
                    <li key={name} data-status={status}>
                      <StatusGlyph status={status} />
                      {name}
                      <span className="sr-only">{ok === null ? "no data" : ok ? "passed" : "failed"}</span>
                    </li>
                  );
                })}
              </ul>
            </dd>
          </div>
        </dl>

        <div className="pipeline" role="tablist" aria-label="Pipeline stages, in execution order" onKeyDown={onKeyDown}>
          {STAGES.map((entry, i) => (
            <button
                key={entry.id}
                type="button"
                role="tab"
                id={`tab-${entry.id}`}
                ref={(node) => {
                  tabs.current[i] = node;
                }}
                className="stage"
                data-branch={entry.id === "alert"}
                aria-selected={i === selected}
                aria-controls="stage-panel"
                tabIndex={i === selected ? 0 : -1}
                onClick={() => setSelected(i)}
              >
                <b>0{i + 1}</b>
                <strong>{entry.name}</strong>
                {readings[entry.id].map((line) => (
                  <span key={line}>{line} </span>
                ))}
              </button>
          ))}
          <span className="wire-label" aria-hidden="true">
            Only if a service changed state
          </span>
        </div>
      </div>

      <div className="stage-detail" role="tabpanel" id="stage-panel" aria-labelledby={`tab-${stage.id}`} tabIndex={0}>
        <div>
          <h2>{stage.name}</h2>
          <p className="lede">{stage.what}</p>
          <dl>
            <div>
              <dt>Input</dt>
              <dd>{stage.input}</dd>
            </div>
            <div>
              <dt>Output</dt>
              <dd>{stage.output}</dd>
            </div>
            <div>
              <dt>If it fails</dt>
              <dd>{stage.failure}</dd>
            </div>
          </dl>
        </div>
        <div>
          <h3>Cloudflare Worker + D1{workerActive && " (active now)"}</h3>
          <Files paths={stage.worker} />
          <h3>GitHub Actions backup{facts.source === "github-data" && " (active now)"}</h3>
          <Files paths={stage.backup} />
        </div>
      </div>
    </>
  );
}
