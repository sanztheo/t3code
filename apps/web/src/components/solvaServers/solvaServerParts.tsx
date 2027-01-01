import {
  formatSolvaAmount,
  formatSolvaWholeUsd,
  type SolvaServerRow,
  type SolvaServerStatus,
  solvaLocalDay,
  solvaStorageUse,
} from "@t3tools/client-runtime/solva-servers";
import { formatSolvaMoney } from "@t3tools/client-runtime/solva-usage";
import type {
  SolvaHost,
  SolvaHostReading,
  SolvaServer,
  SolvaStorage,
} from "@t3tools/contracts/solvaServers";
import { formatDayShort, formatPercent } from "@t3tools/shared/usageFormat";
import { part, plural, useGT, useLocale } from "gt-react";
import type { ComponentProps, ReactNode } from "react";

import { useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { formatShortTimestamp } from "~/timestampFormat";

import { Badge } from "../ui/badge";
import { InlineButton } from "../ui/button";

/** Each host's name, and its color as the text color, for `currentColor` and `bg-current`. */
export const SOLVA_HOST = {
  azure: { name: "Azure", mark: "Az", color: "text-[#1f6fc4] dark:text-[#4aa0f5]" },
  railway: { name: "Railway", mark: "Ra", color: "text-foreground" },
} as const satisfies Record<SolvaHost, { name: string; mark: string; color: string }>;

function SolvaHostMark({ host }: { readonly host: SolvaHost }) {
  const { mark, color } = SOLVA_HOST[host];
  return (
    <span
      aria-hidden
      className={cn(
        "flex size-4 shrink-0 items-center justify-center rounded-sm bg-foreground/8 text-4xs font-semibold",
        color,
      )}
    >
      {mark}
    </span>
  );
}

export function SolvaDot({ className }: { readonly className: string }) {
  return <span aria-hidden className={cn("size-2 shrink-0 rounded-full", className)} />;
}

/** When the figures were read: the latest of the hosts that were. */
export function solvaReadAt(hosts: readonly SolvaHostReading[]): string | null {
  return (
    hosts
      .flatMap(({ readAt }) => readAt ?? [])
      .toSorted()
      .at(-1) ?? null
  );
}

/** Figures and times in words, the same in every view. */
export function useSolvaFormat() {
  const gt = useGT();
  const locale = useLocale();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const time = (at: string) => formatShortTimestamp(at, timestampFormat);
  const amount = (value: number) => formatSolvaAmount(value, locale);
  const percent = (share: number) => formatPercent(share, 0, locale);
  const money = (usd: number, estimated = false) =>
    `${estimated ? "≈\u00a0" : ""}${formatSolvaMoney(usd, "usd", locale)}`;
  return {
    locale,
    time,
    /** The time of an instant of the day of `now`, and the date of an older one. */
    moment: (at: string, now: string | null) => {
      const day = solvaLocalDay(at);
      return now !== null && solvaLocalDay(now) === day ? time(at) : formatDayShort(day, locale);
    },
    amount,
    percent,
    money,
    /** A limit someone set, without the cents of a round amount. */
    limit: (usd: number) => (Number.isInteger(usd) ? formatSolvaWholeUsd(usd, locale) : money(usd)),
    cost: (cost: SolvaServer["cost"]) => (cost === null ? null : money(cost.usd, cost.estimated)),
    cores: (count: number) =>
      gt`${plural({ count }, { one: part`${{ amount: amount(count) }} core`, other: part`${{ amount: amount(count) }} cores` })}`,
    gigabytes: (value: number) => gt`${{ amount: amount(value) }} GB`,
    memory: ({ server, memoryShare }: SolvaServerRow) => {
      if (server.memory === null) return null;
      if (server.memoryGb === null || memoryShare === null) {
        return gt`${{ amount: amount(server.memory) }} GB`;
      }
      return gt`${{ share: percent(memoryShare) }} of ${{ size: amount(server.memoryGb) }} GB`;
    },
    storage: ({ usedGb, totalGb }: Pick<SolvaStorage, "usedGb" | "totalGb">) =>
      gt`${{ used: amount(usedGb) }} GB of ${{ total: amount(totalGb) }} GB`,
    list: (names: readonly string[]) => new Intl.ListFormat(locale).format(names),
  };
}

const STATUS_DOTS: Readonly<Record<SolvaServerStatus, string>> = {
  running: "bg-success",
  busy: "bg-warning",
  full: "bg-destructive",
  updating: "bg-info",
  starting: "bg-info",
  stopping: "bg-info",
  asleep: "bg-muted-foreground",
  scheduled: "bg-muted-foreground",
  disk: "bg-muted-foreground",
  unread: "bg-muted-foreground",
  unknown: "bg-warning",
  down: "bg-current",
};

function useStatusText({ server, status }: SolvaServerRow): string {
  const gt = useGT();
  switch (status) {
    case "running":
      return gt({ context: "state of a server" })`Running`;
    case "busy":
      return gt({ context: "state of a server under heavy load" })`Busy`;
    case "full":
      return gt`Disk almost full`;
    case "updating":
      return gt({ context: "state of a server that receives a new version" })`Updating`;
    case "starting":
      return gt({ context: "state of a server" })`Starting`;
    case "stopping":
      return gt({ context: "state of a server" })`Stopping`;
    case "asleep":
      return gt({ context: "state of a server that is off on purpose" })`Asleep`;
    case "scheduled":
      return gt({ context: "state of a server that runs at set times" })`Scheduled`;
    case "down":
      return gt({ context: "state of a server that is broken" })`Down`;
    case "disk":
      return gt`Disk without a server`;
    case "unread":
      return gt({ context: "state of a server that could not be read" })`Not read`;
    case "unknown":
      return server.stateDetail ?? gt({ context: "state of a server" })`Unknown`;
  }
}

export function SolvaServerStatusLabel({ row }: { readonly row: SolvaServerRow }) {
  const text = useStatusText(row);
  const { status } = row;
  if (status === "down") {
    return (
      <Badge variant="destructive">
        <SolvaDot className={STATUS_DOTS.down} />
        {text}
      </Badge>
    );
  }
  return (
    <span
      className={cn(
        "inline-flex max-w-full min-w-0 items-center gap-2",
        status === "busy" && "text-warning-foreground",
        status === "full" && "text-destructive-foreground",
        (status === "asleep" || status === "disk" || status === "unread") &&
          "text-muted-foreground",
      )}
    >
      <SolvaDot className={STATUS_DOTS[status]} />
      <span className="min-w-0 wrap-anywhere whitespace-normal">{text}</span>
    </span>
  );
}

const SPARK_WIDTH = 96;
const SPARK_HEIGHT = 20;

/** The processor over 24 hours, on a scale that keeps an idle server flat. */
export function SolvaSparkline({
  server,
  className,
}: {
  readonly server: SolvaServer;
  readonly className?: string;
}) {
  const points = server.cpuDay;
  const floor = server.cores === null ? 1 : server.cores / 10;
  const top = Math.max(floor, ...points.map((point) => point ?? 0));
  const step = SPARK_WIDTH / Math.max(1, points.length - 1);
  let path = "";
  points.forEach((point, index) => {
    if (point === null) return;
    const alone = (points[index - 1] ?? null) === null;
    const y = SPARK_HEIGHT - 1 - (point / top) * (SPARK_HEIGHT - 2);
    path += `${alone ? "M" : "L"}${(index * step).toFixed(1)},${y.toFixed(1)}`;
    if (alone && (points[index + 1] ?? null) === null) path += "h1";
  });
  return (
    <svg
      aria-hidden
      viewBox={`0 0 ${SPARK_WIDTH} ${SPARK_HEIGHT}`}
      preserveAspectRatio="none"
      className={cn(
        "h-5 w-24 shrink-0 overflow-visible border-b",
        SOLVA_HOST[server.host].color,
        className,
      )}
    >
      <path
        d={path}
        fill="none"
        stroke="currentColor"
        strokeWidth={1.5}
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

/** The color of a figure that says how full a disk is. */
export const SOLVA_STORAGE_TEXT = {
  ok: undefined,
  high: "text-warning-foreground",
  full: "text-destructive-foreground",
} as const;

/** How full a disk is, in words and as a bar. */
export function SolvaStorageUse({
  disk: { usedGb, totalGb },
}: {
  readonly disk: { readonly usedGb: number | null; readonly totalGb: number };
}) {
  const gt = useGT();
  const format = useSolvaFormat();
  if (usedGb === null) {
    return (
      <span className="text-xs text-muted-foreground">
        {gt`${{ size: format.amount(totalGb) }} GB, use not read`}
      </span>
    );
  }
  const storage = { usedGb, totalGb };
  const { share, level } = solvaStorageUse(storage);
  return (
    <span className="flex flex-col gap-1 py-0.5">
      <span className="flex flex-wrap justify-between gap-x-2 text-xs">
        <span className="truncate">{format.storage(storage)}</span>
        <span className={SOLVA_STORAGE_TEXT[level]}>{format.percent(share)}</span>
      </span>
      <SolvaStorageBar storage={storage} />
    </span>
  );
}

export function SolvaStorageBar({
  storage,
  className,
}: {
  readonly storage: Pick<SolvaStorage, "usedGb" | "totalGb">;
  readonly className?: string;
}) {
  const { share, level } = solvaStorageUse(storage);
  const fill = { ok: "bg-foreground/60", high: "bg-warning", full: "bg-destructive" }[level];
  return (
    <span
      aria-hidden
      className={cn("block h-1.5 overflow-hidden rounded-full bg-foreground/10", className)}
    >
      <span
        className={cn("block h-full min-w-0.5 rounded-full", fill)}
        style={{ width: `${Math.min(1, share) * 100}%` }}
      />
    </span>
  );
}

export function SolvaServerCard({
  title,
  note,
  amount,
  amountClassName,
  unit,
  children,
}: {
  readonly title: ReactNode;
  readonly note: ReactNode;
  readonly amount: string;
  readonly amountClassName?: string | undefined;
  readonly unit?: string | undefined;
  readonly children?: ReactNode;
}) {
  return (
    <section className="flex min-w-0 flex-col gap-2.5 rounded-lg border p-4 text-xs text-muted-foreground">
      <div className="flex flex-wrap items-start justify-between gap-x-2">
        <h2 className="min-w-0 truncate text-sm font-medium text-foreground">{title}</h2>
        <span className="shrink-0">{note}</span>
      </div>
      <p className="flex items-baseline gap-2 whitespace-nowrap">
        <span className={cn("text-3xl/8.5 font-semibold text-foreground", amountClassName)}>
          {amount}
        </span>
        {unit === undefined ? null : <span className="truncate text-xs/4.5">{unit}</span>}
      </p>
      {children === undefined ? null : (
        <div className="mt-auto flex min-h-8 flex-col justify-end">{children}</div>
      )}
    </section>
  );
}

export function SolvaServerLead({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex flex-col justify-center gap-1 pe-3">
      <p className="text-3xl/8.5 font-semibold text-balance">{title}</p>
      <p className="text-xs/4.5 text-muted-foreground">{children}</p>
    </div>
  );
}

/** The first line of a view: what to know, then a few cards. */
export function SolvaServerSummary({ children }: { readonly children: ReactNode }) {
  return (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(13rem,100%),1fr))] gap-3">
      {children}
    </div>
  );
}

export interface SolvaColumn {
  readonly title: string;
  readonly width: string;
  /** Goes on the heading too: alignment, and when the column hides. */
  readonly className?: string;
}

/** Columns have fixed widths, so that several tables line up. */
export function SolvaTable({
  label,
  columns,
  headHidden = false,
  children,
}: {
  readonly label: string;
  readonly columns: readonly SolvaColumn[];
  readonly headHidden?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <table
      aria-label={label}
      className="w-full table-fixed border-separate border-spacing-0 text-sm"
    >
      <colgroup>
        {columns.map(({ title, width, className }) => (
          <col key={title} className={cn(width, className)} />
        ))}
      </colgroup>
      <thead className={headHidden ? "sr-only" : undefined}>
        <tr>
          {columns.map(({ title, className }) => (
            <th
              key={title}
              scope="col"
              className={cn(
                "truncate border-b pb-1 text-start text-xs font-normal text-muted-foreground not-last:pe-2 @2xl:not-last:pe-4",
                className,
              )}
            >
              {title}
            </th>
          ))}
        </tr>
      </thead>
      <tbody className="[&>tr:last-child>*]:border-b-0">{children}</tbody>
    </table>
  );
}

export function SolvaCell({ className, ...props }: ComponentProps<"td">) {
  return (
    <td
      className={cn(
        "truncate border-b py-1.5 align-middle not-last:pe-2 @2xl:not-last:pe-4",
        className,
      )}
      {...props}
    />
  );
}

/** A row that opens its server wherever it is pressed; the button's click reaches the row. */
export function SolvaServerTableRow({
  row,
  onOpen,
  children,
}: {
  readonly row: SolvaServerRow;
  readonly onOpen: (id: string) => void;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const { server } = row;
  return (
    <tr
      className={cn(
        "cursor-pointer hover:bg-foreground/4",
        row.status === "unread" && "opacity-60",
      )}
      onClick={() => onOpen(server.id)}
    >
      <th scope="row" className="border-b py-1.5 pe-2 text-start font-normal @2xl:pe-4">
        <span className="flex min-w-0 items-center gap-2">
          <SolvaHostMark host={server.host} />
          <span className="flex min-w-0 flex-1 flex-col @2xl:flex-row @2xl:items-baseline @2xl:gap-2">
            <span className="flex max-w-full min-w-0 shrink-0">
              <InlineButton className="min-w-0 shrink">
                <span dir="auto" className="truncate">
                  {server.name}
                </span>
              </InlineButton>
            </span>
            <span className="flex max-w-full min-w-0 gap-1.5 text-xs text-muted-foreground">
              {server.calls === undefined ? null : (
                <span className={cn("shrink-0", server.calls > 0 && "text-foreground")}>
                  {gt({
                    context: "phone calls under way on a server",
                  })`${plural({ count: server.calls }, { one: part`${{ count: server.calls }} call`, other: part`${{ count: server.calls }} calls` })}`}
                </span>
              )}
              <span dir="auto" className="truncate">
                {server.role ?? server.place}
              </span>
            </span>
          </span>
        </span>
      </th>
      {children}
    </tr>
  );
}
