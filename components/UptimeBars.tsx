"use client";

import { useMemo, useState, type CSSProperties, type Dispatch, type KeyboardEvent, type PointerEvent } from "react";
import { dailyTimeline, uptimeWindow } from "../lib/stats";
import type { ProbeState } from "../lib/types";
import { formatDay, formatPct } from "./format";

const DAYS = 90;
const MOBILE_DAYS = 30;

type Day = ReturnType<typeof dailyTimeline>[number];

function dayKind(day: Day): "before" | "gap" | "ok" | "fail" {
  if (day.data && day.data.total > 0) return day.data.up < day.data.total ? "fail" : "ok";
  return day.beforeMonitoring ? "before" : "gap";
}

export function describeDay(day: Day): string {
  const kind = dayKind(day);
  if (kind === "before") return `${day.date} UTC · before monitoring began`;
  if (kind === "gap") return `${day.date} UTC · no checks recorded`;
  const { up, total } = day.data!;
  return `${day.date} UTC · ${up} of ${total} checks passed (${formatPct((up / total) * 100, 1)})`;
}

/**
 * Daily uptime, oldest to newest. One tab stop: arrow keys move between days.
 * With `onSelect`, a day can be pinned by click, tap, Enter or Space.
 */
export function UptimeStrip({
  state,
  slug,
  name,
  nowMs,
  recentOnMobile = false,
  size = "small",
  selectedDate = null,
  onSelect,
}: {
  state: ProbeState;
  slug: string;
  name: string;
  nowMs: number;
  recentOnMobile?: boolean;
  size?: "small" | "large";
  selectedDate?: string | null;
  onSelect?: Dispatch<string | null>;
}) {
  const days = useMemo(() => dailyTimeline(state, slug, DAYS, nowMs), [state, slug, nowMs]);
  const { monitoredSince } = useMemo(() => uptimeWindow(state, slug, "90d", nowMs), [state, slug, nowMs]);
  const [active, setActive] = useState<number | null>(null);
  const selected = selectedDate === null ? -1 : days.findIndex((day) => day.date === selectedDate);
  const shown = active ?? (selected >= 0 ? selected : null);
  const current = shown ?? DAYS - 1;

  // The older 60 days are hidden by CSS on small screens, so ask the DOM which bar is first.
  const firstVisible = (track: HTMLElement) => (track.children[0].getClientRects().length ? 0 : DAYS - MOBILE_DAYS);
  const indexAt = (event: PointerEvent<HTMLElement>) => {
    const track = event.currentTarget;
    const rect = track.getBoundingClientRect();
    const first = firstVisible(track);
    const offset = Math.floor(((event.clientX - rect.left) / rect.width) * (DAYS - first));
    return Math.min(DAYS - 1, Math.max(first, first + offset));
  };
  const toggle = (index: number) => onSelect?.(days[index].date === selectedDate ? null : days[index].date);

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    const first = firstVisible(event.currentTarget);
    const target = {
      ArrowLeft: current - 1,
      ArrowDown: current - 1,
      ArrowRight: current + 1,
      ArrowUp: current + 1,
      PageDown: current - 7,
      PageUp: current + 7,
      Home: first,
      End: DAYS - 1,
    }[event.key];
    if (target !== undefined) {
      event.preventDefault();
      setActive(Math.min(DAYS - 1, Math.max(first, target)));
    } else if (onSelect && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
      toggle(current);
    } else if (event.key === "Escape") {
      setActive(null);
      onSelect?.(null);
    }
  }

  return (
    <div className="strip" data-size={size} data-recent={recentOnMobile}>
      <div
        className="strip-track"
        role="slider"
        tabIndex={0}
        aria-label={`${name} uptime by day`}
        aria-valuemin={1}
        aria-valuemax={DAYS}
        aria-valuenow={current + 1}
        aria-valuetext={`${describeDay(days[current])}${current === selected ? ", highlighted on chart" : ""}`}
        onPointerMove={(event) => setActive(indexAt(event))}
        onPointerDown={(event) => setActive(indexAt(event))}
        onPointerLeave={(event) => {
          if (event.pointerType === "mouse") setActive(null);
        }}
        onClick={() => {
          if (active !== null) toggle(active);
        }}
        onFocus={() => setActive((index) => index ?? current)}
        onBlur={() => setActive(null)}
        onKeyDown={onKeyDown}
      >
        {days.map((day, i) => {
          const kind = dayKind(day);
          return (
            <span
              key={day.date}
              className="day"
              data-day={kind}
              data-active={i === shown}
              style={kind === "fail" ? ({ "--up": `${((day.data!.up / day.data!.total) * 100).toFixed(1)}%` } as CSSProperties) : undefined}
            />
          );
        })}
      </div>
      <p className="strip-foot" aria-hidden="true">
        {shown !== null ? (
          <strong>{describeDay(days[shown])}</strong>
        ) : (
          <>
            {monitoredSince && days[0].beforeMonitoring ? (
              <span>
                <span className={recentOnMobile && !days[DAYS - MOBILE_DAYS].beforeMonitoring ? "only-wide" : undefined}>
                  Monitored since {formatDay(monitoredSince)}
                </span>
                {recentOnMobile && !days[DAYS - MOBILE_DAYS].beforeMonitoring && (
                  <span className="only-narrow">{formatDay(days[DAYS - MOBILE_DAYS].date)}</span>
                )}
              </span>
            ) : recentOnMobile ? (
              <span>
                <span className="only-wide">{formatDay(days[0].date)}</span>
                <span className="only-narrow">{formatDay(days[DAYS - MOBILE_DAYS].date)}</span>
              </span>
            ) : (
              <span>{formatDay(days[0].date)}</span>
            )}
            <span>Today</span>
          </>
        )}
      </p>
    </div>
  );
}
