import { DEFAULT_TIMEOUT_MS, type ServiceDef } from "./services";

export const USER_AGENT =
  "PulseDeck-Worker/2.0 (+https://github.com/Faizan00parvez/pulsedeck)";
export const DEFAULT_RETRY_DELAY_MS = 15_000;
export const DEFAULT_MAX_ATTEMPTS = 3;

export type ProbeErrorReason =
  | "timeout"
  | "network"
  | "body_error"
  | "http_5xx"
  | "http_4xx";

export interface ProbeOptions {
  timeoutMs?: number;
  retryDelayMs?: number;
  maxAttempts?: number;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
}

export interface ProbeResult {
  service: ServiceDef;
  probedAt: number;
  ok: boolean;
  latencyMs: number;
  httpCode: number;
  errorReason: ProbeErrorReason | null;
  attempts: number;
}

interface SingleAttemptResult {
  ok: boolean;
  latencyMs: number;
  httpCode: number;
  errorReason: ProbeErrorReason | null;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isAbortError(err: unknown, signal: AbortSignal): boolean {
  if (signal.aborted) return true;
  if (err && typeof err === "object" && "name" in err) {
    return (err as { name: unknown }).name === "AbortError";
  }
  return false;
}

async function probeOnce(
  service: ServiceDef,
  timeoutMs: number,
  fetchImpl: typeof fetch
): Promise<SingleAttemptResult> {
  const start = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    let res: Response;
    try {
      res = await fetchImpl(service.url, {
        method: "GET",
        signal: controller.signal,
        redirect: "follow",
        headers: { "User-Agent": USER_AGENT },
      });
    } catch (err) {
      return {
        ok: false,
        latencyMs: -1,
        httpCode: -1,
        errorReason: isAbortError(err, controller.signal) ? "timeout" : "network",
      };
    }

    // Drain full response body so timing reflects a complete response.
    // Do NOT swallow body read errors: mid-stream aborts/truncations fail as body_error.
    try {
      await res.arrayBuffer();
    } catch {
      return {
        ok: false,
        latencyMs: -1,
        httpCode: res.status,
        errorReason: "body_error",
      };
    }

    const latencyMs = Math.max(0, Date.now() - start);
    if (res.status >= 200 && res.status < 400) {
      return {
        ok: true,
        latencyMs,
        httpCode: res.status,
        errorReason: null,
      };
    }
    if (res.status >= 500) {
      return {
        ok: false,
        latencyMs,
        httpCode: res.status,
        errorReason: "http_5xx",
      };
    }
    if (res.status >= 400) {
      return {
        ok: false,
        latencyMs,
        httpCode: res.status,
        errorReason: "http_4xx",
      };
    }

    return {
      ok: false,
      latencyMs,
      httpCode: res.status,
      errorReason: "network",
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Probe a single service with confirmation retries before declaring it DOWN.
 * Eliminates transient blips while recording exact attempt count and final timestamp.
 */
export async function probeService(
  service: ServiceDef,
  opts: ProbeOptions = {}
): Promise<ProbeResult> {
  const timeoutMs = opts.timeoutMs ?? service.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const retryDelayMs = opts.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
  const maxAttempts = Math.max(1, opts.maxAttempts ?? DEFAULT_MAX_ATTEMPTS);
  const fetchImpl = opts.fetchImpl ?? fetch;
  const sleepImpl = opts.sleepImpl ?? defaultSleep;

  let lastAttempt: SingleAttemptResult = {
    ok: false,
    latencyMs: -1,
    httpCode: -1,
    errorReason: "network",
  };

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    lastAttempt = await probeOnce(service, timeoutMs, fetchImpl);
    if (lastAttempt.ok) {
      return {
        service,
        probedAt: Date.now(),
        ok: true,
        latencyMs: lastAttempt.latencyMs,
        httpCode: lastAttempt.httpCode,
        errorReason: null,
        attempts: attempt,
      };
    }
    if (attempt < maxAttempts && retryDelayMs > 0) {
      await sleepImpl(retryDelayMs);
    }
  }

  return {
    service,
    probedAt: Date.now(),
    ok: false,
    latencyMs: lastAttempt.latencyMs,
    httpCode: lastAttempt.httpCode,
    errorReason: lastAttempt.errorReason ?? "network",
    attempts: maxAttempts,
  };
}

/**
 * Probe all configured services concurrently using Promise.allSettled.
 */
export async function probeAllServices(
  services: readonly ServiceDef[],
  opts: ProbeOptions = {}
): Promise<ProbeResult[]> {
  const settled = await Promise.allSettled(
    services.map((service) => probeService(service, opts))
  );

  return settled.map((entry, idx) => {
    if (entry.status === "fulfilled") {
      return entry.value;
    }
    return {
      service: services[idx],
      probedAt: Date.now(),
      ok: false,
      latencyMs: -1,
      httpCode: -1,
      errorReason: "network",
      attempts: Math.max(1, opts.maxAttempts ?? DEFAULT_MAX_ATTEMPTS),
    };
  });
}
