export interface ServiceDef {
  slug: string;
  name: string;
  url: string;
  description: string;
  timeoutMs?: number;
}

export const DEFAULT_TIMEOUT_MS = 10_000;

/**
 * Active public services monitored by PulseDeck.
 * Keep in sync with the root `config/services.json` (or `lib/services.ts`).
 */
export const SERVICES: readonly ServiceDef[] = [
  {
    slug: "portfolio",
    name: "Portfolio",
    url: "https://faizanxbuilds.github.io/",
    description: "My DevOps & cloud portfolio site.",
    timeoutMs: DEFAULT_TIMEOUT_MS,
  },
  {
    slug: "greet",
    name: "GREET Teacher Training College",
    url: "https://greetteachertrainingcollege.in/",
    description: "Production college website I built and maintain.",
    timeoutMs: DEFAULT_TIMEOUT_MS,
  },
  {
    slug: "deploywatch",
    name: "DeployWatch",
    url: "https://faizanxbuilds.github.io/DeployWatch/",
    description: "My live Kubernetes deployment watcher — Flask, Docker, Helm, ArgoCD.",
    timeoutMs: DEFAULT_TIMEOUT_MS,
  },
  {
    slug: "slip-025",
    name: "Slip 025",
    url: "https://checkout-incident-lab.vercel.app/",
    description: "Trace a slow checkout through shipping.",
    timeoutMs: DEFAULT_TIMEOUT_MS,
  },
  {
    slug: "holdpoint",
    name: "Holdpoint",
    url: "https://faizan00parvez.github.io/holdpoint/",
    description: "Replay a canary rollout and inspect its stop decision.",
    timeoutMs: DEFAULT_TIMEOUT_MS,
  },
];

export const SERVICE_BY_SLUG: ReadonlyMap<string, ServiceDef> = new Map(
  SERVICES.map((svc) => [svc.slug, svc])
);

export const ACTIVE_SERVICE_SLUGS: ReadonlySet<string> = new Set(
  SERVICES.map((svc) => svc.slug)
);
