import { memo } from "react";
import { GITHUB_REPO } from "../lib/services";
import { formatDuration, recentProbeTimes } from "../lib/stats";
import type { ProbeState } from "../lib/types";
import { formatUtcMinute, sourceLabel } from "./format";
import { ExternalLink } from "./ui";

const REPO_URL = `https://github.com/${GITHUB_REPO}`;

export const ProofSection = memo(function ProofSection({ state, nowMs }: { state: ProbeState; nowMs: number }) {
  // One extra run gives the oldest visible row its gap.
  const times = recentProbeTimes(state, 9, nowMs);
  const probes = times.slice(0, 8);

  return (
    <section aria-labelledby="activity">
      <div className="heading-row">
        <h2 id="activity">Probe activity</h2>
        <span className="tag">Source: {sourceLabel(state.source)}</span>
      </div>
      {probes.length > 0 ? (
        <ol className="ledger" aria-label="Most recent probe runs">
          {probes.map((t, i) => (
            <li key={t}>
              <time className="mono" dateTime={new Date(t).toISOString()}>
                {formatUtcMinute(t)}
              </time>
              {times[i + 1] !== undefined && <span>{formatDuration(t - times[i + 1])} after previous</span>}
            </li>
          ))}
        </ol>
      ) : (
        <p className="lede">Probe times will appear here after the first recorded run.</p>
      )}
      <p className="link-row">
        <ExternalLink href={`${REPO_URL}/actions/workflows/probe.yml`}>Workflow runs</ExternalLink>
        <ExternalLink href={`${REPO_URL}/commits/data`}>Probe commits</ExternalLink>
        <a className="link" href="/api/status">
          JSON API&nbsp;→
        </a>
      </p>
    </section>
  );
});
