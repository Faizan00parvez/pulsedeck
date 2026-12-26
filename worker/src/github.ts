import { USER_AGENT } from "./probe";

const GITHUB_API_BASE = "https://api.github.com";
const GITHUB_TIMEOUT_MS = 15_000;

export interface OpenedIncidentNotification {
  incidentId: string;
  serviceSlug: string;
  serviceName: string;
  serviceUrl: string;
  startedAt: string;
  lastOkBefore: string | null;
  failedChecks: number;
  reason: string | null;
  httpCode: number;
  attempts: number;
}

export interface ClosedIncidentNotification {
  incidentId: string;
  serviceSlug: string;
  serviceName: string;
  serviceUrl: string;
  startedAt: string;
  endedAt: string;
  lastOkBefore: string | null;
  failedChecks: number;
  reason: string | null;
  recoveredHttpCode: number;
  recoveredLatencyMs: number;
}

function githubHeaders(token: string): HeadersInit {
  return {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": USER_AGENT,
    "Content-Type": "application/json",
  };
}

async function githubFetch(
  url: string,
  token: string,
  init: RequestInit = {}
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), GITHUB_TIMEOUT_MS);
  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
      headers: {
        ...githubHeaders(token),
        ...(init.headers ?? {}),
      },
    });
  } finally {
    clearTimeout(timer);
  }
}

function utf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function formatDurationHuman(startedAt: string, endedAt: string): string {
  const diffMs = Math.max(0, Date.parse(endedAt) - Date.parse(startedAt));
  if (!Number.isFinite(diffMs)) return "unknown";
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return "<1 min";
  if (mins < 60) return `${mins} min`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ${mins % 60}m`;
  return `${Math.floor(hrs / 24)}d ${hrs % 24}h`;
}

/**
 * Create a GitHub issue for a newly confirmed PulseDeck incident.
 */
export async function openIncidentIssue(
  token: string,
  repo: string,
  payload: OpenedIncidentNotification
): Promise<{ number: number; url: string }> {
  const body = [
    `Incident \`${payload.incidentId}\` — **${payload.serviceName}** is unreachable.`,
    ``,
    `- Service: \`${payload.serviceSlug}\``,
    `- URL: ${payload.serviceUrl}`,
    `- First failed check: ${payload.startedAt}`,
    `- Last healthy check before outage: ${payload.lastOkBefore ?? "unknown (no prior healthy sample)"}`,
    `- Failure reason: \`${payload.reason ?? "unknown"}\` (HTTP \`${payload.httpCode}\`, ${payload.attempts} attempts)`,
    `- Confirmed failed checks: ${payload.failedChecks}`,
    ``,
    `Opened automatically by the PulseDeck Worker prober. It will close automatically when the service recovers.`,
  ].join("\n");

  const res = await githubFetch(`${GITHUB_API_BASE}/repos/${repo}/issues`, token, {
    method: "POST",
    body: JSON.stringify({
      title: `[incident] ${payload.serviceName} is down`,
      body,
      labels: ["incident"],
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`GitHub open issue failed (${res.status}): ${errText.slice(0, 300)}`);
  }

  const data = (await res.json()) as { number: number; html_url: string };
  return { number: data.number, url: data.html_url };
}

/**
 * Post a recovery comment on the incident's GitHub issue and close it.
 */
export async function closeIncidentIssue(
  token: string,
  repo: string,
  issueNumber: number,
  payload: ClosedIncidentNotification
): Promise<void> {
  const duration = formatDurationHuman(payload.startedAt, payload.endedAt);
  const comment = [
    `Recovered at ${payload.endedAt} (HTTP \`${payload.recoveredHttpCode}\`, ${payload.recoveredLatencyMs}ms).`,
    ``,
    `- Incident: \`${payload.incidentId}\``,
    `- Duration: ${duration}`,
    `- Failed checks: ${payload.failedChecks}`,
    `- Initial reason: \`${payload.reason ?? "unknown"}\``,
    ``,
    `Auto-closed by PulseDeck Worker.`,
  ].join("\n");

  const commentRes = await githubFetch(
    `${GITHUB_API_BASE}/repos/${repo}/issues/${issueNumber}/comments`,
    token,
    {
      method: "POST",
      body: JSON.stringify({ body: comment }),
    }
  );
  if (!commentRes.ok) {
    const errText = await commentRes.text().catch(() => "");
    throw new Error(
      `GitHub comment failed (${commentRes.status}) on #${issueNumber}: ${errText.slice(0, 300)}`
    );
  }

  const closeRes = await githubFetch(
    `${GITHUB_API_BASE}/repos/${repo}/issues/${issueNumber}`,
    token,
    {
      method: "PATCH",
      body: JSON.stringify({ state: "closed" }),
    }
  );
  if (!closeRes.ok) {
    const errText = await closeRes.text().catch(() => "");
    throw new Error(
      `GitHub close failed (${closeRes.status}) on #${issueNumber}: ${errText.slice(0, 300)}`
    );
  }
}

/**
 * Commit a daily `state.json` snapshot to the public `data` branch via GitHub Contents API.
 * Intended to be guarded by `meta.last_git_export_date` so it runs at most once per UTC day.
 */
export async function exportStateSnapshotToGit(
  token: string,
  repo: string,
  branch: string,
  stateJson: string
): Promise<{ committed: boolean; sha?: string }> {
  const pathUrl = `${GITHUB_API_BASE}/repos/${repo}/contents/state.json`;
  const getRes = await githubFetch(
    `${pathUrl}?ref=${encodeURIComponent(branch)}`,
    token,
    { method: "GET" }
  );

  let existingSha: string | undefined;
  if (getRes.status === 200) {
    const existing = (await getRes.json()) as { sha?: string };
    existingSha = existing.sha;
  } else if (getRes.status !== 404) {
    const errText = await getRes.text().catch(() => "");
    throw new Error(
      `GitHub contents GET failed (${getRes.status}): ${errText.slice(0, 300)}`
    );
  }

  const todayUtc = new Date().toISOString().slice(0, 10);
  const putBody: Record<string, string> = {
    message: `snapshot: ${todayUtc} [skip ci] [vercel skip]`,
    content: utf8ToBase64(stateJson),
    branch,
  };
  if (existingSha) {
    putBody.sha = existingSha;
  }

  const putRes = await githubFetch(pathUrl, token, {
    method: "PUT",
    body: JSON.stringify(putBody),
  });

  if (!putRes.ok) {
    const errText = await putRes.text().catch(() => "");
    throw new Error(
      `GitHub contents PUT failed (${putRes.status}): ${errText.slice(0, 300)}`
    );
  }

  const putData = (await putRes.json()) as { commit?: { sha?: string } };
  return { committed: true, sha: putData.commit?.sha };
}
