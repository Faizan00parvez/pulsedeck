import type { ReactNode } from "react";
import type { FleetStatus, ServiceHealthStatus } from "../lib/types";

export function ExternalLink({ href, className = "link", children }: { href: string; className?: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={`ext ${className}`}>
      {children}
      <span aria-hidden="true">{"\u00a0↗"}</span>
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}

/** Each status has its own shape so it reads without colour. */
export function StatusGlyph({ status }: { status: FleetStatus | ServiceHealthStatus }) {
  return (
    <svg viewBox="0 0 12 12" aria-hidden="true">
      {status === "operational" && <circle cx="6" cy="6" r="5" fill="currentColor" />}
      {(status === "down" || status === "incident") && <path d="M6 0 12 11.5H0z" fill="currentColor" />}
      {status === "stale" && <circle cx="6" cy="6" r="4.5" fill="none" stroke="currentColor" strokeWidth="2" strokeDasharray="3.5 2" />}
      {status === "unknown" && <path d="M1 6h10" stroke="currentColor" strokeWidth="2.5" />}
    </svg>
  );
}

const LABELS: Record<ServiceHealthStatus, string> = {
  operational: "Operational",
  down: "Down",
  stale: "Stale",
  unknown: "Unknown",
};

export function StatusBadge({ status }: { status: ServiceHealthStatus }) {
  return (
    <span className="badge" data-status={status}>
      <StatusGlyph status={status} />
      {LABELS[status]}
    </span>
  );
}
