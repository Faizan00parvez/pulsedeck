/** Runtime validation shared by the server, client refresh, and legacy prober. */
export function validateProbeState(value) {
  const finite = (n) => typeof n === "number" && Number.isFinite(n);
  const record = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
  if (!record(value) || value.version !== 1 || typeof value.updatedAt !== "string" || !record(value.services)) throw new Error("Invalid probe state envelope");
  for (const [slug, svc] of Object.entries(value.services)) {
    if (!record(svc) || !Array.isArray(svc.samples) || !Array.isArray(svc.daily) || !Array.isArray(svc.incidents)) throw new Error(`Invalid service state: ${slug}`);
    if (!svc.samples.every((s) => record(s) && finite(s.t) && typeof s.ok === "boolean" && finite(s.ms) && finite(s.code))) throw new Error(`Invalid samples: ${slug}`);
    if (!svc.daily.every((d) => record(d) && typeof d.d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d.d) && Number.isFinite(Date.parse(d.d)) && finite(d.up) && finite(d.total) && d.up >= 0 && d.total >= d.up && finite(d.p95))) throw new Error(`Invalid daily history: ${slug}`);
    if (!svc.incidents.every((i) => record(i) && typeof i.id === "string" && typeof i.startedAt === "string" && (i.endedAt === null || typeof i.endedAt === "string") && finite(i.failedChecks))) throw new Error(`Invalid incidents: ${slug}`);
  }
  return value;
}
