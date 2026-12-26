"use client";

import { useEffect, useRef, useState } from "react";
import { validateProbeState } from "./probe-state.mjs";
import type { ProbeState } from "./types";

export interface ProbeInitialProps {
  initialState: ProbeState;
  initialLive: boolean;
  serverNowIso: string;
}
export function useProbeState(initialState: ProbeState, initialLive: boolean, initialServerNowIso: string) {
  const [state, setState] = useState(initialState);
  const [live, setLive] = useState(initialLive);
  const [refreshError, setRefreshError] = useState(false);
  const [lastPulseAt, setLastPulseAt] = useState<number | null>(null);
  const [serverNowIso, setServerNowIso] = useState(initialServerNowIso);
  const updatedAt = useRef(initialState.updatedAt);
  const requestId = useRef(0);
  useEffect(() => {
    let cancelled = false;
    let controller: AbortController | undefined;
    const load = async () => {
      const id = ++requestId.current;
      controller?.abort();
      const current = new AbortController();
      controller = current;
      const timer = setTimeout(() => current.abort(), 8_000);
      try {
        const response = await fetch("/api/status?full=1", { signal: current.signal, cache: "no-store" });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const json = await response.json();
        validateProbeState(json);
        if (typeof json.serverNow !== "string" || !Number.isFinite(Date.parse(json.serverNow))) throw new Error("Invalid server time");
        if (cancelled || id !== requestId.current) return;
        if ((Date.parse(json.updatedAt) || 0) < (Date.parse(updatedAt.current) || 0)) return;
        if (json.updatedAt !== updatedAt.current) setLastPulseAt(Date.parse(json.serverNow));
        updatedAt.current = json.updatedAt;
        setState(json as ProbeState);
        setServerNowIso(json.serverNow);
        setLive(json.live === true);
        setRefreshError(false);
      } catch {
        if (!cancelled && id === requestId.current) { setLive(false); setRefreshError(true); }
      } finally { clearTimeout(timer); }
    };
    const interval = setInterval(load, 60_000);
    return () => { cancelled = true; controller?.abort(); clearInterval(interval); };
  }, []);
  return { state, live, refreshError, lastPulseAt, serverNowIso };
}
export function useNow(initialNowMs: number, intervalMs = 30_000): number {
  const [now, setNow] = useState(initialNowMs);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}
