import type { SolvaRunway } from "@t3tools/client-runtime/solva-usage";
import { formatDayShort } from "@t3tools/shared/usageFormat";
import { part, plural, useGT, useLocale } from "gt-react";

import { cn } from "~/lib/utils";

const LEVEL_FILL = {
  low: "bg-destructive/42",
  soon: "bg-warning/36",
  ok: "bg-foreground/20",
} as const;

export const SOLVA_RUNWAY_TEXT = {
  low: "text-destructive-foreground",
  soon: "text-warning-foreground",
  ok: undefined,
} as const;

/** The days before a balance ends, full at 90, and the day it does. */
export function SolvaRunwayBar({
  runway,
  dateClassName,
}: {
  readonly runway: SolvaRunway;
  readonly dateClassName?: string;
}) {
  const gt = useGT();
  const locale = useLocale();
  const { daysLeft, end } = runway;
  const label =
    daysLeft === null
      ? gt`No recent use`
      : daysLeft > 730
        ? gt`Over two years`
        : daysLeft > 365
          ? gt`Over a year`
          : gt`${plural(
              { count: daysLeft },
              {
                one: part`${{ count: daysLeft }} day left`,
                other: part`${{ count: daysLeft }} days left`,
              },
            )}`;
  const date =
    end === null
      ? null
      : daysLeft !== null && daysLeft > 365
        ? new Intl.DateTimeFormat(locale === "en" ? "en-US" : locale, {
            timeZone: "UTC",
            month: "short",
            year: "numeric",
          }).format(Date.parse(end.day))
        : formatDayShort(end.day, locale);
  return (
    <div className="relative h-8 shrink-0 overflow-hidden rounded-md bg-foreground/5 text-xs text-foreground">
      <div
        aria-hidden
        className={cn("absolute inset-y-0 start-0 rounded-md", LEVEL_FILL[runway.level])}
        style={{ width: `${runway.fill * 100}%` }}
      />
      <div className="relative flex h-full items-center justify-between gap-2 ps-2.5 pe-1.5">
        <span className="truncate font-semibold">{label}</span>
        {date === null ? null : (
          <span
            className={cn(
              "shrink-0 rounded-sm bg-background px-1.5 py-0.5 text-2xs",
              dateClassName,
            )}
          >
            {end?.expires ? gt`Ends ${{ date }}` : date}
          </span>
        )}
      </div>
    </div>
  );
}
