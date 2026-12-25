import {
  formatSolvaWholeUsd,
  SOLVA_LAST_WHOLE_DAY,
  type SolvaServerCostSummary,
  solvaServerCostSummary,
} from "@t3tools/client-runtime/solva-servers";
import type { SolvaHost, SolvaServerCosts, SolvaSpending } from "@t3tools/contracts/solvaServers";
import { formatDayShort } from "@t3tools/shared/usageFormat";
import { part, plural, T, useGT } from "gt-react";

import { cn } from "~/lib/utils";

import { SOLVA_USAGE_TITLE } from "../solvaUsage/solvaUsageTitle";
import { InlineButton } from "../ui/button";
import { niceScale } from "../usage/UsageProviderChart";
import {
  SOLVA_HOST,
  SolvaCell,
  type SolvaColumn,
  SolvaDot,
  SolvaTable,
  useSolvaFormat,
} from "./solvaServerParts";

const MEDIUM = "@max-2xl:hidden";

export function SolvaServerCostsView({
  costs,
  spending,
  host,
  known,
  onOpen,
}: {
  readonly costs: SolvaServerCosts;
  readonly spending: SolvaSpending | null;
  readonly host: SolvaHost | null;
  /** Servers that have a detail to open. */
  readonly known: ReadonlySet<string>;
  readonly onOpen: (id: string) => void;
}) {
  const gt = useGT();
  const format = useSolvaFormat();
  const summary = solvaServerCostSummary(costs, host);
  const day = (value: string | undefined) => formatDayShort(value ?? "", format.locale);

  const hostDetail = (entry: SolvaHost) => {
    if (entry === "azure") {
      return costs.azureCreditsUsd === null
        ? gt`Taken from the credits`
        : gt`Taken from the credits, ${{ amount: formatSolvaWholeUsd(costs.azureCreditsUsd, format.locale) }} left`;
    }
    if (spending === null) return gt`Paid by card`;
    const spent = format.money(spending.spentUsd);
    const since = format.moment(spending.periodStart, null);
    return spending.limitUsd === null
      ? gt`Paid by card, ${{ spent }} since ${{ date: since }}`
      : gt`Paid by card, ${{ spent }} of ${{ limit: format.limit(spending.limitUsd) }} since ${{ date: since }}`;
  };

  return (
    <>
      <section className="flex flex-wrap gap-x-8 gap-y-3.5">
        <div className="flex max-w-105 flex-[1_0_17rem] flex-col gap-2.5">
          <div>
            <p className="text-3xl/9 font-semibold">
              {format.money(summary.totalUsd, summary.estimated)}
            </p>
            <p className="text-xs text-muted-foreground">
              {gt`Servers only, ${{ start: day(costs.days[0]) }} to ${{ end: day(costs.days.at(-1)) }}`}
            </p>
          </div>
          {summary.hosts.map((entry) => (
            <div key={entry.host}>
              <p className="flex items-center gap-2 text-sm">
                <HostDot host={entry.host} />
                <span className="flex-1">{SOLVA_HOST[entry.host].name}</span>
                <span className="font-medium">{format.money(entry.usd, entry.estimated)}</span>
              </p>
              <p className="ps-4 text-xs/4.5 text-muted-foreground">{hostDetail(entry.host)}</p>
            </div>
          ))}
          <p className="text-xs/4.5 text-muted-foreground">
            {gt`AI models are not in these figures: they are in ${{ page: SOLVA_USAGE_TITLE }}.`}
          </p>
        </div>
        <DailyCosts days={summary.days} />
      </section>
      <CostTable
        summary={summary}
        lastDay={day(costs.days.at(SOLVA_LAST_WHOLE_DAY))}
        known={known}
        onOpen={onOpen}
      />
    </>
  );
}

function HostDot({ host }: { readonly host: SolvaHost }) {
  return <SolvaDot className={cn("bg-current", SOLVA_HOST[host].color)} />;
}

function DailyCosts({ days }: { readonly days: SolvaServerCostSummary["days"] }) {
  const gt = useGT();
  const format = useSolvaFormat();
  const scale = niceScale(Math.max(...days.map((day) => day.totalUsd)), 3, 0.01);
  const share = (usd: number) => (scale.max === 0 ? 0 : (usd / scale.max) * 100);
  return (
    <div className="flex min-w-0 flex-[999_1_30rem] flex-col gap-2">
      <h2 className="text-sm font-medium">
        <T>Cost per day</T>
      </h2>
      <div className="flex h-55 gap-2 pt-2">
        <div aria-hidden className="relative w-11 shrink-0 @max-2xl:hidden">
          {scale.ticks.map((tick) => (
            <span
              key={tick}
              className="absolute end-0 -translate-y-1/2 text-2xs/3.5 text-muted-foreground"
              style={{ top: `${100 - share(tick)}%` }}
            >
              {scale.max < 3 ? format.money(tick) : formatSolvaWholeUsd(tick, format.locale)}
            </span>
          ))}
        </div>
        <div aria-hidden className="relative min-w-0 flex-1">
          {scale.ticks.map((tick) => (
            <div
              key={tick}
              className="absolute inset-x-0 h-px bg-border"
              style={{ top: `${100 - share(tick)}%` }}
            />
          ))}
          <div className="absolute inset-0 grid grid-cols-7">
            {days.map(({ day, byHost }) => (
              <div
                key={day}
                className="mx-auto flex w-14 max-w-[70%] flex-col justify-end gap-0.5 *:first:rounded-t-sm"
              >
                {(["azure", "railway"] as const).map((host) =>
                  byHost[host] > 0 ? (
                    <div
                      key={host}
                      className={cn("min-h-px bg-current", SOLVA_HOST[host].color)}
                      style={{ height: `${share(byHost[host])}%` }}
                    />
                  ) : null,
                )}
              </div>
            ))}
          </div>
        </div>
      </div>
      <ol
        aria-label={gt`Cost per day`}
        className="grid grid-cols-7 text-center text-2xs/4 text-muted-foreground @2xl:ps-13"
      >
        {days.map(({ day, totalUsd }) => (
          <li key={day}>
            <span className="block">{formatDayShort(day, format.locale)}</span>
            <span className="block">{format.money(totalUsd)}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

function CostTable({
  summary,
  lastDay,
  known,
  onOpen,
}: {
  readonly summary: SolvaServerCostSummary;
  readonly lastDay: string;
  readonly known: ReadonlySet<string>;
  readonly onOpen: (id: string) => void;
}) {
  const gt = useGT();
  const format = useSolvaFormat();
  const columns: readonly SolvaColumn[] = [
    { title: gt`Server`, width: "w-[30%] @max-2xl:w-[46%]" },
    { title: gt`Paid by`, width: "w-[18%]", className: MEDIUM },
    { title: lastDay, width: "w-[12%] @max-2xl:w-[27%]", className: "text-end" },
    { title: gt`7 days`, width: "w-[12%] @max-2xl:w-[27%]", className: "text-end" },
    {
      title: gt`Per month if left on`,
      width: "w-[28%]",
      className: cn("text-end", MEDIUM),
    },
  ];
  const payers = { azure: gt`Azure credits`, railway: gt`Card` };
  return (
    <section className="flex flex-col gap-1.5">
      <div className="flex flex-wrap justify-between gap-x-4 gap-y-1">
        <h2 className="text-sm font-medium">
          <T>By server</T>
        </h2>
        {summary.estimated ? (
          <span className="text-xs/5 text-muted-foreground">
            <T>≈ at the public price, until the host bills it</T>
          </span>
        ) : null}
      </div>
      <SolvaTable label={gt`By server`} columns={columns}>
        {summary.rows.map((row) => {
          const { serverId } = row;
          return (
            <tr key={`${row.host} ${serverId ?? row.name}`}>
              <th scope="row" className="border-b py-1.5 pe-4 text-start font-normal">
                <span className="flex min-w-0 items-center gap-2">
                  <HostDot host={row.host} />
                  {serverId !== null && known.has(serverId) ? (
                    <InlineButton className="min-w-0 shrink" onClick={() => onOpen(serverId)}>
                      <span dir="auto" className="truncate">
                        {row.name}
                      </span>
                    </InlineButton>
                  ) : (
                    <span dir="auto" className="truncate">
                      {row.name}
                    </span>
                  )}
                </span>
              </th>
              <SolvaCell className={cn("text-muted-foreground", MEDIUM)}>
                {payers[row.host]}
              </SolvaCell>
              <SolvaCell className="text-end">
                {format.money(row.dailyUsd.at(SOLVA_LAST_WHOLE_DAY) ?? 0, row.estimated)}
              </SolvaCell>
              <SolvaCell className="text-end">{format.money(row.weekUsd, row.estimated)}</SolvaCell>
              <SolvaCell className={cn("text-end", MEDIUM)}>
                {row.monthUsd === null
                  ? null
                  : `≈\u00a0${formatSolvaWholeUsd(row.monthUsd, format.locale)}`}
              </SolvaCell>
            </tr>
          );
        })}
        {summary.others === null ? null : (
          <tr className="text-muted-foreground">
            <th scope="row" className="truncate border-b py-1.5 ps-4 pe-4 text-start font-normal">
              {gt`${plural({ count: summary.others.count }, { one: part`${{ count: summary.others.count }} other`, other: part`${{ count: summary.others.count }} others` })}`}
            </th>
            <SolvaCell className={MEDIUM} />
            <SolvaCell className="text-end">{format.money(summary.others.lastDayUsd)}</SolvaCell>
            <SolvaCell className="text-end">{format.money(summary.others.weekUsd)}</SolvaCell>
            <SolvaCell className={MEDIUM} />
          </tr>
        )}
      </SolvaTable>
    </section>
  );
}
