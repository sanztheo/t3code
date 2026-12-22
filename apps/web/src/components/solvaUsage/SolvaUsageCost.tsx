import {
  formatSolvaMoney,
  solvaCost,
  solvaCostBins,
  type SolvaCostRow,
  type SolvaCostScope,
  sumLastDays,
} from "@t3tools/client-runtime/solva-usage";
import type { SolvaUsageProvider } from "@t3tools/contracts/solvaUsage";
import { formatDayShort, formatPercent } from "@t3tools/shared/usageFormat";
import { T, useGT, useLocale } from "gt-react";
import { type ReactNode, useState } from "react";

import { ScrollArea } from "../ui/scroll-area";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { SolvaChartDays, SolvaUsageChart } from "./SolvaUsageChart";
import { SolvaProviderDot, solvaProviderColor } from "./solvaUsageProviders";

type Breakdown = "provider" | "week" | "day";

export function SolvaUsageCostTab({
  providers,
  days,
  period,
}: {
  readonly providers: readonly SolvaUsageProvider[];
  /** All 30 days. */
  readonly days: readonly string[];
  readonly period: number;
}) {
  const gt = useGT();
  const locale = useLocale();
  const [scope, setScope] = useState<SolvaCostScope>("balance");
  const cost = solvaCost({ days, providers }, scope, period);
  const shownDays = days.slice(-period);
  const usd = (value: number) => formatSolvaMoney(value, "usd", locale);
  const stats = [
    { label: gt`Average day`, value: usd(cost.averageDay) },
    {
      label: gt`Highest day`,
      value:
        cost.highestDay === null
          ? usd(0)
          : gt`${{ amount: usd(cost.highestDay.value) }} on ${{ day: formatDayShort(cost.highestDay.day, locale) }}`,
    },
    { label: gt`Last 7 days`, value: usd(cost.last7Days) },
    { label: gt`7 days before`, value: usd(cost.previous7Days) },
  ];

  return (
    <div className="flex flex-1 flex-col gap-3.5">
      <section className="flex flex-wrap gap-x-8 gap-y-3.5">
        <div className="flex max-w-105 flex-[1_0_17rem] flex-col gap-1.5">
          <div className="mb-0.5">
            <p className="text-3xl/9 font-semibold tabular-nums">{usd(cost.total)}</p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {scope === "balance"
                ? gt`Taken from prepaid balances, last ${{ count: period }} days`
                : gt`Taken from credits and grants, not from your card, last ${{ count: period }} days`}
            </p>
          </div>
          {cost.dollars.map((row) => (
            <CostRow
              key={row.provider.id}
              row={row}
              value={usd(row.total)}
              detail={gt`${{ share: formatPercent(row.share ?? 0, 1, locale) }} · ${{ amount: usd(row.averageDay) }} a day`}
            />
          ))}
          {cost.francs.map((row) => (
            <CostRow
              key={row.provider.id}
              row={row}
              value={formatSolvaMoney(row.total, "chf", locale)}
              detail={gt`In francs, not in the total`}
            />
          ))}
        </div>
        <div className="flex min-w-0 flex-[999_1_30rem] flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-medium">
              <T>Daily cost</T>
            </h2>
            <ToggleGroup
              aria-label={gt`Which money`}
              variant="segmented"
              value={[scope]}
              onValueChange={(next) => {
                const value = next[0];
                if (value === "balance" || value === "grant") setScope(value);
              }}
            >
              <Toggle value="balance">
                <T>Prepaid</T>
              </Toggle>
              <Toggle value="grant">
                <T>Credits and grants</T>
              </Toggle>
            </ToggleGroup>
          </div>
          <SolvaUsageChart
            className="h-42"
            label={gt`Daily cost`}
            axis={{
              count: 4,
              format: (value) =>
                new Intl.NumberFormat(locale === "en" ? "en-US" : locale, {
                  style: "currency",
                  currency: "USD",
                  currencyDisplay: "narrowSymbol",
                  minimumFractionDigits: Number.isInteger(value) ? 0 : 2,
                }).format(value),
            }}
            series={cost.dollars.map((row) => ({
              id: row.provider.id,
              color: solvaProviderColor(row.provider.id),
              values: row.daily.slice(-period),
            }))}
            renderTooltip={(index) => (
              <>
                <p className="text-muted-foreground">
                  {formatDayShort(shownDays[index] ?? "", locale)}
                </p>
                {cost.dollars.map((row) => (
                  <p key={row.provider.id} className="flex items-center gap-1.5">
                    <SolvaProviderDot id={row.provider.id} />
                    <span className="flex-1 truncate text-muted-foreground">
                      {row.provider.name}
                    </span>
                    <span className="tabular-nums">
                      {usd(row.daily.slice(-period)[index] ?? 0)}
                    </span>
                  </p>
                ))}
              </>
            )}
          />
          <SolvaChartDays days={shownDays} className="ps-13" />
          <CostNote providers={providers} scope={scope} />
        </div>
      </section>
      <dl className="grid grid-cols-[repeat(auto-fit,minmax(9.375rem,1fr))] gap-x-6 gap-y-2">
        {stats.map((stat) => (
          <div key={stat.label}>
            <dt className="text-xs text-muted-foreground">{stat.label}</dt>
            <dd className="text-base/5.5 font-medium tabular-nums">{stat.value}</dd>
          </div>
        ))}
      </dl>
      <CostBreakdown dollars={cost.dollars} francs={cost.francs} days={days} period={period} />
    </div>
  );
}

function CostRow({
  row,
  value,
  detail,
}: {
  readonly row: SolvaCostRow;
  readonly value: string;
  readonly detail: string;
}) {
  return (
    <div className="flex flex-col gap-0.5 tabular-nums">
      <div className="flex items-center gap-2 text-sm">
        <SolvaProviderDot id={row.provider.id} />
        <span className="flex-1 truncate">{row.provider.name}</span>
        <span className="font-medium">{value}</span>
      </div>
      <p className="ps-4 text-xs text-muted-foreground">{detail}</p>
    </div>
  );
}

function CostNote({
  providers,
  scope,
}: {
  readonly providers: readonly SolvaUsageProvider[];
  readonly scope: SolvaCostScope;
}) {
  const gt = useGT();
  const locale = useLocale();
  const names = (list: readonly SolvaUsageProvider[]) =>
    new Intl.ListFormat(locale).format(list.map((provider) => provider.name));
  const granted = providers.filter((provider) => provider.cost?.paidBy === "grant");
  const failed = providers.filter((provider) => provider.failed);
  const notes = [
    scope === "balance" && granted.length > 0
      ? gt`Paid by credits and grants, so apart: ${{ providers: names(granted) }}.`
      : null,
    failed.length > 0
      ? gt`Not read, so the total may be too low: ${{ providers: names(failed) }}.`
      : null,
  ].filter((note) => note !== null);
  return notes.length === 0 ? null : (
    <p className="ps-13 text-xs text-muted-foreground">{notes.join(" ")}</p>
  );
}

function CostBreakdown({
  dollars,
  francs,
  days,
  period,
}: {
  readonly dollars: readonly SolvaCostRow[];
  readonly francs: readonly SolvaCostRow[];
  readonly days: readonly string[];
  readonly period: number;
}) {
  const gt = useGT();
  const locale = useLocale();
  const [by, setBy] = useState<Breakdown>("provider");
  const usd = (value: number) => formatSolvaMoney(value, "usd", locale);
  const day = (value: string) => formatDayShort(value, locale);

  const table: {
    readonly columns: readonly string[];
    readonly rows: readonly {
      readonly key: string;
      readonly name: ReactNode;
      readonly cells: readonly string[];
    }[];
  } =
    by === "provider"
      ? {
          columns: [gt`Provider`, gt`Today`, gt`7 days`, gt`30 days`, gt`Average day`, gt`Share`],
          rows: [...dollars, ...francs].map((row) => {
            const money = (value: number) =>
              formatSolvaMoney(value, row.share === null ? "chf" : "usd", locale);
            return {
              key: row.provider.id,
              name: (
                <span className="flex items-center gap-2">
                  <SolvaProviderDot id={row.provider.id} />
                  {row.provider.name}
                </span>
              ),
              cells: [
                money(sumLastDays(row.daily, 1)),
                money(sumLastDays(row.daily, 7)),
                money(sumLastDays(row.daily)),
                money(row.averageDay),
                row.share === null ? gt`in francs` : formatPercent(row.share, 1, locale),
              ],
            };
          }),
        }
      : {
          columns: [
            by === "week" ? gt`Week` : gt`Day`,
            ...dollars.map((row) => row.provider.name),
            gt`Total`,
          ],
          rows: solvaCostBins(days, dollars, period, by).map((bin) => ({
            key: bin.from,
            name:
              bin.from === bin.to
                ? day(bin.from)
                : gt`${{ start: day(bin.from) }} to ${{ end: day(bin.to) }}`,
            cells: [...bin.values, bin.total].map(usd),
          })),
        };

  return (
    <section className="flex flex-1 flex-col gap-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-medium">
          <T>Breakdown</T>
        </h2>
        <ToggleGroup
          aria-label={gt`Breakdown`}
          variant="segmented"
          value={[by]}
          onValueChange={(next) => {
            const value = next[0];
            if (value === "provider" || value === "week" || value === "day") setBy(value);
          }}
        >
          <Toggle value="provider">
            <T>Provider</T>
          </Toggle>
          <Toggle value="week">
            <T>Week</T>
          </Toggle>
          <Toggle value="day">
            <T>Day</T>
          </Toggle>
        </ToggleGroup>
      </div>
      {/* Out of the flow, so a long table scrolls here and never lengthens the page. */}
      <div className="relative min-h-45 flex-1">
        <div className="absolute inset-0">
          <ScrollArea viewportTabIndex={0} radius="none">
            <table className="w-full min-w-140 border-separate border-spacing-0 text-sm tabular-nums">
              <thead>
                <tr>
                  {table.columns.map((column) => (
                    <th
                      key={column}
                      scope="col"
                      className="sticky top-0 z-10 border-b bg-background ps-5 pb-1 text-end text-xs font-normal whitespace-nowrap text-muted-foreground first:ps-0 first:text-start"
                    >
                      {column}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="[&>tr:last-child>*]:border-b-0">
                {table.rows.map((row) => (
                  <tr key={row.key}>
                    <th
                      scope="row"
                      className="border-b py-1.25 text-start font-normal whitespace-nowrap"
                    >
                      {row.name}
                    </th>
                    {row.cells.map((cell, index) => (
                      <td
                        key={table.columns[index + 1]}
                        className="border-b py-1.25 ps-5 text-end whitespace-nowrap"
                      >
                        {cell}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollArea>
        </div>
      </div>
    </section>
  );
}
