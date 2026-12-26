"use client";

import { memo, useMemo, useState, type Dispatch, type KeyboardEvent, type PointerEvent } from "react";
import { latencyStats } from "../lib/stats";
import type { ProbeState, Sample } from "../lib/types";
import { DAY_MS, describeFailure, formatCount, formatDay, formatUtcMinute, plural, timePct } from "./format";

export type ChartRange = 7 | 30 | 90;
export const RANGES: ChartRange[] = [7, 30, 90];

/** Same UTC-day window that latencyStats() uses, so the chart and the metric strip agree. */
export function rangeStart(range: ChartRange, nowMs: number): number {
  return Math.floor(nowMs / DAY_MS) * DAY_MS - (range - 1) * DAY_MS;
}

const TOP = 30;
const PLOT = 210;
const BASE = TOP + PLOT;
const LANE_TOP = BASE + 12;
const LANE = 26;
const HEIGHT = LANE_TOP + LANE + 24;
const VIEW_W = 1000;
const MAX_DOTS = 400;
const TICK_EVERY: Record<ChartRange, number> = { 7: 1, 30: 5, 90: 15 };

function niceScale(raw: number): { max: number; step: number } {
  const step = [100, 200, 250, 500, 1_000, 2_000, 2_500, 5_000].find((s) => raw / s <= 4) ?? 10_000;
  return { max: Math.ceil(raw / step) * step, step };
}

function medianGap(samples: Sample[]): number {
  const gaps = samples.slice(1).map((s, i) => s.t - samples[i].t).sort((a, b) => a - b);
  return gaps[Math.floor(gaps.length / 2)] ?? 0;
}

/** Splits at failures and at unobserved gaps so the line never implies data nobody recorded. */
function segments(samples: Sample[]): Sample[][] {
  const limit = Math.max(6 * 3_600_000, 2.5 * medianGap(samples));
  const out: Sample[][] = [];
  let current: Sample[] = [];
  let previous: Sample | undefined;
  for (const sample of samples) {
    const broken = previous !== undefined && (sample.t - previous.t > limit || !previous.ok);
    if ((broken || !sample.ok) && current.length) {
      out.push(current);
      current = [];
    }
    if (sample.ok && sample.ms >= 0) current.push(sample);
    previous = sample;
  }
  if (current.length) out.push(current);
  return out;
}

export function sampleResult(sample: Sample): string {
  return sample.ok ? `${formatCount(Math.round(sample.ms))} ms` : describeFailure(sample);
}

export const LatencyChart = memo(function LatencyChart({
  state,
  slug,
  name,
  nowMs,
  range,
  onRangeChange,
  selectedDate,
  onClearDate,
}: {
  state: ProbeState;
  slug: string;
  name: string;
  nowMs: number;
  range: ChartRange;
  onRangeChange: Dispatch<ChartRange>;
  selectedDate: string | null;
  onClearDate: () => void;
}) {
  const [activeT, setActiveT] = useState<number | null>(null);
  const start = rangeStart(range, nowMs);

  const model = useMemo(() => {
    const samples = (state.services[slug]?.samples ?? []).filter((s) => s.t >= start && s.t <= nowMs).sort((a, b) => a.t - b.t);
    const ok = samples.filter((s) => s.ok && s.ms >= 0);
    const failed = samples.filter((s) => !s.ok);
    const stats = latencyStats(state, slug, range, nowMs);
    const scale = niceScale(stats ? Math.max(stats.p95 * 2.2, stats.p50 * 3, 400) : 400);
    const outliers = ok.filter((s) => s.ms > scale.max);
    return { samples, ok, failed, stats, scale, outliers, segs: segments(samples) };
  }, [state, slug, range, start, nowMs]);
  const { samples, ok, failed, stats, scale, outliers, segs } = model;

  const x = (t: number) => timePct(t, start, nowMs);
  const y = (ms: number) => BASE - (Math.min(ms, scale.max) / scale.max) * PLOT;
  const path = segs
    .map((seg) =>
      seg.map((s, i) => `${i ? "L" : "M"}${(((s.t - start) / (nowMs - start)) * VIEW_W).toFixed(2)} ${(y(s.ms) - TOP).toFixed(2)}`).join(""),
    )
    .join("");
  const dots = ok.length <= MAX_DOTS ? ok : segs.filter((seg) => seg.length === 1).flat();

  // Label the largest outliers first and skip any whose tag would overlap one already placed.
  const tagged: Sample[] = [];
  for (const s of [...outliers].sort((a, b) => b.ms - a.ms)) {
    if (tagged.every((other) => Math.abs(other.t - s.t) / (nowMs - start) > 0.2)) tagged.push(s);
  }

  const ticks: number[] = [];
  for (let t = Math.floor(nowMs / DAY_MS) * DAY_MS; t >= start; t -= TICK_EVERY[range] * DAY_MS) ticks.unshift(t);

  const foundIndex = activeT === null ? -1 : samples.findIndex((s) => s.t === activeT);
  const index = foundIndex >= 0 ? foundIndex : samples.length - 1;
  const current = samples[index] as Sample | undefined;
  const scrubbing = foundIndex >= 0;

  function scrub(event: PointerEvent<HTMLElement>) {
    if (!samples.length) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const t = start + ((event.clientX - rect.left) / rect.width) * (nowMs - start);
    setActiveT(samples.reduce((best, s) => (Math.abs(s.t - t) < Math.abs(best.t - t) ? s : best)).t);
  }
  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    const target = {
      ArrowLeft: index - 1,
      ArrowDown: index - 1,
      ArrowRight: index + 1,
      ArrowUp: index + 1,
      PageDown: index - 10,
      PageUp: index + 10,
      Home: 0,
      End: samples.length - 1,
    }[event.key];
    if (event.key === "Escape") setActiveT(null);
    if (target === undefined || !samples.length) return;
    event.preventDefault();
    setActiveT(samples[Math.min(samples.length - 1, Math.max(0, target))].t);
  }

  const dayStart = selectedDate ? Date.parse(selectedDate) : null;
  const attempts = current?.attempts ?? "Not recorded";
  const summary = stats
    ? `${name}, last ${range} days: ${plural(samples.length, "recorded check")}, ${failed.length} failed. Median latency ${Math.round(stats.p50)} ms, 95th percentile ${Math.round(stats.p95)} ms, slowest ${formatCount(Math.round(stats.max))} ms.`
    : `${name}, last ${range} days: no successful checks recorded, ${failed.length} failed.`;
  const recent = [...samples].reverse().filter((s, i) => i < 10 || !s.ok || s.ms > scale.max);

  return (
    <>
      <div className="panel mt-4">
        <div className="chart-head">
          <p className="note">
            {selectedDate ? (
              <>
                {selectedDate} UTC highlighted ·{" "}
                <button type="button" className="link" onClick={onClearDate}>
                  Clear
                </button>
              </>
            ) : (
              `${plural(samples.length, "check")} recorded in ${range} days`
            )}
          </p>
          <div className="segmented" role="group" aria-label="Time range">
            {RANGES.map((option) => (
              <button type="button" key={option} aria-pressed={option === range} aria-label={`${option} days`} onClick={() => onRangeChange(option)}>
                {option}d
              </button>
            ))}
          </div>
        </div>

        <dl className="readout">
          <div>
            <dt>{scrubbing ? "Selected check" : "Latest check"}</dt>
            <dd>{current ? formatUtcMinute(current.t) : "None recorded"}</dd>
          </div>
          <div>
            <dt>{current && !current.ok ? "Result" : "Latency"}</dt>
            <dd data-fail={current ? !current.ok : undefined}>{current ? sampleResult(current) : "No data"}</dd>
          </div>
          <div>
            <dt>HTTP code</dt>
            <dd>{current && current.code > 0 ? current.code : "None"}</dd>
          </div>
          <div>
            <dt>Attempts</dt>
            <dd>{current ? attempts : "None"}</dd>
          </div>
        </dl>

        <div className="chart-body">
          <div className="chart-y" aria-hidden="true">
            {Array.from({ length: Math.round(scale.max / scale.step) + 1 }, (_, i) => i * scale.step).map((ms) => (
              <span key={ms} style={{ top: y(ms) }}>
                {ms ? formatCount(ms) : "0 ms"}
              </span>
            ))}
            <span style={{ top: LANE_TOP + LANE / 2 }}>Failed</span>
          </div>
          <div
            className="chart-plot"
            role="slider"
            tabIndex={0}
            aria-label={`${name} recorded checks. Use arrow keys to step through them.`}
            aria-valuemin={samples.length ? 1 : 0}
            aria-valuemax={samples.length}
            aria-valuenow={index + 1}
            aria-valuetext={
              current
                ? `${formatUtcMinute(current.t)}, ${sampleResult(current)}, HTTP code ${current.code > 0 ? current.code : "none"}, attempts ${String(attempts).toLowerCase()}`
                : "No recorded checks"
            }
            onPointerMove={scrub}
            onPointerDown={scrub}
            onPointerLeave={(event) => {
              if (event.pointerType === "mouse") setActiveT(null);
            }}
            onKeyDown={onKeyDown}
          >
            <svg width="100%" height={HEIGHT} aria-hidden="true">
              {dayStart !== null && dayStart + DAY_MS > start && (
                <rect
                  x={x(Math.max(start, dayStart))}
                  y={TOP}
                  width={`${(((Math.min(nowMs, dayStart + DAY_MS) - Math.max(start, dayStart)) / (nowMs - start)) * 100).toFixed(3)}%`}
                  height={LANE_TOP + LANE - TOP}
                  fill="var(--panel-ink)"
                  fillOpacity="0.2"
                  stroke="var(--panel-ink)"
                />
              )}
              {stats && <rect x="0" y={y(stats.p95)} width="100%" height={Math.max(1, y(stats.p50) - y(stats.p95))} fill="var(--accent)" fillOpacity="0.13" />}
              {Array.from({ length: Math.round(scale.max / scale.step) + 1 }, (_, i) => y(i * scale.step)).map((lineY) => (
                <line key={lineY} x1="0" x2="100%" y1={lineY} y2={lineY} stroke="var(--panel-rule)" />
              ))}
              {stats && <line x1="0" x2="100%" y1={y(stats.p50)} y2={y(stats.p50)} stroke="var(--panel-ink)" strokeDasharray="5 5" strokeOpacity="0.75" />}

              <svg x="0" y={TOP} width="100%" height={PLOT} viewBox={`0 0 ${VIEW_W} ${PLOT}`} preserveAspectRatio="none" overflow="visible">
                <path d={path} fill="none" stroke="var(--trace-pass)" strokeWidth="1.75" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
              </svg>
              {dots.map((s) => s.ms <= scale.max && <circle key={s.t} cx={x(s.t)} cy={y(s.ms).toFixed(2)} r="1.9" fill="var(--trace-pass)" />)}

              {outliers.map((s) => (
                <svg key={s.t} x={x(s.t)} y={TOP} width="1" height="1" overflow="visible">
                  <path d="M0-6 5 0 0 6-5 0z" fill="var(--panel)" stroke="var(--trace-pass)" strokeWidth="1.75" />
                </svg>
              ))}
              {tagged.map((s) => {
                const share = (s.t - start) / (nowMs - start);
                return (
                  <text key={s.t} x={x(s.t)} y={TOP - 12} textAnchor={share < 0.12 ? "start" : share > 0.88 ? "end" : "middle"} style={{ fill: "var(--panel-ink)" }}>
                    {formatCount(Math.round(s.ms))} ms
                  </text>
                );
              })}

              <line x1="0" x2="100%" y1={LANE_TOP + LANE} y2={LANE_TOP + LANE} stroke="var(--panel-rule)" />
              {failed.map((s) => (
                <svg key={s.t} x={x(s.t)} y={LANE_TOP} width="1" height={LANE} overflow="visible">
                  <path d={`M-5 1H5L1.25 8V${LANE}h-2.5V8z`} fill="var(--trace-fail)" />
                </svg>
              ))}
              {failed.length === 0 && (
                <text x="8" y={LANE_TOP + LANE / 2 + 4}>
                  None in this window
                </text>
              )}

              {ticks.map((t, i) => (
                <g key={t} className={(ticks.length - 1 - i) % 2 ? "tick-minor" : undefined}>
                  <line x1={x(t)} x2={x(t)} y1={LANE_TOP + LANE} y2={LANE_TOP + LANE + 5} stroke="var(--panel-muted)" />
                  <text x={x(t)} y={HEIGHT - 3} textAnchor={i === 0 && t === start ? "start" : i === ticks.length - 1 ? "end" : "middle"}>
                    {formatDay(t)}
                  </text>
                </g>
              ))}

              {scrubbing && current && (
                <>
                  <line x1={x(current.t)} x2={x(current.t)} y1={TOP} y2={LANE_TOP + LANE} stroke="var(--panel-ink)" />
                  {current.ok && <circle cx={x(current.t)} cy={y(current.ms)} r="4.5" fill="var(--panel)" stroke="var(--panel-ink)" strokeWidth="2" />}
                </>
              )}
            </svg>
          </div>
        </div>

        <ul className="legend">
          {stats && (
            <>
              <li>
                <svg aria-hidden="true">
                  <path d="M0 6h18" stroke="var(--panel-ink)" strokeDasharray="4 3" />
                </svg>
                p50 {Math.round(stats.p50)} ms
              </li>
              <li>
                <svg aria-hidden="true">
                  <rect width="18" height="12" fill="var(--accent)" fillOpacity="0.28" />
                </svg>
                p50 to p95 ({Math.round(stats.p95)} ms)
              </li>
            </>
          )}
          {outliers.length > 0 && (
            <li>
              <svg aria-hidden="true">
                <path d="M9 0 14 6 9 12 4 6z" fill="none" stroke="var(--trace-pass)" strokeWidth="1.75" />
              </svg>
              Above {formatCount(scale.max)} ms, pinned to the top
            </li>
          )}
          <li>Breaks in the line are times with no recorded check</li>
        </ul>
      </div>

      <details className="data-summary">
        <summary>Chart data as text</summary>
        <p className="mt-3">{summary}</p>
        {recent.length > 0 && (
          <table className="data-table">
            <caption className="sr-only">The 10 most recent checks, plus every failure and off-scale result in this window</caption>
            <thead>
              <tr>
                <th scope="col">Checked at</th>
                <th scope="col">Result</th>
                <th scope="col">HTTP code</th>
              </tr>
            </thead>
            <tbody>
              {recent.map((s) => (
                <tr key={s.t}>
                  <td className="mono">{formatUtcMinute(s.t)}</td>
                  <td>{sampleResult(s)}</td>
                  <td>{s.code > 0 ? s.code : "None"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </details>
    </>
  );
});
