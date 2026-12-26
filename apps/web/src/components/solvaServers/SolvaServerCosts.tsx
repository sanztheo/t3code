import {
  formatSolvaWholeUsd,
  type SolvaCostRow,
  type SolvaCostSummary,
  solvaCostSummary,
  type SolvaPurse,
} from "@t3tools/client-runtime/solva-servers";
import { formatSolvaMoney } from "@t3tools/client-runtime/solva-usage";
import type { SolvaServerCosts, SolvaSpending } from "@t3tools/contracts/solvaServers";
import type { SolvaUsageReport } from "@t3tools/contracts/solvaUsage";
import { formatDayShort } from "@t3tools/shared/usageFormat";
import { part, plural, T, useGT } from "gt-react";
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";

import { InlineButton } from "../ui/button";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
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
/** Text colors, for `bg-current`. */
const KIND_COLOR = {
  server: "text-foreground",
  provider: "text-[#7c68e0] dark:text-[#9887ef]",
} as const satisfies Record<SolvaCostRow["kind"], string>;

export function SolvaServerCostsView({
  costs,
  usage,
  purse,
  onPurseChange,
  spending,
  known,
  onOpenServer,
  onOpenProvider,
}: {
  readonly costs: SolvaServerCosts;
  /** Null when the providers could not be read. */
  readonly usage: SolvaUsageReport | null;
  readonly purse: SolvaPurse;
  readonly onPurseChange: (purse: SolvaPurse) => void;
  readonly spending: SolvaSpending | null;
  /** Servers that have a detail to open. */
  readonly known: ReadonlySet<string>;
  readonly onOpenServer: (id: string) => void;
  readonly onOpenProvider: (id: string) => void;
}) {
  const gt = useGT();
  const format = useSolvaFormat();
  const summary = solvaCostSummary(costs, usage, purse);
  const start = formatDayShort(costs.days[0] ?? "", format.locale);
  const end = formatDayShort(costs.days.at(-1) ?? "", format.locale);
  const providers = summary.rows.filter((row) => row.kind === "provider");

  return (
    <>
      <section className="flex flex-wrap gap-x-8 gap-y-3.5">
        <div className="flex max-w-105 flex-[1_0_17rem] flex-col gap-2.5">
          <div>
            <p className="text-3xl/9 font-semibold">
              {format.money(summary.serversUsd + summary.providersUsd, summary.estimated)}
            </p>
            <p className="text-xs text-muted-foreground">
              {purse === "paid"
                ? gt`From your card and prepaid balances, ${{ start }} to ${{ end }}`
                : gt`From credits and grants, not from your card, ${{ start }} to ${{ end }}`}
            </p>
          </div>
          <Part kind="provider" name={gt`Providers`} amount={format.money(summary.providersUsd)}>
            {format.list(providers.map((row) => row.name))}
          </Part>
          <Part
            kind="server"
            name={gt`Servers`}
            amount={format.money(summary.serversUsd, summary.estimated)}
          >
            <ServersPayer costs={costs} spending={spending} purse={purse} />
          </Part>
          {summary.francs.map(({ name, weekChf }) => (
            <p key={name} className="text-xs/4.5 text-muted-foreground">
              {gt`${{ name }}: ${{ amount: formatSolvaMoney(weekChf, "chf", format.locale) }} in francs, not in the total.`}
            </p>
          ))}
          {summary.unread.length === 0 && usage !== null ? null : (
            <p className="text-xs/4.5 text-warning-foreground">
              {usage === null
                ? gt`The providers were not read, so the total is too low.`
                : gt`Not read, so the total may be too low: ${{ providers: format.list(summary.unread) }}.`}
            </p>
          )}
        </div>
        <DailyCosts days={summary.days} purse={purse} onPurseChange={onPurseChange} />
      </section>
      <CostTable
        summary={summary}
        purse={purse}
        known={known}
        onOpenServer={onOpenServer}
        onOpenProvider={onOpenProvider}
      />
    </>
  );
}

function KindDot({ kind }: { readonly kind: SolvaCostRow["kind"] }) {
  return <SolvaDot className={cn("bg-current", KIND_COLOR[kind])} />;
}

function Part({
  kind,
  name,
  amount,
  children,
}: {
  readonly kind: SolvaCostRow["kind"];
  readonly name: string;
  readonly amount: string;
  readonly children: ReactNode;
}) {
  return (
    <div>
      <p className="flex items-center gap-2 text-sm">
        <KindDot kind={kind} />
        <span className="flex-1">{name}</span>
        <span className="font-medium">{amount}</span>
      </p>
      <p className="ps-4 text-xs/4.5 text-muted-foreground">{children}</p>
    </div>
  );
}

function ServersPayer({
  costs,
  spending,
  purse,
}: {
  readonly costs: SolvaServerCosts;
  readonly spending: SolvaSpending | null;
  readonly purse: SolvaPurse;
}) {
  const gt = useGT();
  const format = useSolvaFormat();
  if (purse === "credits") {
    const host = SOLVA_HOST.azure.name;
    return costs.azureCreditsUsd === null
      ? host
      : gt`${{ host }}, ${{ amount: formatSolvaWholeUsd(costs.azureCreditsUsd, format.locale) }} of credits left`;
  }
  const host = SOLVA_HOST.railway.name;
  if (spending === null) return host;
  const spent = format.money(spending.spentUsd);
  const date = format.moment(spending.periodStart, null);
  return spending.limitUsd === null
    ? gt`${{ host }}, ${{ spent }} since ${{ date }}`
    : gt`${{ host }}, ${{ spent }} of ${{ limit: format.limit(spending.limitUsd) }} since ${{ date }}`;
}

function DailyCosts({
  days,
  purse,
  onPurseChange,
}: {
  readonly days: SolvaCostSummary["days"];
  readonly purse: SolvaPurse;
  readonly onPurseChange: (purse: SolvaPurse) => void;
}) {
  const gt = useGT();
  const format = useSolvaFormat();
  const scale = niceScale(
    Math.max(...days.map((day) => day.serversUsd + day.providersUsd)),
    3,
    0.01,
  );
  const share = (usd: number) => (scale.max === 0 ? 0 : (usd / scale.max) * 100);
  return (
    <div className="flex min-w-0 flex-[999_1_30rem] flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-medium">
          <T>Cost per day</T>
        </h2>
        <ToggleGroup
          aria-label={gt`Which money`}
          variant="segmented"
          value={[purse]}
          onValueChange={(next) => {
            const value = next[0];
            if (value === "paid" || value === "credits") onPurseChange(value);
          }}
        >
          <Toggle value="paid">
            <T>Your money</T>
          </Toggle>
          <Toggle value="credits">
            <T>Credits and grants</T>
          </Toggle>
        </ToggleGroup>
      </div>
      <div className="flex h-50 gap-2 pt-2">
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
            {days.map(({ day, serversUsd, providersUsd }) => (
              <div
                key={day}
                className="mx-auto flex w-14 max-w-[70%] flex-col justify-end gap-0.5 *:first:rounded-t-sm"
              >
                {[
                  { kind: "provider" as const, usd: providersUsd },
                  { kind: "server" as const, usd: serversUsd },
                ].map(({ kind, usd }) =>
                  usd > 0 ? (
                    <div
                      key={kind}
                      className={cn("min-h-px bg-current", KIND_COLOR[kind])}
                      style={{ height: `${share(usd)}%` }}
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
        {days.map(({ day, serversUsd, providersUsd }) => (
          <li key={day}>
            <span className="block">{formatDayShort(day, format.locale)}</span>
            <span className="block">{format.money(serversUsd + providersUsd)}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

function CostTable({
  summary,
  purse,
  known,
  onOpenServer,
  onOpenProvider,
}: {
  readonly summary: SolvaCostSummary;
  readonly purse: SolvaPurse;
  readonly known: ReadonlySet<string>;
  readonly onOpenServer: (id: string) => void;
  readonly onOpenProvider: (id: string) => void;
}) {
  const gt = useGT();
  const format = useSolvaFormat();
  const columns: readonly SolvaColumn[] = [
    {
      title: gt({ context: "column: a server or a provider" })`Name`,
      width: "w-[30%] @max-2xl:w-[46%]",
    },
    {
      title: gt({ context: "column: server or provider" })`Kind`,
      width: "w-[14%]",
      className: MEDIUM,
    },
    { title: gt`Paid by`, width: "w-[18%]", className: MEDIUM },
    {
      title: formatDayShort(summary.lastDay, format.locale),
      width: "w-[11%] @max-2xl:w-[27%]",
      className: "text-end",
    },
    { title: gt`7 days`, width: "w-[11%] @max-2xl:w-[27%]", className: "text-end" },
    { title: gt`Per month at this pace`, width: "w-[16%]", className: cn("text-end", MEDIUM) },
  ];
  const payer = ({ kind, id }: SolvaCostRow) => {
    if (purse === "paid") return kind === "server" ? gt`Card` : gt`Prepaid balance`;
    return kind === "server" || id === "azure" ? gt`Azure credits` : gt`Grant`;
  };
  return (
    <section className="flex flex-col gap-1.5">
      <div className="flex flex-wrap justify-between gap-x-4 gap-y-1">
        <h2 className="text-sm font-medium">
          <T>Highest cost first</T>
        </h2>
        {summary.estimated ? (
          <span className="text-xs/5 text-muted-foreground">
            <T>≈ at the public price, until the host bills it</T>
          </span>
        ) : null}
      </div>
      <SolvaTable label={gt`Highest cost first`} columns={columns}>
        {summary.rows.map((row) => {
          const { kind, id } = row;
          const name =
            kind === "provider" && id === "azure" ? gt`${{ name: row.name }}, AI models` : row.name;
          const open =
            id === null || (kind === "server" && !known.has(id))
              ? null
              : () => (kind === "server" ? onOpenServer(id) : onOpenProvider(id));
          return (
            <tr key={`${kind} ${id ?? row.name}`}>
              <th scope="row" className="border-b py-1.5 pe-4 text-start font-normal">
                <span className="flex min-w-0 items-center gap-2">
                  <KindDot kind={kind} />
                  {open === null ? (
                    <span dir="auto" className="truncate">
                      {name}
                    </span>
                  ) : (
                    <InlineButton className="min-w-0 shrink" onClick={open}>
                      <span dir="auto" className="truncate">
                        {name}
                      </span>
                    </InlineButton>
                  )}
                </span>
              </th>
              <SolvaCell className={cn("text-muted-foreground", MEDIUM)}>
                {kind === "server" ? gt`Server` : gt`Provider`}
              </SolvaCell>
              <SolvaCell className={cn("text-muted-foreground", MEDIUM)}>{payer(row)}</SolvaCell>
              <SolvaCell className="text-end">
                {format.money(row.lastDayUsd, row.estimated)}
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
