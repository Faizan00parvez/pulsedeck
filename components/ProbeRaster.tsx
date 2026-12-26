import { Fragment, memo } from "react";
import { SERVICES } from "../lib/services";
import type { ProbeState } from "../lib/types";
import { DAY_MS, plural, shortName, timePct } from "./format";

const DAYS = 7;
const AXIS = [
  { ago: 7, label: "−7d", anchor: "start" },
  { ago: 5, label: "−5d", anchor: "middle" },
  { ago: 3, label: "−3d", anchor: "middle" },
  { ago: 1, label: "−1d", anchor: "middle" },
  { ago: 0, label: "now", anchor: "end" },
] as const;

/** One tick per recorded probe on a true time axis. Time nobody observed stays empty. */
export const ProbeRaster = memo(function ProbeRaster({ state, nowMs }: { state: ProbeState; nowMs: number }) {
  const start = nowMs - DAYS * DAY_MS;
  const rows = SERVICES.map((service) => ({
    service,
    samples: (state.services[service.slug]?.samples ?? []).filter((s) => s.t >= start && s.t <= nowMs),
  }));
  const all = rows.flatMap((row) => row.samples);
  const failed = all.filter((s) => !s.ok).length;
  const summary = `Probe raster for the last 7 days: ${plural(all.length, "recorded check")} across ${SERVICES.length} services, ${all.length - failed} passed and ${failed} failed.`;

  return (
    <figure className="raster">
      <div className="raster-grid" role="img" aria-label={summary}>
        {rows.map(({ service, samples }) => (
          <Fragment key={service.slug}>
            <span>{shortName(service.name)}</span>
            <svg>
              {Array.from({ length: DAYS + 1 }, (_, i) => {
                const x = `${((i / DAYS) * 100).toFixed(3)}%`;
                return <line key={i} x1={x} x2={x} y1="0" y2="24" stroke="var(--panel-rule)" strokeOpacity="0.55" />;
              })}
              <line x1="0" x2="100%" y1="18.5" y2="18.5" stroke="var(--panel-rule)" />
              {samples.map((s) => {
                const x = timePct(s.t, start, nowMs);
                return s.ok ? (
                  <line key={s.t} x1={x} x2={x} y1="7" y2="18" stroke="var(--trace-pass)" strokeWidth={samples.length > 120 ? 0.7 : 1.75} />
                ) : (
                  <svg key={s.t} x={x} y="0" width="1" height="24" overflow="visible">
                    <path d="M-4 1h8L1 6v15h-2V6z" fill="var(--trace-fail)" />
                  </svg>
                );
              })}
            </svg>
          </Fragment>
        ))}
        <span />
        <svg className="raster-axis">
          {AXIS.map(({ ago, label, anchor }) => (
            <text key={ago} x={`${(((DAYS - ago) / DAYS) * 100).toFixed(3)}%`} y="15" textAnchor={anchor}>
              {label}
            </text>
          ))}
        </svg>
      </div>
      <figcaption>7-day probe raster · real check times</figcaption>
    </figure>
  );
});
