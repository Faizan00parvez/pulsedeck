"use client";

import Link from "next/link";
import { useProbeState, type ProbeInitialProps } from "../lib/data";
import { GITHUB_REPO, SERVICES } from "../lib/services";
import { allIncidents, coverageStats, historyDays, openIncidents, totalChecks } from "../lib/stats";
import { formatCount } from "./format";
import { ProofSection } from "./Proof";
import { ServiceDirectory, StatusPanel } from "./Status";
import { ExternalLink } from "./ui";
import { useClock } from "./useClock";

export default function OverviewClient({ initialState, initialLive, serverNowIso }: ProbeInitialProps) {
  const { state, live, refreshError, lastPulseAt } = useProbeState(initialState, initialLive, serverNowIso);
  const { now, statsNow } = useClock(serverNowIso);
  const coverage = coverageStats(state, 7, statsNow);

  return (
    <div className="shell page">
      <div className="heading-row">
        <h1>System overview</h1>
        <ExternalLink href={`https://github.com/${GITHUB_REPO}`}>Source code</ExternalLink>
      </div>

      <StatusPanel state={state} live={live} refreshError={refreshError} lastPulseAt={lastPulseAt} now={now} statsNow={statsNow} />

      <dl className="metrics">
        <div>
          <dt>Recorded checks</dt>
          <dd className="figure">{formatCount(totalChecks(state))}</dd>
          <dd className="sub">across {SERVICES.length} services</dd>
        </div>
        <div>
          <dt>7-day coverage</dt>
          <dd className="figure">{coverage.coveragePct.toFixed(0)}%</dd>
          <dd className="sub">
            {formatCount(coverage.completedRuns)} / {formatCount(coverage.expectedRuns)} expected runs
          </dd>
        </div>
        <div>
          <dt>Open incidents</dt>
          <dd className="figure">
            <Link className="link" href="/incidents" aria-label={`${openIncidents(state).length} open incidents, view the incident log`}>
              {openIncidents(state).length}
            </Link>
          </dd>
          <dd className="sub">
            {allIncidents(state).length} total in {historyDays(state, statsNow)}d
          </dd>
        </div>
      </dl>

      <section aria-labelledby="health">
        <h2 id="health">Service health</h2>
        <ServiceDirectory state={state} nowMs={statsNow} />
      </section>

      <ProofSection state={state} nowMs={statsNow} />

      <div className="drill-row">
        <p>Want to see how a failed probe opens and closes an incident?</p>
        <Link className="link" href="/demo">
          Run the incident drill&nbsp;→
        </Link>
      </div>
    </div>
  );
}
