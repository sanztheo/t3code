import type { SolvaUsageProvider } from "@t3tools/contracts/solvaUsage";
import { formatDayShort } from "@t3tools/shared/usageFormat";
import { useGT, useLocale } from "gt-react";
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";

import { SolvaProviderMark } from "./solvaUsageProviders";

export function SolvaUsageCard({
  provider,
  note,
  amount,
  amountClassName,
  unit,
  children,
}: {
  readonly provider: SolvaUsageProvider;
  /** At the end of the first line. */
  readonly note: ReactNode;
  readonly amount: string;
  readonly amountClassName?: string | undefined;
  readonly unit?: string | undefined;
  readonly children: ReactNode;
}) {
  return (
    <section
      aria-label={provider.name}
      className="flex min-w-0 flex-col gap-2.5 rounded-lg border p-4 text-xs text-muted-foreground tabular-nums"
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex min-w-0 items-center gap-2 text-sm font-medium text-foreground">
          <SolvaProviderMark provider={provider} />
          <span className="truncate">{provider.name}</span>
        </h3>
        <span className="truncate">{note}</span>
      </div>
      <p className="flex items-baseline gap-2 whitespace-nowrap">
        <span className={cn("text-3xl/8.5 font-semibold text-foreground", amountClassName)}>
          {amount}
        </span>
        <span className="truncate text-xs/4.5">{unit}</span>
      </p>
      {children}
    </section>
  );
}

/** When the provider was last read, in the warning color once its last read failed. */
export function SolvaReadNote({
  provider,
  today,
  refreshed,
}: {
  readonly provider: SolvaUsageProvider;
  readonly today: string;
  /** The figures were just asked for again. */
  readonly refreshed: boolean;
}) {
  const gt = useGT();
  const locale = useLocale();
  const day = provider.readAt?.slice(0, 10);
  if (provider.failed) {
    return (
      <span className="text-warning-foreground">
        {day === undefined
          ? gt`Read failed`
          : gt`Not read since ${{ date: formatDayShort(day, locale) }}`}
      </span>
    );
  }
  if (day === undefined) return null;
  if (day !== today) return gt`Read ${{ date: formatDayShort(day, locale) }}`;
  return refreshed ? gt`Read just now` : gt`Read today`;
}

/** Takes the place of the bar or curve when there is nothing to draw. */
export function SolvaUsageUnread({ children }: { readonly children: ReactNode }) {
  return <div className="min-h-8 rounded-md border border-dashed px-2.5 py-1.5">{children}</div>;
}

export function SolvaUsageHeading({
  title,
  hint,
}: {
  readonly title: ReactNode;
  readonly hint: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
      <h2 className="text-sm font-medium">{title}</h2>
      <span className="text-xs/5 text-muted-foreground">{hint}</span>
    </div>
  );
}
