import type { Metadata } from "next";
import { fetchLiveProbeState } from "@/lib/server-data";
import { SERVICES } from "@/lib/services";
import Replay, { type RecordedIncident } from "./Replay";

export const revalidate = 60;
export const metadata: Metadata = {
  title: "Incident drill",
  description: "Send simulated probe results and watch a GitHub issue open and close, or replay the recorded DeployWatch incident.",
};

// Samples age out of the live data after 90 days. These are the recorded values, kept so the replay still works.
const RECORDED: RecordedIncident = {
  slug: "deploywatch",
  incident: { id: "inc-1797205759096", startedAt: "2026-12-13T23:49:19.096Z", endedAt: "2026-12-14T14:08:24.612Z", failedChecks: 1, issue: 1 },
  samples: [
    { t: 1797101869240, ok: true, ms: 87, code: 200 },
    { t: 1797148720120, ok: true, ms: 59, code: 200 },
    { t: 1797205759096, ok: false, ms: -1, code: -1 },
    { t: 1797257304612, ok: true, ms: 68, code: 200 },
  ],
};

async function loadIncidentOne(): Promise<RecordedIncident> {
  const { state } = await fetchLiveProbeState();
  for (const { slug } of SERVICES) {
    const svc = state.services[slug];
    const incident = svc?.incidents.find((entry) => entry.issue === 1 && entry.endedAt !== null);
    if (!svc || !incident) continue;
    const from = Date.parse(incident.startedAt);
    const to = Date.parse(incident.endedAt!);
    const samples = [...svc.samples.filter((s) => s.t < from).slice(-2), ...svc.samples.filter((s) => s.t >= from && s.t <= to)];
    if (samples.some((s) => !s.ok) && samples[0].ok && samples[samples.length - 1].ok) return { slug, incident, samples };
  }
  return RECORDED;
}

export default async function DemoPage() {
  return (
    <div className="shell page">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <h1>Incident drill</h1>
        <span className="tag font-mono">SIMULATION</span>
      </div>
      <p className="lede">Decide what the next probe returns and watch the GitHub issue respond. Nothing here touches the real services, the stored history or GitHub.</p>
      <Replay recorded={await loadIncidentOne()} />
    </div>
  );
}
