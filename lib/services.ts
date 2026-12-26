import registry from "../config/services.json";
import type { ServiceDef } from "./types";

export const SERVICES = registry as ServiceDef[];
export const ACTIVE_SLUGS = new Set<string>(SERVICES.map((service) => service.slug));
export const GITHUB_REPO = "Faizan00parvez/pulsedeck";
export const DATA_BRANCH = "data";
export const DATA_URL = `https://raw.githubusercontent.com/${GITHUB_REPO}/${DATA_BRANCH}/state.json`;
export const WORKER_API_URL =
  process.env.PULSEDECK_API_URL || "https://pulsedeck-prober.faizanparvez30.workers.dev";
