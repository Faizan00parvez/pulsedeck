import "server-only";
import snapshot from "../data/state.json";
import { ACTIVE_SLUGS, DATA_URL, WORKER_API_URL } from "./services";
import { validateProbeState } from "./probe-state.mjs";
import type { ProbeState } from "./types";

type Source = "worker-d1" | "github-data" | "fallback";
function normalize(json: unknown, source: Source): ProbeState {
  // Retired service records do not belong to the active API contract.
  const envelope = json as ProbeState;
  if (!envelope || !envelope.services || typeof envelope.services !== "object" || Array.isArray(envelope.services)) throw new Error("Invalid probe state");
  const state = { ...envelope, services: Object.fromEntries(Object.entries(envelope.services).filter(([slug]) => ACTIVE_SLUGS.has(slug))) };
  validateProbeState(state);
  return { ...state, source };
}
export async function fetchLiveProbeState(): Promise<{ state: ProbeState; live: boolean; source: Source; fetchedAt: string }> {
  const apiUrl = process.env.PULSEDECK_API_URL ?? WORKER_API_URL;
  const remotes: [string, Source][] = apiUrl ? [[`${apiUrl.replace(/\/$/, "")}/v1/summary`, "worker-d1"], [DATA_URL, "github-data"]] : [[DATA_URL, "github-data"]];
  for (const [url, source] of remotes) {
    try {
      const response = await fetch(url, { next: { revalidate: 60 }, signal: AbortSignal.timeout(5_000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const state = normalize(await response.json(), source);
      return { state, live: true, source, fetchedAt: new Date().toISOString() };
    } catch { /* Try the next source, then the checked-in snapshot. */ }
  }
  return { state: normalize(snapshot, "fallback"), live: false, source: "fallback", fetchedAt: new Date().toISOString() };
}
