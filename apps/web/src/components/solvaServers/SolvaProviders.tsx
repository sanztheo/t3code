import {
  formatSolvaActivity,
  formatSolvaCount,
  formatSolvaMoney,
  type SolvaProviderRow,
  solvaProviderRows,
  sumLastDays,
} from "@t3tools/client-runtime/solva-usage";
import type { SolvaUsageProvider, SolvaUsageReport } from "@t3tools/contracts/solvaUsage";
import { formatCount, formatDayShort, formatPercent } from "@t3tools/shared/usageFormat";
import { part, plural, T, useGT, useLocale, useMessages } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { type ReactNode, useId, useState } from "react";

import { cn } from "~/lib/utils";

import { SOLVA_RUNWAY_TEXT, SolvaRunwayBar } from "../solvaUsage/SolvaRunwayBar";
import { SolvaChartDays, SolvaUsageChart } from "../solvaUsage/SolvaUsageChart";
import {
  SolvaProviderMark,
  solvaProviderAtZero,
  solvaProviderColor,
} from "../solvaUsage/solvaUsageProviders";
import { InlineButton } from "../ui/button";
import { SolvaCell, type SolvaColumn, SolvaServerLead, SolvaTable } from "./solvaServerParts";

const MEDIUM = "@max-2xl:hidden";

export function SolvaProviders({
  report,
  openId,
  onToggle,
}: {
  readonly report: SolvaUsageReport;
  /** The provider whose curve is open. */
  readonly openId: string | null;
  readonly onToggle: (id: string) => void;
}) {
  const gt = useGT();
  const rows = solvaProviderRows(report.providers, report.days.at(-1) ?? "");
  if (rows.length === 0) {
    return (
      <p className="py-12 text-center text-sm text-muted-foreground">
        <T>No provider to show.</T>
      </p>
    );
  }
  const columns: readonly SolvaColumn[] = [
    { title: gt`Provider`, width: "w-[30%] @max-2xl:w-[42%]" },
    {
      title: gt({ context: "column: what is left of a balance" })`Left`,
      width: "w-[16%] @max-2xl:w-[25%]",
    },
    { title: gt`Lasts, full bar at 90 days`, width: "w-[22%] @max-2xl:w-[33%]" },
    { title: gt`Usage, 30 days`, width: "w-[20%]", className: MEDIUM },
    { title: gt`Cost, 30 days`, width: "w-[12%]", className: cn("text-end", MEDIUM) },
  ];
  return (
    <>
      <Lead rows={rows} />
      <SolvaTable label={gt`Providers`} columns={columns}>
        {rows.map((row) => (
          <ProviderRow
            key={row.provider.id}
            row={row}
            days={report.days}
            open={row.provider.id === openId}
            onToggle={() => onToggle(row.provider.id)}
          />
        ))}
      </SolvaTable>
    </>
  );
}

function Lead({ rows }: { readonly rows: readonly SolvaProviderRow[] }) {
  const gt = useGT();
  const [first, second] = rows.flatMap(({ provider, runway }) =>
    runway === null || runway.daysLeft === null || runway.daysLeft > 365
      ? []
      : [{ name: provider.name, days: runway.daysLeft }],
  );
  // An unread balance may be the one that runs out.
  if (first === undefined && rows.some(({ provider, runway }) => provider.failed && !runway)) {
    return null;
  }
  const title =
    first === undefined
      ? gt`No balance runs out within a year`
      : first.days === 0
        ? gt`${{ name: first.name }} has run out`
        : gt`${plural(
            { count: first.days },
            {
              one: part`${{ name: first.name }} runs out in ${{ count: first.days }} day`,
              other: part`${{ name: first.name }} runs out in ${{ count: first.days }} days`,
            },
          )}`;
  return (
    <div className="py-2">
      <SolvaServerLead title={title}>
        {second === undefined
          ? null
          : gt`${plural(
              { count: second.days },
              {
                one: part`Then ${{ name: second.name }}, in ${{ count: second.days }} day.`,
                other: part`Then ${{ name: second.name }}, in ${{ count: second.days }} days.`,
              },
            )}`}
      </SolvaServerLead>
    </div>
  );
}

function ProviderRow({
  row,
  days,
  open,
  onToggle,
}: {
  readonly row: SolvaProviderRow;
  readonly days: readonly string[];
  readonly open: boolean;
  readonly onToggle: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const panelId = useId();
  const { provider, runway, usage } = row;
  const atZero = solvaProviderAtZero(provider.id);
  const line = open ? "border-b-0" : undefined;
  return (
    <>
      <tr className="cursor-pointer hover:bg-foreground/4" onClick={onToggle}>
        <th
          scope="row"
          className={cn("border-b py-1.5 pe-2 text-start font-normal @2xl:pe-4", line)}
        >
          <span className="flex min-w-0 items-center gap-2.5">
            <SolvaProviderMark provider={provider} />
            <span className="flex min-w-0 flex-col items-start">
              <InlineButton className="max-w-full" aria-expanded={open} aria-controls={panelId}>
                <span dir="auto" className="truncate">
                  {provider.name}
                </span>
                <ChevronRightIcon
                  aria-hidden
                  className={cn(
                    "ms-1 size-3.5 shrink-0 text-muted-foreground",
                    open && "rotate-90",
                  )}
                />
              </InlineButton>
              {atZero === null ? null : (
                <span className="max-w-full truncate text-xs text-muted-foreground @max-2xl:whitespace-normal">
                  {m(atZero)}
                </span>
              )}
            </span>
          </span>
        </th>
        <SolvaCell className={line}>
          <span className="flex flex-col">
            <Left row={row} />
            <ReadNote provider={provider} today={days.at(-1) ?? ""} />
          </span>
        </SolvaCell>
        <SolvaCell className={cn(line, "@max-2xl:pe-0!")}>
          {runway === null ? (
            <span className="text-xs text-muted-foreground">
              {provider.failed ? gt`Its balance cannot be read` : gt`No balance to read`}
            </span>
          ) : (
            <SolvaRunwayBar runway={runway} dateClassName="@max-4xl:hidden" />
          )}
        </SolvaCell>
        <SolvaCell className={cn(line, MEDIUM)}>
          {usage === null ? null : (
            <span className="flex items-center gap-2.5">
              <SolvaUsageChart
                className="h-5 w-24 shrink-0 @max-5xl:w-12"
                label={gt`Daily usage of ${{ provider: provider.name }}`}
                series={[
                  { id: provider.id, color: solvaProviderColor(provider.id), values: usage.daily },
                ]}
              />
              <span className="truncate">
                {formatSolvaActivity(usage.total, usage.unit, locale)}{" "}
                <span className="text-xs text-muted-foreground">
                  <UsageUnit unit={usage.unit} />
                </span>
              </span>
            </span>
          )}
        </SolvaCell>
        <SolvaCell className={cn("text-end", line, MEDIUM)}>
          <Cost provider={provider} />
        </SolvaCell>
      </tr>
      {open ? (
        <tr>
          <td id={panelId} colSpan={5} className="border-b pt-1 pb-3.5 ps-6.5">
            <Panel row={row} days={days} />
          </td>
        </tr>
      ) : null}
    </>
  );
}

function Left({ row: { provider, runway } }: { readonly row: SolvaProviderRow }) {
  const gt = useGT();
  const locale = useLocale();
  const { balance } = provider;
  if (balance === null || runway === null) {
    return <span className="text-muted-foreground">{gt`Unknown`}</span>;
  }
  return (
    <span className="truncate">
      <span className={cn("font-medium", SOLVA_RUNWAY_TEXT[runway.level])}>
        {balance.unit === "usd"
          ? formatSolvaMoney(balance.amount, "usd", locale)
          : formatSolvaCount(balance.amount, locale)}
      </span>
      {balance.unit === "usd" ? null : (
        <span className="text-xs text-muted-foreground">
          {" "}
          {balance.computed ? gt`credits, calculated` : gt`credits`}
        </span>
      )}
    </span>
  );
}

/** Nothing when the provider was read today. */
function ReadNote({
  provider: { readAt, failed },
  today,
}: {
  readonly provider: SolvaUsageProvider;
  readonly today: string;
}) {
  const gt = useGT();
  const locale = useLocale();
  const day = readAt?.slice(0, 10);
  if (!failed && (day === undefined || day === today)) return null;
  const date = day === undefined ? null : formatDayShort(day, locale);
  return (
    <span
      className={cn(
        "truncate text-xs",
        failed ? "text-warning-foreground" : "text-muted-foreground",
      )}
    >
      {date === null
        ? gt`Read failed`
        : failed
          ? gt`Not read since ${{ date }}`
          : gt`Read ${{ date }}`}
    </span>
  );
}

function UsageUnit({ unit }: { readonly unit: NonNullable<SolvaProviderRow["usage"]>["unit"] }) {
  const gt = useGT();
  switch (unit) {
    case "tokens":
      return gt`tokens`;
    case "hours":
      return gt`of audio`;
    case "minutes":
      return gt`of calls`;
    case "credits":
      return gt`credits`;
  }
}

function Cost({ provider: { id, cost } }: { readonly provider: SolvaUsageProvider }) {
  const locale = useLocale();
  if (cost === null) return null;
  return (
    <span className="flex flex-col">
      <span>{formatSolvaMoney(sumLastDays(cost.daily), cost.currency, locale)}</span>
      {id === "azure" ? (
        <span className="truncate text-xs text-muted-foreground">
          <T>servers included</T>
        </span>
      ) : null}
    </span>
  );
}

function Panel({
  row: { provider, usage },
  days,
}: {
  readonly row: SolvaProviderRow;
  readonly days: readonly string[];
}) {
  const gt = useGT();
  const locale = useLocale();
  const [hovered, setHovered] = useState<number | null>(null);
  const day = hovered === null ? undefined : days[hovered];
  const { balance, cost } = provider;
  const facts: readonly { readonly label: string; readonly value: ReactNode }[] = [
    ...(balance === null ? [] : [{ label: gt`Pace`, value: <Pace balance={balance} /> }]),
    ...(usage === null
      ? []
      : [
          { label: gt`Highest day`, value: formatSolvaActivity(usage.peak, usage.unit, locale) },
          ...(usage.events.length === 0
            ? []
            : [{ label: gt`Over 30 days`, value: <Events events={usage.events} /> }]),
        ]),
    // Solva pays Azure for these two only, and Azure does not count their requests.
    ...(provider.id === "azure"
      ? [{ label: gt`Models used by`, value: gt`Test benches and assistant` }]
      : []),
    ...(cost === null ? [] : [{ label: gt`Cost, 30 days`, value: <Cost provider={provider} /> }]),
  ];
  return (
    <div className="flex flex-wrap items-end gap-x-8 gap-y-3 text-xs">
      <div className="min-w-0 flex-[999_1_24rem]">
        {usage === null ? (
          <p className="text-muted-foreground">
            <T>Its usage cannot be read</T>
          </p>
        ) : (
          <>
            <p className="pb-1 text-muted-foreground">
              {hovered === null || day === undefined
                ? gt`Usage per day`
                : gt`${{ day: formatDayShort(day, locale) }}: ${{ amount: formatSolvaActivity(usage.daily[hovered] ?? 0, usage.unit, locale) }}`}
            </p>
            <SolvaUsageChart
              className="h-24"
              label={gt`Usage per day`}
              series={[
                { id: provider.id, color: solvaProviderColor(provider.id), values: usage.daily },
              ]}
              onHoverChange={setHovered}
            />
            <SolvaChartDays days={days} />
          </>
        )}
      </div>
      <dl className="grid flex-[1_0_16rem] grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        {facts.map(({ label, value }) => (
          <div key={label} className="contents">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="text-end">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function Pace({ balance }: { readonly balance: NonNullable<SolvaUsageProvider["balance"]> }) {
  const gt = useGT();
  const locale = useLocale();
  if (balance.unit === "credits") {
    const amount = formatSolvaCount(balance.perDay, locale);
    return balance.computed
      ? gt`${{ amount }} credits a day at today’s price`
      : gt`${{ amount }} credits a day`;
  }
  const amount = formatSolvaMoney(balance.perDay, "usd", locale);
  return balance.taxRate > 0
    ? gt`${{ amount }} a day, ${{ rate: formatPercent(balance.taxRate, 0, locale) }} tax included`
    : gt`${{ amount }} a day`;
}

function Events({ events }: Pick<NonNullable<SolvaProviderRow["usage"]>, "events">) {
  const gt = useGT();
  const locale = useLocale();
  return events
    .map(({ unit, total }) => {
      const count = Math.round(total);
      const shown = formatCount(count, locale);
      if (unit === "requests") {
        return gt`${plural({ count }, { one: part`${{ shown }} request`, other: part`${{ shown }} requests` })}`;
      }
      if (unit === "calls") {
        return gt`${plural({ count }, { one: part`${{ shown }} call`, other: part`${{ shown }} calls` })}`;
      }
      return gt`${plural({ count }, { one: part`${{ shown }} SMS segment`, other: part`${{ shown }} SMS segments` })}`;
    })
    .join(", ");
}
