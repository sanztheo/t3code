import { formatDayShort } from "@t3tools/shared/usageFormat";
import { useLocale } from "gt-react";
import { type PointerEvent, type ReactNode, useState } from "react";

import { cn } from "~/lib/utils";

import {
  areaPath,
  curvePath,
  niceScale,
  smoothCurve,
  valueToY,
  VIEW_HEIGHT,
  VIEW_WIDTH,
} from "../usage/UsageProviderChart";

export interface SolvaChartSeries {
  readonly id: string;
  readonly color: string;
  readonly values: readonly number[];
}

/** One curve per series. `axis` adds graduations; without it the plot is only as high as its peak. */
export function SolvaUsageChart({
  series,
  axis,
  label,
  className,
  onHoverChange,
  renderTooltip,
}: {
  readonly series: readonly SolvaChartSeries[];
  readonly axis?: { readonly count: number; readonly format: (value: number) => string };
  readonly label: string;
  readonly className?: string;
  readonly onHoverChange?: (index: number | null) => void;
  readonly renderTooltip?: (index: number) => ReactNode;
}) {
  const [hovered, setHovered] = useState<number | null>(null);
  const count = series[0]?.values.length ?? 0;
  const peak = Math.max(0, ...series.flatMap((entry) => entry.values));
  const scale = axis ? niceScale(peak, axis.count, 0.01) : { max: peak, ticks: [0] };
  const top = (value: number) => `${(valueToY(value, scale.max) / VIEW_HEIGHT) * 100}%`;

  const hover = (index: number | null) => {
    if (index === hovered) return;
    setHovered(index);
    onHoverChange?.(index);
  };
  const follow = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const index = Math.round(((event.clientX - box.left) / box.width) * (count - 1));
    hover(Math.min(count - 1, Math.max(0, index)));
  };

  const plot = (
    <div
      role="img"
      aria-label={label}
      className="relative min-w-0 flex-1"
      onPointerDown={follow}
      onPointerMove={follow}
      onPointerLeave={() => hover(null)}
    >
      {scale.ticks.map((tick) => (
        <div
          key={tick}
          aria-hidden
          className="absolute inset-x-0 h-px bg-border"
          style={{ top: top(tick) }}
        />
      ))}
      {series.map((entry) => {
        const line = curvePath(
          smoothCurve(
            entry.values.map((value, index) => ({
              x: (index * VIEW_WIDTH) / Math.max(1, count - 1),
              y: valueToY(value, scale.max),
            })),
          ),
        );
        return (
          <svg
            key={entry.id}
            aria-hidden
            viewBox={`0 0 ${VIEW_WIDTH} ${VIEW_HEIGHT}`}
            preserveAspectRatio="none"
            className="absolute inset-0 size-full overflow-visible"
          >
            <path d={areaPath(line)} fill={entry.color} fillOpacity={0.12} />
            <path
              d={line}
              fill="none"
              stroke={entry.color}
              strokeWidth={2}
              vectorEffect="non-scaling-stroke"
            />
          </svg>
        );
      })}
      {hovered === null ? null : (
        <>
          <div
            aria-hidden
            className="absolute inset-y-0 w-px bg-muted-foreground"
            style={{ left: `${(hovered / Math.max(1, count - 1)) * 100}%` }}
          />
          {renderTooltip ? (
            <div
              className={cn(
                "pointer-events-none absolute top-2 z-10 w-46 rounded-xl border bg-popover px-2.5 py-2 text-xs/4.5 text-popover-foreground shadow-lg/10",
                hovered > count / 2 ? "-translate-x-[calc(100%+12px)]" : "translate-x-3",
              )}
              style={{ left: `${(hovered / Math.max(1, count - 1)) * 100}%` }}
            >
              {renderTooltip(hovered)}
            </div>
          ) : null}
        </>
      )}
    </div>
  );

  return (
    <div className={cn("flex gap-2", className)}>
      {axis ? (
        <div aria-hidden className="relative w-11 shrink-0">
          {scale.ticks.map((tick) => (
            <span
              key={tick}
              className="absolute end-0 -translate-y-1/2 text-2xs/3.5 text-muted-foreground tabular-nums"
              style={{ top: top(tick) }}
            >
              {axis.format(tick)}
            </span>
          ))}
        </div>
      ) : null}
      {plot}
    </div>
  );
}

/** The first, middle and last day under a chart. */
export function SolvaChartDays({
  days,
  className,
}: {
  readonly days: readonly string[];
  readonly className?: string;
}) {
  const locale = useLocale();
  const shown = [days[0], days[Math.floor(days.length / 2)], days.at(-1)];
  return (
    <div
      aria-hidden
      className={cn("flex justify-between text-2xs/4 text-muted-foreground", className)}
    >
      {shown.map((day) =>
        day === undefined ? null : <span key={day}>{formatDayShort(day, locale)}</span>,
      )}
    </div>
  );
}
