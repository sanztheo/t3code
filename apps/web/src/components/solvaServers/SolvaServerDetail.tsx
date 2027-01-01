import {
  formatSolvaWholeUsd,
  type SolvaServerRow,
  solvaStorageUse,
} from "@t3tools/client-runtime/solva-servers";
import type {
  SolvaSeries,
  SolvaServerActivity,
  SolvaServerDetail as SolvaServerDetailData,
} from "@t3tools/contracts/solvaServers";
import { formatCount } from "@t3tools/shared/usageFormat";
import { T, useGT } from "gt-react";
import type { ReactNode } from "react";

import { SolvaUsageChart, SolvaUsageUnread } from "../solvaUsage/SolvaUsageChart";
import { Skeleton } from "../ui/skeleton";
import { SolvaEventDot, SolvaEventText } from "./SolvaServerActivity";
import {
  SOLVA_HOST,
  SolvaServerStatusLabel,
  SolvaStorageBar,
  SolvaStorageUse,
  useSolvaFormat,
} from "./solvaServerParts";
import type { SolvaRead } from "./SolvaServersPage";

const SHOWN_EVENTS = 8;

export function SolvaServerDetail({
  row,
  readAt,
  detail,
  activity,
}: {
  readonly row: SolvaServerRow;
  readonly readAt: string | null;
  readonly detail: SolvaRead<SolvaServerDetailData>;
  readonly activity: SolvaRead<SolvaServerActivity>;
}) {
  return (
    <>
      <Heading row={row} readAt={readAt} />
      <div className="flex flex-wrap gap-x-8 gap-y-5">
        <div className="flex min-w-0 flex-[999_1_35rem] flex-col gap-5">
          <Curves row={row} detail={detail} />
          <Events row={row} activity={activity} readAt={readAt} />
        </div>
        <div className="flex min-w-0 flex-[1_1_20rem] flex-col gap-5">
          <Storage row={row} readAt={readAt} />
          <Health row={row} readAt={readAt} detail={detail} />
          <Cost row={row} detail={detail} />
        </div>
      </div>
    </>
  );
}

function Heading({
  row,
  readAt,
}: {
  readonly row: SolvaServerRow;
  readonly readAt: string | null;
}) {
  const gt = useGT();
  const format = useSolvaFormat();
  const { server, status, cpuShare } = row;
  const size =
    server.cores === null || server.memoryGb === null
      ? null
      : gt`${{ cores: format.cores(server.cores) }} and ${{ memory: format.gigabytes(server.memoryGb) }}`;
  const where = [SOLVA_HOST[server.host].name, server.region, size, server.engine]
    .filter((entry) => entry !== null)
    .join(", ");
  const since = server.since === null ? null : format.moment(server.since, readAt);
  const calls =
    server.calls === undefined
      ? null
      : { name: gt`Calls in progress`, value: formatCount(server.calls, format.locale) };
  const facts = [
    row.disk === null
      ? null
      : { name: gt`Storage`, value: format.percent(solvaStorageUse(row.disk).share) },
    server.cpu === null
      ? null
      : {
          name: gt`Processor`,
          value: cpuShare === null ? format.cores(server.cpu) : format.percent(cpuShare),
        },
    { name: gt`Memory`, value: format.memory(row) },
    {
      name:
        status === "asleep"
          ? gt`Asleep since`
          : status === "down"
            ? gt`Down since`
            : status === "running" || status === "busy"
              ? gt`On since`
              : gt`In this state since`,
      value: since,
    },
    {
      name: gt({ context: "the version a server runs" })`Version`,
      value: server.version?.commit.slice(0, 7) ?? null,
    },
    { name: gt`Cost, 24 h`, value: format.cost(server.cost) },
  ]
    .filter((fact) => fact !== null && fact.value !== null)
    .slice(0, 4);
  return (
    <section className="flex flex-wrap items-end justify-between gap-x-8 gap-y-3.5">
      <div className="flex min-w-0 flex-col gap-1 text-sm">
        <span className="flex">
          <SolvaServerStatusLabel row={row} />
        </span>
        <p dir="auto" className="text-3xl/8.5 font-semibold wrap-anywhere">
          {server.name}
        </p>
        <p className="text-xs/4.5 text-muted-foreground">
          <bdi>{server.role ?? server.place}</bdi>
          {`. ${where}.`}
        </p>
      </div>
      <dl className="flex flex-wrap gap-x-8 gap-y-2">
        {[calls, ...facts].map((fact) =>
          fact === null ? null : (
            <div key={fact.name}>
              <dt className="text-xs text-muted-foreground">{fact.name}</dt>
              <dd className="text-base/5.5 font-medium">{fact.value}</dd>
            </div>
          ),
        )}
      </dl>
    </section>
  );
}

const scaled = (series: SolvaSeries, by: number): SolvaSeries => ({
  ...series,
  values: series.values.map((value) => (value === null ? null : value * by)),
});

function Curves({
  row,
  detail,
}: {
  readonly row: SolvaServerRow;
  readonly detail: SolvaRead<SolvaServerDetailData>;
}) {
  const gt = useGT();
  const format = useSolvaFormat();
  const { server } = row;
  if (detail.data === null) {
    return detail.failed ? (
      <div className="text-xs text-muted-foreground">
        <SolvaUsageUnread>
          <T>The curves of this server could not be read. Refresh to try again.</T>
        </SolvaUsageUnread>
      </div>
    ) : (
      <div role="status" aria-label={gt`Loading curves`} className="flex flex-col gap-5">
        <div className="h-60">
          <Skeleton shape="card" />
        </div>
        <div className="h-43">
          <Skeleton shape="card" />
        </div>
      </div>
    );
  }
  const { cpu, memory, storage } = detail.data;
  const { cores, memoryGb, storage: disk } = server;
  const curves: readonly {
    readonly name: string;
    readonly series: SolvaSeries | null;
    readonly format: (value: number) => string;
    readonly max?: number;
  }[] = [
    ...(storage === null || disk === null
      ? []
      : [
          {
            name: gt`Storage, 7 days`,
            series: storage,
            format: format.gigabytes,
            max: disk.totalGb,
          },
        ]),
    {
      name: gt`Processor, 24 hours`,
      ...(cores === null || cpu === null
        ? { series: cpu, format: format.cores }
        : { series: scaled(cpu, 100 / cores), format: (value) => format.percent(value / 100) }),
    },
    {
      name: gt`Memory, 24 hours`,
      ...(memoryGb === null || memory === null
        ? { series: memory, format: format.gigabytes }
        : {
            series: scaled(memory, 100 / memoryGb),
            format: (value) => format.percent(value / 100),
            max: 100,
          }),
    },
  ];
  const read = curves.flatMap(({ series, ...curve }) =>
    series === null || series.values.every((value) => value === null) ? [] : [{ ...curve, series }],
  );
  if (read.length === 0) {
    return (
      <div className="text-xs text-muted-foreground">
        <SolvaUsageUnread>
          <T>Its host keeps no figure for it.</T>
        </SolvaUsageUnread>
      </div>
    );
  }
  return read.map((curve, index) => (
    <Curve
      key={curve.name}
      {...curve}
      colorClassName={SOLVA_HOST[server.host].color}
      className={index === 0 ? "h-50" : "h-33"}
    />
  ));
}

function Curve({
  name,
  series,
  format: formatValue,
  max,
  colorClassName,
  className,
}: {
  readonly name: string;
  readonly series: SolvaSeries;
  readonly format: (value: number) => string;
  readonly max?: number;
  readonly colorClassName: string;
  readonly className: string;
}) {
  const gt = useGT();
  const format = useSolvaFormat();
  const { values, stepSeconds } = series;
  const at = (index: number) =>
    new Date(Date.parse(series.startAt) + index * stepSeconds * 1000).toISOString();
  const last = values.length - 1;
  const days = last * stepSeconds > 2 * 86_400;
  const label = (index: number) => (days ? format.moment(at(index), null) : format.time(at(index)));
  const peak = Math.max(...values.map((value) => value ?? 0));
  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-sm font-medium">{name}</h2>
        <span className="text-xs text-muted-foreground">
          {gt`Peak ${{ amount: formatValue(peak) }}`}
        </span>
      </div>
      <div className={colorClassName}>
        <SolvaUsageChart
          className={className}
          label={name}
          axis={{ count: 2, format: formatValue, ...(max === undefined ? {} : { max }) }}
          axisClassName="w-15"
          series={[{ id: name, color: "currentColor", values }]}
          renderTooltip={(index) => {
            const value = values[index] ?? null;
            return (
              <p className="flex justify-between gap-2">
                <span className="text-muted-foreground">
                  {days ? `${label(index)}, ${format.time(at(index))}` : label(index)}
                </span>
                <span>{value === null ? gt`Off or not read` : formatValue(value)}</span>
              </p>
            );
          }}
        />
      </div>
      <div aria-hidden className="flex justify-between ps-17 text-2xs/4 text-muted-foreground">
        {[0, Math.floor(last / 2), last].map((index, place) => (
          <span key={["start", "middle", "end"][place]}>{label(index)}</span>
        ))}
      </div>
    </section>
  );
}

function Events({
  row,
  activity,
  readAt,
}: {
  readonly row: SolvaServerRow;
  readonly activity: SolvaRead<SolvaServerActivity>;
  readonly readAt: string | null;
}) {
  const format = useSolvaFormat();
  const events = activity.data?.events
    .filter((event) => event.serverId === row.server.id)
    .slice(0, SHOWN_EVENTS);
  if (events === undefined && !activity.failed) return null;
  return (
    <section className="flex flex-col gap-1.5 text-sm">
      <h2 className="font-medium">
        <T>Last events</T>
      </h2>
      {events === undefined ? (
        <p className="text-muted-foreground">
          <T>They could not be read.</T>
        </p>
      ) : events.length === 0 ? (
        <p className="text-muted-foreground">
          <T>Nothing in the last 24 hours.</T>
        </p>
      ) : (
        <ul className="grid grid-cols-[auto_auto_1fr] gap-x-3">
          {events.map((event) => (
            <li
              key={`${event.at} ${event.kind}`}
              className="col-span-full grid grid-cols-subgrid py-1"
            >
              <span className="text-muted-foreground">{format.moment(event.at, readAt)}</span>
              <span className="flex h-5 items-center">
                <SolvaEventDot event={event} />
              </span>
              <span dir="auto" className="min-w-0 wrap-anywhere">
                <SolvaEventText event={event} />
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Facts({
  title,
  facts,
  children,
}: {
  readonly title: string;
  readonly facts: readonly ({ readonly name: string; readonly value: string } | null)[];
  readonly children?: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-1.5 text-sm">
      <h2 className="font-medium">{title}</h2>
      <dl>
        {facts.map((fact) =>
          fact === null ? null : (
            <div key={fact.name} className="flex justify-between gap-4 border-b py-1.5">
              <dt className="text-muted-foreground">{fact.name}</dt>
              <dd className="min-w-0 text-end wrap-anywhere">{fact.value}</dd>
            </div>
          ),
        )}
      </dl>
      {children}
    </section>
  );
}

function Storage({
  row,
  readAt,
}: {
  readonly row: SolvaServerRow;
  readonly readAt: string | null;
}) {
  const gt = useGT();
  const format = useSolvaFormat();
  const { storage, disks = [] } = row.server;
  if (storage === null) {
    return disks.length === 0 ? null : (
      <section className="flex flex-col gap-1.5 text-sm">
        <h2 className="font-medium">
          <T>Storage</T>
        </h2>
        {disks.map((disk) => (
          <div key={disk.name} className="flex flex-col gap-0.5">
            <bdi className="truncate text-muted-foreground">{disk.name}</bdi>
            <SolvaStorageUse disk={disk} />
          </div>
        ))}
      </section>
    );
  }
  const { backups } = storage;
  return (
    <section className="flex flex-col gap-1.5 text-sm">
      <h2 className="font-medium">
        <T>Storage</T>
      </h2>
      <p className="flex justify-between gap-4">
        <span>{format.storage(storage)}</span>
        <span>{format.percent(solvaStorageUse(storage).share)}</span>
      </p>
      <SolvaStorageBar storage={storage} />
      <dl>
        <div className="flex justify-between gap-4 border-b py-1.5">
          <dt className="text-muted-foreground">
            <T>Last backup</T>
          </dt>
          <dd className={backups?.lastAt === null ? "text-warning-foreground" : undefined}>
            {backups === null
              ? gt({ context: "backups" })`Not read`
              : backups.lastAt === null
                ? gt({ context: "backups" })`None`
                : format.moment(backups.lastAt, readAt)}
          </dd>
        </div>
        {backups === null ? null : (
          <div className="flex justify-between gap-4 border-b py-1.5">
            <dt className="text-muted-foreground">
              <T>Backups kept</T>
            </dt>
            <dd>{backups.count}</dd>
          </div>
        )}
      </dl>
    </section>
  );
}

function Health({
  row,
  readAt,
  detail,
}: {
  readonly row: SolvaServerRow;
  readonly readAt: string | null;
  readonly detail: SolvaRead<SolvaServerDetailData>;
}) {
  const gt = useGT();
  const format = useSolvaFormat();
  const { server, load } = row;
  const http = detail.data?.http ?? null;
  const delivered = server.version?.deliveredAt ?? null;
  const facts = [
    server.stateDetail === null
      ? null
      : {
          name: gt`According to ${{ host: SOLVA_HOST[server.host].name }}`,
          value: server.stateDetail,
        },
    load === null || load.since === null
      ? null
      : { name: gt`Busy since`, value: format.moment(load.since, readAt) },
    delivered === null
      ? null
      : { name: gt`Version delivered`, value: format.moment(delivered, readAt) },
    server.deliveryFailed
      ? { name: gt`Last delivery`, value: gt`Failed, the version before still runs` }
      : null,
    ...(http === null
      ? []
      : [
          { name: gt`Requests in 24 h`, value: formatCount(http.requests, format.locale) },
          { name: gt`Refused requests`, value: formatCount(http.clientErrors, format.locale) },
          { name: gt`Server errors`, value: formatCount(http.serverErrors, format.locale) },
          http.p95Ms === null
            ? null
            : {
                name: gt`95% of answers under`,
                value: gt`${{ milliseconds: formatCount(Math.round(http.p95Ms), format.locale) }} ms`,
              },
        ]),
  ].filter((fact) => fact !== null);
  return facts.length === 0 ? null : <Facts title={gt`Health`} facts={facts} />;
}

function Cost({
  row,
  detail,
}: {
  readonly row: SolvaServerRow;
  readonly detail: SolvaRead<SolvaServerDetailData>;
}) {
  const gt = useGT();
  const format = useSolvaFormat();
  const { cost, host } = row.server;
  const month = detail.data?.monthUsd ?? null;
  return (
    <Facts
      title={gt`Cost`}
      facts={[
        cost === null
          ? null
          : { name: gt`Last 24 hours`, value: format.money(cost.usd, cost.estimated) },
        month === null
          ? null
          : {
              name: gt`Per month if left on`,
              value: `≈\u00a0${month < 10 ? format.money(month) : formatSolvaWholeUsd(month, format.locale)}`,
            },
        { name: gt`Paid by`, value: host === "azure" ? gt`Azure credits` : gt`Card` },
      ]}
    >
      <p className="text-xs/4.5 text-muted-foreground">
        {host === "azure" ? (
          <T>Azure gives the exact amount 8 to 24 hours later.</T>
        ) : (
          <T>Railway bills what is used, mostly memory.</T>
        )}
      </p>
    </Facts>
  );
}
