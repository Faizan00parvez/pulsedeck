import type { Metadata } from "next";
import Link from "next/link";
import { ArchitectureDiagram } from "@/components/ArchitectureDiagram";
import { shortName } from "@/components/format";
import { ExternalLink } from "@/components/ui";
import { fetchLiveProbeState } from "@/lib/server-data";
import { GITHUB_REPO, SERVICES } from "@/lib/services";
import { allIncidents, coverageStats, isUp, openIncidents, totalChecks } from "@/lib/stats";

export const revalidate = 60;
export const metadata: Metadata = {
  title: "Architecture",
  description: "How PulseDeck schedules, probes, stores, alerts and serves, with the source files and failure mode for each stage.",
};

const DECISIONS = [
  {
    q: "Why move the schedule to a Cloudflare Worker?",
    a: "GitHub runs scheduled workflows on a best-effort basis. Against a 30-minute target, the median gap between its recorded runs grew to several hours. A Worker cron trigger is built for short, regular jobs, so it is the primary design. The workflow stays as a backup.",
  },
  {
    q: "Why D1 instead of keeping everything in Git?",
    a: "Each run changes observations, incidents and pending alerts together. D1 can commit those in one batch and reject a duplicate slot. A JSON file in a Git branch needs a full rewrite and a push for every run.",
  },
  {
    q: "Then why keep a daily Git snapshot?",
    a: "It is a public copy of the history that anyone can diff, and it gives the site something to read when the Worker is unreachable. Once a day is enough for both.",
  },
  {
    q: "Why use GitHub Issues for incidents?",
    a: "Issues already have timestamps, notifications, comments and an open or closed state. One issue per incident keeps the record next to the code. Repeated failures don't add comments, so an outage doesn't flood the inbox.",
  },
  {
    q: "Why cache pages for a minute?",
    a: "Probes arrive every 30 minutes at best, so rendering on every visit would repeat the same work. A one-minute cache keeps pages quick. Every page shows the age of its data, so you can judge it yourself.",
  },
  {
    q: "What can't this tell you?",
    a: "It checks from one place, once per slot. An outage that starts and ends between two checks is never seen, and an incident's exact length is unknown. That is why the site reports check counts, coverage and gaps next to every uptime figure.",
  },
];

export default async function ArchitecturePage() {
  const { state, source, fetchedAt } = await fetchLiveProbeState();
  const coverage = coverageStats(state, 7, Date.parse(fetchedAt));
  const open = openIncidents(state).length;

  return (
    <div className="shell page">
      <h1>How PulseDeck works</h1>
      <p className="lede">Five stages turn a clock tick into the status page. Select a stage to see its source files, what goes in and out, and what happens when it fails.</p>

      <ArchitectureDiagram
        serverNowIso={fetchedAt}
        facts={{
          source,
          updatedAt: state.updatedAt,
          targetMinutes: state.cadenceTargetMinutes ?? 30,
          medianGapMs: coverage.medianGapMs,
          coveragePct: coverage.coveragePct,
          completedRuns: coverage.completedRuns,
          expectedRuns: coverage.expectedRuns,
          totalChecks: totalChecks(state),
          openIncidents: open,
          closedIncidents: allIncidents(state).length - open,
          results: SERVICES.map((service) => ({ name: shortName(service.name), ok: isUp(state, service.slug) })),
        }}
      />

      <section aria-labelledby="decisions">
        <h2 id="decisions">Design decisions</h2>
        <dl className="qa mt-4">
          {DECISIONS.map(({ q, a }) => (
            <div key={q}>
              <dt>{q}</dt>
              <dd>{a}</dd>
            </div>
          ))}
        </dl>
      </section>

      <div className="mt-8 flex flex-wrap gap-3">
        <Link href="/demo" className="btn btn-primary">
          Run the incident drill&nbsp;→
        </Link>
        <ExternalLink href={`https://github.com/${GITHUB_REPO}/actions/workflows/probe.yml`} className="btn">
          Workflow runs
        </ExternalLink>
      </div>
    </div>
  );
}
