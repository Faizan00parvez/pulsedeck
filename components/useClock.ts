"use client";

import { useNow } from "../lib/data";

/**
 * `now` drives relative ages. `statsNow` moves once a minute so memoised charts and
 * aggregates don't recompute on every tick. It rounds up because rounding down would
 * hide a check recorded earlier in the current minute.
 */
export function useClock(serverNowIso: string): { now: number; statsNow: number } {
  const now = useNow(Date.parse(serverNowIso), 5_000);
  return { now, statsNow: Math.ceil(now / 60_000) * 60_000 };
}
