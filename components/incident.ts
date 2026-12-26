import { GITHUB_REPO } from "../lib/services";
import type { Incident, ProbeState } from "../lib/types";

export interface IncidentEvidence {
  /** Last passing check before the failure, or null when none was recorded. */
  lastOk: number | null;
  firstFail: number;
  lastFail: number;
  /** First passing check afterwards, or null while the incident is open. */
  recovered: number | null;
}

/** Older records have no `lastOkBefore`, so it falls back to the recorded samples. */
export function incidentEvidence(state: ProbeState, slug: string, incident: Incident, nowMs: number): IncidentEvidence {
  const samples = state.services[slug]?.samples ?? [];
  const firstFail = Date.parse(incident.startedAt);
  const recovered = incident.endedAt ? Date.parse(incident.endedAt) : null;
  const before = samples.filter((s) => s.ok && s.t < firstFail).map((s) => s.t);
  const failures = samples.filter((s) => !s.ok && s.t >= firstFail && s.t <= (recovered ?? nowMs)).map((s) => s.t);
  return {
    lastOk: incident.lastOkBefore ? Date.parse(incident.lastOkBefore) : before.length ? Math.max(...before) : null,
    firstFail,
    lastFail: failures.length ? Math.max(...failures) : firstFail,
    recovered,
  };
}

export function issueUrl(issue: number): string {
  return `https://github.com/${GITHUB_REPO}/issues/${issue}`;
}
