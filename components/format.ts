import type { ProbeState, Sample } from "../lib/types";

export const DAY_MS = 86_400_000;

// Spelled out instead of using Intl so server and browser ICU data can't disagree during hydration.
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Dec 13", in UTC. */
export function formatDay(input: string | number): string {
  const date = new Date(input);
  return `${MONTHS[date.getUTCMonth()]} ${date.getUTCDate()}`;
}

/** "2026-12-13 23:49 UTC" */
export function formatUtcMinute(input: string | number): string {
  const date = new Date(input);
  return Number.isFinite(date.getTime()) ? `${date.toISOString().slice(0, 16).replace("T", " ")} UTC` : "unknown";
}

export function formatCount(n: number): string {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** Never rounds a window that contains a failure up to 100%. */
export function formatPct(pct: number, digits = 2): string {
  const text = pct.toFixed(digits);
  return pct < 100 && Number(text) === 100 ? `${(100 - 10 ** -digits).toFixed(digits)}%` : `${text}%`;
}

export function plural(n: number, noun: string): string {
  return `${formatCount(n)} ${noun}${n === 1 ? "" : "s"}`;
}

export function hostOf(url: string): string {
  return url.replace(/^https?:\/\//, "").replace(/\/$/, "");
}

export function shortName(name: string): string {
  return name.length > 16 ? name.split(" ")[0] : name;
}

export function describeFailure(sample: Sample): string {
  if (sample.code > 0) return `HTTP ${sample.code}`;
  return sample.error ? `Failed (${sample.error})` : "No HTTP response";
}

export function sourceLabel(source: ProbeState["source"]): string {
  if (source === "worker-d1") return "Cloudflare Worker + D1";
  if (source === "github-data") return "GitHub Actions + data branch";
  return "Offline snapshot";
}

/** Position on a time axis as an SVG/CSS percentage. */
export function timePct(t: number, start: number, end: number): string {
  return `${(((t - start) / (end - start)) * 100).toFixed(3)}%`;
}
