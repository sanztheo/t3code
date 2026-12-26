import {
  type SolvaServerGroup,
  solvaServerGroups,
  type SolvaServerRow,
  solvaServersOverview,
  solvaSpendingLimit,
} from "@t3tools/client-runtime/solva-servers";
import {
  formatSolvaCount,
  solvaFirstToRunOut,
  solvaProviderRows,
} from "@t3tools/client-runtime/solva-usage";
import type { SolvaHost, SolvaServersReport } from "@t3tools/contracts/solvaServers";
import type { SolvaUsageReport } from "@t3tools/contracts/solvaUsage";
import { part, plural, T, useGT } from "gt-react";
import { ChevronRightIcon, TriangleAlertIcon } from "lucide-react";
import { useId } from "react";

import { cn } from "~/lib/utils";

import { SOLVA_RUNWAY_TEXT, SolvaRunwayBar } from "../solvaUsage/SolvaRunwayBar";
import { Badge } from "../ui/badge";
import { InlineButton } from "../ui/button";
import {
  SOLVA_HOST,
  SolvaCell,
  type SolvaColumn,
  solvaReadAt,
  SolvaServerCard,
  SolvaServerLead,
  SolvaServerStatusLabel,
  SolvaServerSummary,
  SolvaServerTableRow,
  SolvaSparkline,
  SolvaTable,
  useSolvaFormat,
} from "./solvaServerParts";

const WIDE = "@max-4xl:hidden";
const MEDIUM = "@max-2xl:hidden";

export function SolvaServerList({
  report,
  usage,
  rows,
  host,
  toggled,
  onToggle,
  onOpen,
  onOpenProvider,
}: {
  readonly report: SolvaServersReport;
  readonly usage: SolvaUsageReport | null;
  readonly rows: readonly SolvaServerRow[];
  readonly host: SolvaHost | null;
  /** Groups opened or closed by hand, by name. */
  readonly toggled: ReadonlyMap<string | null, boolean>;
  readonly onToggle: (name: string | null, open: boolean) => void;
  readonly onOpen: (id: string) => void;
  readonly onOpenProvider: (id: string) => void;
}) {
  const groups = solvaServerGroups(
    rows.filter((row) => host === null || row.server.host === host),
    report.groups,
  ).map((group) => ({ group, open: toggled.get(group.name) ?? !group.collapsed }));
  const firstOpen = groups.findIndex(({ open }) => open);
  return (
    <>
      <Overview
        report={report}
        usage={usage}
        rows={rows}
        onOpen={onOpen}
        onOpenProvider={onOpenProvider}
      />
      {groups.map(({ group, open }, index) => (
        <Group
          key={group.name ?? ""}
          group={group}
          open={open}
          headHidden={index !== firstOpen}
          onToggle={() => onToggle(group.name, !open)}
          onOpen={onOpen}
        />
      ))}
      {groups.length === 0 ? (
        <p className="py-12 text-center text-sm text-muted-foreground">
          <T>No server to show.</T>
        </p>
      ) : null}
    </>
  );
}

function Overview({
  report,
  usage,
  rows,
  onOpen,
  onOpenProvider,
}: {
  readonly report: SolvaServersReport;
  readonly usage: SolvaUsageReport | null;
  readonly rows: readonly SolvaServerRow[];
  readonly onOpen: (id: string) => void;
  readonly onOpenProvider: (id: string) => void;
}) {
  const gt = useGT();
  const format = useSolvaFormat();
  const overview = solvaServersOverview(rows);
  const { down, busy, asleep, attention, takingCalls } = overview;
  const readHosts = report.hosts.filter(({ failure }) => failure === null);
  const unreadHosts = report.hosts.filter(({ failure }) => failure !== null);
  const names = (list: readonly SolvaServerRow[]) =>
    format.list(list.map((row) => row.server.name));
  const onlyRead = readHosts.length === 1 ? readHosts[0] : undefined;

  const title =
    down.length > 0
      ? gt`${plural({ count: down.length }, { one: part`${{ count: down.length }} server down`, other: part`${{ count: down.length }} servers down` })}`
      : readHosts.length === 0
        ? gt`State not known`
        : onlyRead !== undefined && unreadHosts.length > 0
          ? gt`No outage on ${{ host: SOLVA_HOST[onlyRead.host].name }}`
          : gt`No outage`;
  const sentences = [
    down.length > 0
      ? gt`${plural({ count: down.length }, { one: part`${{ names: names(down) }} is not working.`, other: part`${{ names: names(down) }} are not working.` })}`
      : null,
    readHosts.length > 0
      ? gt`${plural({ count: overview.on }, { one: part`${{ count: overview.on }} server on.`, other: part`${{ count: overview.on }} servers on.` })}`
      : null,
    busy.length > 0
      ? gt`${plural({ count: busy.length }, { one: part`${{ names: names(busy) }} is busy.`, other: part`${{ names: names(busy) }} are busy.` })}`
      : null,
    asleep.length > 0 && down.length === 0
      ? gt`${plural({ count: asleep.length }, { one: part`${{ count: asleep.length }} asleep.`, other: part`${{ count: asleep.length }} asleep.` })}`
      : null,
    ...unreadHosts.map(({ host }) => gt`${{ host: SOLVA_HOST[host].name }} is not read.`),
  ].filter((sentence) => sentence !== null);

  return (
    <SolvaServerSummary>
      <SolvaServerLead title={title}>{sentences.join(" ")}</SolvaServerLead>
      {report.activeCalls === null ? null : (
        <SolvaServerCard
          title={gt({ context: "phone calls" })`Calls`}
          note={null}
          amount={String(report.activeCalls)}
          unit={gt({ context: "phone calls under way, after their number" })`in progress`}
        >
          <p>
            {takingCalls === 0
              ? gt`No server can take a call.`
              : gt`${plural({ count: takingCalls }, { one: part`${{ count: takingCalls }} server can take calls.`, other: part`${{ count: takingCalls }} servers can take calls.` })}`}
          </p>
        </SolvaServerCard>
      )}
      <SpendingCard report={report} />
      {usage === null ? null : <RunwayCard usage={usage} onOpen={onOpenProvider} />}
      {attention === null ? null : (
        <AttentionCard row={attention} readAt={solvaReadAt(report.hosts)} onOpen={onOpen} />
      )}
    </SolvaServerSummary>
  );
}

function SpendingCard({ report }: { readonly report: SolvaServersReport }) {
  const gt = useGT();
  const format = useSolvaFormat();
  const readAt =
    report.hosts.find(({ host }) => host === "railway")?.readAt ?? solvaReadAt(report.hosts);
  const { spending } = report;
  const limit = spending === null || readAt === null ? null : solvaSpendingLimit(spending, readAt);
  if (spending === null || limit === null) return null;
  const early = limit.stopsAt !== null;
  const end = format.moment(spending.periodEnd, null);
  return (
    <SolvaServerCard
      title={gt`${{ host: SOLVA_HOST.railway.name }} limit`}
      note={gt`${{ limit: format.limit(limit.limitUsd) }} until ${{ date: end }}`}
      amount={format.money(limit.leftUsd)}
      amountClassName={early ? "text-warning-foreground" : undefined}
      unit={gt`before it stops`}
    >
      <div className="relative h-8 overflow-hidden rounded-md bg-foreground/5 text-foreground">
        <div
          aria-hidden
          className={cn(
            "absolute inset-y-0 start-0 rounded-md",
            early ? "bg-warning/36" : "bg-foreground/10",
          )}
          style={{ width: `${limit.fill * 100}%` }}
        />
        <div className="relative flex h-full items-center justify-between gap-2 ps-2.5 pe-1.5">
          <strong className="truncate font-semibold">
            {!early || limit.daysLeft === null
              ? gt`Lasts the whole period`
              : gt`${plural({ count: limit.daysLeft }, { one: part`${{ count: limit.daysLeft }} day`, other: part`${{ count: limit.daysLeft }} days` })}`}
          </strong>
          {limit.stopsAt === null ? null : (
            <span className="shrink-0 rounded-sm bg-background px-1.5 py-0.5 text-2xs">
              {format.moment(limit.stopsAt, null)}
            </span>
          )}
        </div>
      </div>
    </SolvaServerCard>
  );
}

function RunwayCard({
  usage,
  onOpen,
}: {
  readonly usage: SolvaUsageReport;
  readonly onOpen: (id: string) => void;
}) {
  const gt = useGT();
  const format = useSolvaFormat();
  const first = solvaFirstToRunOut(solvaProviderRows(usage.providers, usage.days.at(-1) ?? ""));
  if (first === null) return null;
  const { provider, balance, runway } = first;
  const usd = balance.unit === "usd";
  return (
    <SolvaServerCard
      title={
        <InlineButton className="max-w-full min-w-0" onClick={() => onOpen(provider.id)}>
          <span className="truncate">{provider.name}</span>
        </InlineButton>
      }
      note={
        provider.failed ? (
          <span className="text-warning-foreground">{gt`Read failed`}</span>
        ) : (
          gt`First to run out`
        )
      }
      amount={usd ? format.money(balance.amount) : formatSolvaCount(balance.amount, format.locale)}
      amountClassName={SOLVA_RUNWAY_TEXT[runway.level]}
      unit={usd ? gt`left` : balance.computed ? gt`credits, calculated` : gt`credits left`}
    >
      <SolvaRunwayBar runway={runway} />
    </SolvaServerCard>
  );
}

function AttentionCard({
  row,
  readAt,
  onOpen,
}: {
  readonly row: SolvaServerRow;
  readonly readAt: string | null;
  readonly onOpen: (id: string) => void;
}) {
  const gt = useGT();
  const format = useSolvaFormat();
  const { server, load } = row;
  const title = (
    <InlineButton className="max-w-full min-w-0" onClick={() => onOpen(server.id)}>
      <span className="truncate">{server.name}</span>
    </InlineButton>
  );
  const chart = <SolvaSparkline server={server} className="h-8 w-full border-b-0" />;
  if (load !== null) {
    return (
      <SolvaServerCard
        title={title}
        note={
          load.since === null
            ? gt({ context: "state of a server under heavy load" })`Busy`
            : gt`Busy since ${{ time: format.moment(load.since, readAt) }}`
        }
        amount={format.percent(load.share)}
        amountClassName="text-warning-foreground"
        unit={load.by === "cpu" ? gt`of its processor` : gt`of its memory`}
      >
        {chart}
      </SolvaServerCard>
    );
  }
  const minutes =
    server.since === null || readAt === null
      ? null
      : Math.max(1, Math.round((Date.parse(readAt) - Date.parse(server.since)) / 60_000));
  const down = gt({ context: "state of a server that is broken" })`Down`;
  return (
    <SolvaServerCard
      title={title}
      note={<Badge variant="destructive">{down}</Badge>}
      amount={
        minutes === null
          ? down
          : minutes < 60
            ? gt({ context: "a duration" })`${{ minutes }} min`
            : minutes < 48 * 60
              ? gt({ context: "a duration" })`${{ hours: Math.round(minutes / 60) }} h`
              : gt({ context: "a duration" })`${{ days: Math.round(minutes / 1440) }} d`
      }
      unit={minutes === null ? undefined : gt`out of service`}
    >
      {server.stateDetail === null ? (
        chart
      ) : (
        <p dir="auto" className="line-clamp-2">
          {server.stateDetail}
        </p>
      )}
    </SolvaServerCard>
  );
}

function Group({
  group,
  open,
  headHidden,
  onToggle,
  onOpen,
}: {
  readonly group: SolvaServerGroup;
  readonly open: boolean;
  readonly headHidden: boolean;
  readonly onToggle: () => void;
  readonly onOpen: (id: string) => void;
}) {
  const gt = useGT();
  const format = useSolvaFormat();
  const panelId = useId();
  const name = group.name ?? gt`Other servers`;
  const columns: readonly SolvaColumn[] = [
    { title: gt`Server`, width: "w-[28%] @max-4xl:w-[26%] @max-2xl:w-[42%]" },
    {
      title: gt({ context: "column: whether a server runs" })`State`,
      width: "w-[14%] @max-2xl:w-[36%]",
    },
    { title: gt`Processor, 24 h`, width: "w-[20%]", className: MEDIUM },
    { title: gt`Memory`, width: "w-[15%] @max-4xl:w-[18%]", className: MEDIUM },
    {
      title: gt({ context: "column: the version a server runs" })`Version`,
      width: "w-[11%]",
      className: WIDE,
    },
    { title: gt`Cost, 24 h`, width: "w-[12%] @max-2xl:w-[22%]", className: "text-end" },
  ];
  return (
    <section className="flex flex-col gap-0.5">
      <div className="flex min-h-6 flex-wrap items-center justify-between gap-x-3">
        <h2 className="min-w-0 text-sm font-medium">
          <InlineButton
            className="max-w-full"
            aria-expanded={open}
            aria-controls={panelId}
            onClick={onToggle}
          >
            <ChevronRightIcon
              aria-hidden
              className={cn("me-1 size-3.5 shrink-0 text-muted-foreground", open && "rotate-90")}
            />
            <span dir="auto" className="truncate">
              {name}
            </span>
          </InlineButton>
        </h2>
        <GroupSummary group={group} />
      </div>
      <div id={panelId} hidden={!open}>
        {open ? (
          <SolvaTable label={name} columns={columns} headHidden={headHidden}>
            {group.rows.map((row) => (
              <SolvaServerTableRow key={row.server.id} row={row} onOpen={onOpen}>
                <SolvaCell>
                  <SolvaServerStatusLabel row={row} />
                </SolvaCell>
                <SolvaCell className={MEDIUM}>
                  <Processor row={row} />
                </SolvaCell>
                <SolvaCell className={MEDIUM}>{format.memory(row)}</SolvaCell>
                <SolvaCell className={WIDE}>
                  <Version row={row} />
                </SolvaCell>
                <SolvaCell className="text-end">{format.cost(row.server.cost)}</SolvaCell>
              </SolvaServerTableRow>
            ))}
          </SolvaTable>
        ) : null}
      </div>
    </section>
  );
}

function GroupSummary({ group }: { readonly group: SolvaServerGroup }) {
  const gt = useGT();
  const format = useSolvaFormat();
  const [first, second] = group.hosts;
  if (first === undefined) return null;
  const cost = format.cost(group.cost);
  const a = { count: first.count, host: SOLVA_HOST[first.host].name };
  const b =
    second === undefined ? null : { count: second.count, host: SOLVA_HOST[second.host].name };
  return (
    <span className="ps-5 text-xs text-muted-foreground">
      {b === null
        ? cost === null
          ? gt`${{ count: a.count }} on ${{ host: a.host }}`
          : gt`${{ count: a.count }} on ${{ host: a.host }}, ${{ cost }} in 24 h`
        : cost === null
          ? gt`${{ count: a.count }} on ${{ host: a.host }}, ${{ otherCount: b.count }} on ${{ otherHost: b.host }}`
          : gt`${{ count: a.count }} on ${{ host: a.host }}, ${{ otherCount: b.count }} on ${{ otherHost: b.host }}, ${{ cost }} in 24 h`}
    </span>
  );
}

function Processor({ row }: { readonly row: SolvaServerRow }) {
  const format = useSolvaFormat();
  const { server, cpuShare, load } = row;
  const known = server.cpuDay.some((point) => point !== null);
  return (
    <span className="flex items-center gap-2.5">
      {known ? <SolvaSparkline server={server} className="@max-5xl:w-16 @max-3xl:w-10" /> : null}
      {server.cpu === null ? null : (
        <span className={cn("truncate", load?.by === "cpu" && "text-warning-foreground")}>
          {cpuShare === null ? format.cores(server.cpu) : format.percent(cpuShare)}
        </span>
      )}
    </span>
  );
}

function Version({ row }: { readonly row: SolvaServerRow }) {
  const gt = useGT();
  const { version, deliveryFailed } = row.server;
  return (
    <span className="flex items-center gap-1.5">
      <span className="font-mono text-xs">{version?.commit.slice(0, 7)}</span>
      {deliveryFailed ? (
        <TriangleAlertIcon
          role="img"
          aria-label={gt`The last delivery failed`}
          className="size-3.5 shrink-0 text-warning-foreground"
        />
      ) : null}
    </span>
  );
}
