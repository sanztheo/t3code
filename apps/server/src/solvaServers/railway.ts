import type { SolvaHostFailure, SolvaServerEvent } from "@t3tools/contracts/solvaServers";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ProcessRunner from "../processRunner.ts";
import {
  costDays,
  type CostLine,
  type CostRow,
  dailyUsd,
  DAY,
  type DaySeries,
  failed,
  halfHours,
  type HostReadError,
  type HostReader,
  type HostServer,
  HOUR,
  iso,
  isoOf,
  keep,
  mapReading,
  MINUTE,
  optional,
  quarterHours,
  round,
  SECOND,
  seriesStart,
  toSeries,
} from "./host.ts";

/** Public prices, for what `usage` counts in: a minute of a core or gigabyte, a gigabyte sent. */
const MONTH_MINUTES = 43_200;
const PRICES = new Map([
  ["CPU_USAGE", 20 / MONTH_MINUTES],
  ["MEMORY_USAGE_GB", 10 / MONTH_MINUTES],
  ["NETWORK_TX_GB", 0.05],
  ["DISK_USAGE_GB", 0.15 / MONTH_MINUTES],
  ["BACKUP_USAGE_GB", 0.15 / MONTH_MINUTES],
]);

const listOf = <S extends Schema.Constraint>(node: S) =>
  Schema.Struct({ edges: Schema.Array(Schema.Struct({ node })) });
const nodes = <A>(list: { readonly edges: ReadonlyArray<{ readonly node: A }> }) =>
  list.edges.map(({ node }) => node);

const Meta = Schema.NullOr(
  Schema.Struct({
    commitHash: Schema.optionalKey(Schema.NullOr(Schema.String)),
    image: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
);
const Deployment = Schema.Struct({
  status: Schema.String,
  createdAt: Schema.String,
  statusUpdatedAt: Schema.NullOr(Schema.String),
  meta: Meta,
  instances: Schema.Array(
    Schema.Struct({ status: Schema.String, region: Schema.NullOr(Schema.String) }),
  ),
});
const Service = Schema.Struct({
  serviceId: Schema.String,
  serviceName: Schema.String,
  cronSchedule: Schema.NullOr(Schema.String),
  source: Schema.NullOr(Schema.Struct({ image: Schema.NullOr(Schema.String) })),
  domains: Schema.Struct({
    serviceDomains: Schema.Array(Schema.Unknown),
    customDomains: Schema.Array(Schema.Unknown),
  }),
  latestDeployment: Schema.NullOr(Deployment),
  activeDeployments: Schema.Array(Deployment),
});
type Service = typeof Service.Type;
const Volume = Schema.Struct({
  id: Schema.String,
  serviceId: Schema.NullOr(Schema.String),
  currentSizeMB: Schema.Finite,
  sizeMB: Schema.Finite,
  region: Schema.NullOr(Schema.String),
  mountPath: Schema.String,
});
type Volume = typeof Volume.Type;
const State = Schema.Struct({
  workspace: Schema.Struct({
    customer: Schema.Struct({
      currentUsage: Schema.Finite,
      billingPeriod: Schema.Struct({ start: Schema.String, end: Schema.String }),
      usageLimit: Schema.NullOr(Schema.Struct({ hardLimit: Schema.NullOr(Schema.Finite) })),
    }),
    projects: listOf(
      Schema.Struct({
        id: Schema.String,
        name: Schema.String,
        environments: listOf(
          Schema.Struct({
            id: Schema.String,
            name: Schema.String,
            serviceInstances: listOf(Service),
            volumeInstances: listOf(Volume),
          }),
        ),
      }),
    ),
  }),
});
const DEPLOYMENT = "status createdAt statusUpdatedAt meta instances{status region}";
const STATE = `query($w:String!){
  workspace(workspaceId:$w){customer{currentUsage billingPeriod{start end} usageLimit{hardLimit}}
    projects(first:100){edges{node{id name environments{edges{node{id name
    serviceInstances{edges{node{serviceId serviceName cronSchedule source{image}
      domains{serviceDomains{domain} customDomains{domain}}
      latestDeployment{${DEPLOYMENT}} activeDeployments{${DEPLOYMENT}}}}}
    volumeInstances{edges{node{id serviceId currentSizeMB sizeMB region mountPath}}}
  }}}}}}}
}`;

const Metrics = Schema.Struct({
  metrics: Schema.Array(
    Schema.Struct({
      measurement: Schema.String,
      tags: Schema.Struct({
        environmentId: Schema.optionalKey(Schema.NullOr(Schema.String)),
        serviceId: Schema.optionalKey(Schema.NullOr(Schema.String)),
      }),
      values: Schema.Array(Schema.Struct({ ts: Schema.Finite, value: Schema.Finite })),
    }),
  ),
});
const METRICS = `query($w:String!,$s:DateTime!,$step:Int!){
  metrics(workspaceId:$w,startDate:$s,sampleRateSeconds:$step,averagingWindowSeconds:$step,
    groupBy:[ENVIRONMENT_ID,SERVICE_ID],measurements:[CPU_USAGE,MEMORY_USAGE_GB]){
    measurement tags{environmentId serviceId} values{ts value}}
}`;
const DISK = `query($s:DateTime!,$env:String!,$svc:String!){
  metrics(environmentId:$env,serviceId:$svc,startDate:$s,sampleRateSeconds:21600,
    averagingWindowSeconds:21600,measurements:[DISK_USAGE_GB]){
    measurement tags{serviceId} values{ts value}}
}`;

const Usage = Schema.Array(
  Schema.Struct({
    measurement: Schema.String,
    value: Schema.Finite,
    tags: Schema.Struct({
      projectId: Schema.NullOr(Schema.String),
      serviceId: Schema.NullOr(Schema.String),
    }),
  }),
);
/** Grouping by environment as well makes the total come out too high. */
const USAGE =
  "includeDeleted:true,groupBy:[PROJECT_ID,SERVICE_ID]," +
  `measurements:[${[...PRICES.keys()].join(",")}]){measurement value tags{projectId serviceId}}`;

const Http = Schema.Struct({
  httpMetricsGroupedByStatus: Schema.Array(
    Schema.Struct({
      statusCode: Schema.Finite,
      samples: Schema.Array(Schema.Struct({ value: Schema.Finite })),
    }),
  ),
  httpDurationMetrics: Schema.Struct({
    samples: Schema.Array(Schema.Struct({ p95: Schema.NullOr(Schema.Finite) })),
  }),
});
const HTTP = `query($env:String!,$svc:String!,$s:DateTime!,$e:DateTime!){
  httpMetricsGroupedByStatus(environmentId:$env,serviceId:$svc,startDate:$s,endDate:$e,stepSeconds:3600){
    statusCode samples{value}}
  httpDurationMetrics(environmentId:$env,serviceId:$svc,startDate:$s,endDate:$e,stepSeconds:3600){
    samples{p95}}
}`;

const Log = Schema.Struct({
  pageInfo: Schema.Struct({
    hasNextPage: Schema.Boolean,
    endCursor: Schema.NullOr(Schema.String),
  }),
  edges: Schema.Array(
    Schema.Struct({
      node: Schema.Struct({
        id: Schema.String,
        status: Schema.String,
        createdAt: Schema.String,
        statusUpdatedAt: Schema.NullOr(Schema.String),
        serviceId: Schema.NullOr(Schema.String),
        environmentId: Schema.String,
        meta: Meta,
      }),
    }),
  ),
});
type LogEntry = (typeof Log.Type)["edges"][number]["node"];

const answerOf = <S extends Schema.Constraint>(data: S) =>
  Schema.fromJsonString(
    Schema.Struct({
      data: Schema.optionalKey(Schema.NullOr(data)),
      errors: Schema.optionalKey(Schema.Array(Schema.Struct({ message: Schema.String }))),
    }),
  );
const decodeWorkspaces = Schema.decodeUnknownEffect(
  answerOf(
    Schema.Struct({
      me: Schema.Struct({ workspaces: Schema.Array(Schema.Struct({ id: Schema.String })) }),
    }),
  ),
);
const decodeState = Schema.decodeUnknownEffect(answerOf(State));
const decodeMetrics = Schema.decodeUnknownEffect(answerOf(Metrics));
const decodeUsage = Schema.decodeUnknownEffect(answerOf(Schema.Record(Schema.String, Usage)));
const decodeBackups = Schema.decodeUnknownEffect(
  answerOf(
    Schema.Record(
      Schema.String,
      Schema.NullOr(Schema.Array(Schema.Struct({ createdAt: Schema.String }))),
    ),
  ),
);
const decodeHttp = Schema.decodeUnknownEffect(answerOf(Http));
const decodeLog = Schema.decodeUnknownEffect(answerOf(Schema.Record(Schema.String, Log)));

const encodeVariables = Schema.encodeSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Finite]))),
);

type Decode<A> = (
  text: string,
) => Effect.Effect<
  { readonly data?: A | null; readonly errors?: ReadonlyArray<{ readonly message: string }> },
  Schema.SchemaError
>;

/** The reason in the words `railway` and its API use. They are read here and go no further. */
const reasonIn = (text: string): SolvaHostFailure => {
  if (/too many|rate.?limit|HTTP 429/i.test(text)) return "limited";
  if (/unauthorized|not authorized|insufficient_grant|railway login|HTTP 40[13]/i.test(text)) {
    return "signedOut";
  }
  if (/error sending request|connect|timed out|HTTP 5\d\d/i.test(text)) return "unreachable";
  return "unreadable";
};

interface RailwayServer extends HostServer {
  readonly environmentId: string;
  readonly serviceId: string | null;
  /** It has a public address, so Railway counts its requests. */
  readonly web: boolean;
}

interface UsageLine extends CostLine {
  readonly projectId: string | null;
  readonly serviceId: string | null;
}

const UNDER_WAY = new Set(["BUILDING", "DEPLOYING", "INITIALIZING", "QUEUED", "WAITING"]);
const NOTHING_RUNS = new Set(["FAILED", "REMOVED", "REMOVING", "SKIPPED", "SLEEPING", "SUCCESS"]);
const INSTANCE = new Map<string, HostServer["state"]>([
  ["RUNNING", "running"],
  ["CREATED", "starting"],
  ["INITIALIZING", "starting"],
  ["RESTARTING", "starting"],
  ["EXITED", "asleep"],
  ["STOPPED", "asleep"],
  ["REMOVED", "asleep"],
]);

const stateOf = ({
  latestDeployment: latest,
  activeDeployments: active,
  cronSchedule,
}: Service): Pick<HostServer, "state" | "stateDetail" | "since" | "deliveryFailed"> => {
  const serving = active.filter(
    ({ status, instances }) =>
      status === "SUCCESS" || instances.some((instance) => instance.status === "RUNNING"),
  );
  const statuses = serving.flatMap(({ instances }) => instances.map(({ status }) => status));
  const crashed = active.find(({ instances }) =>
    instances.some(({ status }) => status === "CRASHED"),
  );
  const at = (deployment: typeof latest | undefined) =>
    isoOf(deployment?.statusUpdatedAt ?? deployment?.createdAt);
  const told = (
    state: HostServer["state"],
    since: string | null,
    stateDetail: string | null = null,
  ) => ({ state, since, stateDetail, deliveryFailed: false });

  // Until the deployment itself is marked, its last change of status is its delivery.
  if (crashed !== undefined) {
    return told("down", crashed.status === "CRASHED" ? at(crashed) : null, "CRASHED");
  }
  if (latest?.status === "CRASHED" && serving.length === 0) {
    return told("down", at(latest), "CRASHED");
  }
  if (latest !== null && UNDER_WAY.has(latest.status)) {
    return told("updating", isoOf(latest.createdAt));
  }
  if (serving.length === 0) {
    return latest === null || NOTHING_RUNS.has(latest.status)
      ? told("asleep", at(latest))
      : told("unknown", at(latest), latest.status);
  }
  const deliveryFailed = latest?.status === "FAILED";
  const running = statuses.length === 0 || statuses.includes("RUNNING");
  if (cronSchedule !== null && !running) {
    return { ...told("scheduled", at(serving[0])), deliveryFailed };
  }
  const word = running ? "RUNNING" : (statuses[0] ?? "");
  const state = INSTANCE.get(word) ?? "unknown";
  return {
    ...told(state, at(serving[0]), state === "unknown" ? word : null),
    deliveryFailed,
  };
};

const ENGINES: ReadonlyArray<readonly [RegExp, string]> = [
  [/^(postgres|postgis|pgvector|timescaledb)/, "PostgreSQL"],
  [/^redis/, "Redis"],
  [/^valkey/, "Valkey"],
  [/^mysql/, "MySQL"],
  [/^mariadb/, "MariaDB"],
  [/^mongo/, "MongoDB"],
  [/^clickhouse/, "ClickHouse"],
];
/** `ghcr.io/acme/postgres-ssl:17` runs PostgreSQL 17. */
const engineOf = (image: string | null | undefined) => {
  const [, repository = "", tag = ""] =
    /([^/:@]+)(?::([^/@]+))?(?:@[^/]+)?$/.exec(image?.toLowerCase() ?? "") ?? [];
  const engine = ENGINES.find(([pattern]) => pattern.test(repository))?.[1];
  if (engine === undefined) return null;
  const version = /^v?(\d+(?:\.\d+)?)/.exec(tag)?.[1];
  return version === undefined ? engine : `${engine} ${version}`;
};

const metricKey = (
  measurement: string,
  environmentId: string | null | undefined,
  serviceId: string | null | undefined,
) => `${measurement}/${environmentId}/${serviceId}`;

const usdOf = ({ measurement, value }: { readonly measurement: string; readonly value: number }) =>
  value * (PRICES.get(measurement) ?? 0);

export const make = Effect.gen(function* () {
  const processes = yield* ProcessRunner.ProcessRunner;

  const ask = Effect.fnUntraced(function* <A>(
    decode: Decode<A>,
    query: string,
    variables: Record<string, string | number> = {},
  ) {
    const { code, stdout, stderr } = yield* processes
      .run({
        command: "railway",
        args: [
          "api",
          "--compact",
          "--allow-errors",
          "--variables",
          encodeVariables(variables),
          "-f",
          "-",
        ],
        stdin: query,
        timeout: "20 seconds",
      })
      .pipe(
        Effect.catchTags({ ProcessSpawnError: () => Effect.fail(failed("cliMissing")) }),
        Effect.mapError((error) =>
          error._tag === "HostReadError" ? error : failed("unreachable"),
        ),
      );
    if (code !== 0) return yield* failed(reasonIn(`${stderr}\n${stdout}`));
    const { data, errors = [] } = yield* decode(stdout).pipe(
      Effect.mapError(() => failed("unreadable")),
    );
    if (data === null || data === undefined) {
      return yield* failed(reasonIn(errors.map(({ message }) => message).join("\n")));
    }
    return data;
  });

  const workspaces = yield* keep(
    Effect.map(ask(decodeWorkspaces, "query{me{workspaces{id}}}"), ({ me }) =>
      me.workspaces.map(({ id }) => id),
    ),
  );
  /** Asks the same of every workspace, leaving out those this account may not read. */
  const everywhere = Effect.fnUntraced(function* <A>(
    question: (workspaceId: string) => Effect.Effect<A, HostReadError>,
    concurrency: number | "unbounded" = "unbounded",
  ) {
    const { value, failure } = yield* workspaces.read(HOUR);
    if (value === null) return yield* failed(failure ?? "unreadable");
    const answers = yield* Effect.forEach(value, (id) => Effect.result(question(id)), {
      concurrency,
    });
    const read: A[] = [];
    for (const answer of answers) {
      if (answer._tag === "Success") read.push(answer.success);
      else if (answer.failure.reason !== "signedOut") return yield* answer.failure;
    }
    if (read.length === 0) return yield* failed("signedOut");
    return read;
  });

  const readMetrics = (start: number, step: number) =>
    everywhere((w) => ask(decodeMetrics, METRICS, { w, s: iso(start), step })).pipe(
      Effect.map(
        (answers) =>
          new Map(
            answers
              .flatMap(({ metrics }) => metrics)
              .map(({ measurement, tags, values }) => [
                metricKey(measurement, tags.environmentId, tags.serviceId),
                values,
              ]),
          ),
      ),
    );

  /** Two at once and Railway refuses all of them for two minutes. */
  const oneUsage = yield* Semaphore.make(1);
  const askUsage = (fields: string, variables: string, values: Record<string, string>) =>
    everywhere(
      (w) =>
        oneUsage.withPermits(1)(
          ask(decodeUsage, `query($w:String!,${variables}){${fields}}`, { ...values, w }),
        ),
      1,
    );

  const series = yield* keep(
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      // With a longer step, memory adds up the instances that followed each other within it.
      const metrics = yield* readMetrics(seriesStart(now), (5 * MINUTE) / SECOND);
      return new Map(
        [...metrics].map(([key, values]): [string, DaySeries] => [
          key,
          quarterHours(
            values.map(({ ts, value }) => ({ at: ts * SECOND, value })),
            now,
          ),
        ]),
      );
    }),
  );
  const seriesOf = (measurement: string, server: RailwayServer) =>
    series.last().value?.get(metricKey(measurement, server.environmentId, server.serviceId)) ??
    null;

  const dayCost = yield* keep(
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const answers = yield* askUsage(
        `day:usage(workspaceId:$w,startDate:$s,${USAGE}`,
        "$s:DateTime!",
        { s: iso(now - DAY) },
      );
      const services = new Map<string | null, number>();
      for (const line of answers.flatMap(({ day = [] }) => day)) {
        const { serviceId } = line.tags;
        services.set(serviceId, (services.get(serviceId) ?? 0) + usdOf(line));
      }
      return services;
    }),
    2 * MINUTE,
  );

  let volumes: ReadonlyArray<string> = [];
  const backups = yield* keep(
    Effect.gen(function* () {
      const asked = volumes;
      if (asked.length === 0) return new Map<string, ReadonlyArray<string> | null>();
      const answer = yield* ask(
        decodeBackups,
        `query(${asked.map((_, index) => `$v${index}:String!`).join(",")}){${asked
          .map(
            (_, index) =>
              `b${index}:volumeInstanceBackupList(volumeInstanceId:$v${index}){createdAt}`,
          )
          .join(" ")}}`,
        Object.fromEntries(asked.map((id, index) => [`v${index}`, id])),
      );
      return new Map(
        asked.map((id, index) => [
          id,
          answer[`b${index}`]?.flatMap(({ createdAt }) => isoOf(createdAt) ?? []).sort() ?? null,
        ]),
      );
    }),
  );

  const readServers = Effect.fn("SolvaServers.readRailway")(function* () {
    const now = yield* Clock.currentTimeMillis;
    const [states, metrics] = yield* Effect.all(
      [
        everywhere((w) => ask(decodeState, STATE, { w })).pipe(
          Effect.tap((states) => {
            volumes = states
              .flatMap(({ workspace }) => nodes(workspace.projects))
              .flatMap(({ environments }) => nodes(environments))
              .flatMap(({ volumeInstances }) => nodes(volumeInstances))
              .map(({ id }) => id);
            const known = backups.last().value;
            const age = volumes.every((id) => known?.has(id)) ? 15 * MINUTE : 0;
            return optional(backups.read(age, Number.POSITIVE_INFINITY));
          }),
        ),
        optional(readMetrics(now - 6 * MINUTE, 60)),
        // Curves older than this would end with a hole that reads as a server switched off.
        optional(series.read(5 * MINUTE, 20 * MINUTE)),
        optional(dayCost.read(15 * MINUTE, Number.POSITIVE_INFINITY)),
      ],
      { concurrency: "unbounded" },
    );
    const costs = dayCost.last().value;

    const projects = states.flatMap(({ workspace }) => nodes(workspace.projects));
    const places = new Map<string, number>();
    for (const { environments } of projects) {
      for (const { serviceInstances } of nodes(environments)) {
        for (const { serviceId } of nodes(serviceInstances)) {
          places.set(serviceId, (places.get(serviceId) ?? 0) + 1);
        }
      }
    }
    const servers = projects.flatMap((project) =>
      nodes(project.environments).flatMap((environment) => {
        const own = nodes(environment.volumeInstances);
        const common = {
          host: "railway" as const,
          place: `${project.name}/${environment.name}`,
          environmentId: environment.id,
          cores: null,
          memoryGb: null,
        };
        const services = nodes(environment.serviceInstances).map((service): RailwayServer => {
          const { serviceId, latestDeployment: latest } = service;
          const state = stateOf(service);
          const serving = service.activeDeployments.find(({ status }) => status === "SUCCESS");
          const commit = serving?.meta?.commitHash;
          const volume = own.find((candidate) => candidate.serviceId === serviceId);
          const current = (measurement: string) => {
            const last =
              state.state !== "asleep" && metrics
                ? metrics.get(metricKey(measurement, environment.id, serviceId))?.at(-1)
                : undefined;
            return last === undefined ? null : round(last.value);
          };
          const cpuDay = series
            .last()
            .value?.get(metricKey("CPU_USAGE", environment.id, serviceId));
          return {
            ...common,
            ...state,
            id: `railway/${environment.id}/${serviceId}`,
            serviceId,
            name: service.serviceName,
            region:
              service.activeDeployments
                .flatMap(({ instances }) => instances)
                .find(({ region }) => region !== null)?.region ??
              volume?.region ??
              null,
            cpu: current("CPU_USAGE"),
            memory: current("MEMORY_USAGE_GB"),
            cpuDay: cpuDay ? halfHours(cpuDay, now) : [],
            version: commit
              ? { commit, deliveredAt: isoOf(serving?.statusUpdatedAt ?? serving?.createdAt) }
              : null,
            engine: engineOf(service.source?.image ?? latest?.meta?.image),
            storage: volume ? storageOf(volume) : null,
            // Railway bills a service as a whole: which of its environments cost what is not known.
            cost:
              costs && places.get(serviceId) === 1
                ? { usd: round(costs.get(serviceId) ?? 0), estimated: false }
                : null,
            runs: true,
            web: service.domains.serviceDomains.length + service.domains.customDomains.length > 0,
          };
        });
        const disks = own
          .filter((volume) => services.every(({ serviceId }) => serviceId !== volume.serviceId))
          .map((volume): RailwayServer => ({
            ...common,
            id: `railway/${environment.id}/disk/${volume.id}`,
            serviceId: null,
            name: volume.mountPath,
            region: volume.region,
            state: "asleep",
            stateDetail: null,
            since: null,
            deliveryFailed: false,
            cpu: null,
            memory: null,
            cpuDay: [],
            version: null,
            engine: null,
            storage: storageOf(volume),
            cost: null,
            runs: false,
            web: false,
          }));
        return [...services, ...disks];
      }),
    );

    const customer = states[0]?.workspace.customer;
    const start = isoOf(customer?.billingPeriod.start);
    const end = isoOf(customer?.billingPeriod.end);
    return {
      projects: new Map(projects.map(({ id, name }) => [id, name])),
      servers,
      spending:
        customer === undefined || start === null || end === null || costs === null
          ? null
          : {
              spentUsd: customer.currentUsage,
              limitUsd: customer.usageLimit?.hardLimit ?? null,
              perDayUsd: round([...costs.values()].reduce((sum, usd) => sum + usd, 0)),
              periodStart: start,
              periodEnd: end,
            },
    };
  });
  const storageOf = ({ id, currentSizeMB, sizeMB }: Volume) => {
    const kept = backups.last().value?.get(id) ?? null;
    return {
      usedGb: round(currentSizeMB / 1000),
      totalGb: sizeMB / 1000,
      backups: kept === null ? null : { count: kept.length, lastAt: kept.at(-1) ?? null },
    };
  };
  const servers = yield* keep(readServers());

  /** Days that ended long enough ago for their usage to be complete: they never change again. */
  const settled = new Map<string, ReadonlyArray<UsageLine>>();
  const readBill = Effect.fn("SolvaServers.readRailwayBill")(function* () {
    const now = yield* Clock.currentTimeMillis;
    const days = costDays(now);
    for (const day of settled.keys()) if (!days.includes(day)) settled.delete(day);
    const missing = days.filter((day) => !settled.has(day));
    const answers = yield* askUsage(
      missing
        .map(
          (_, index) =>
            `d${index}:usage(workspaceId:$w,startDate:$s${index},endDate:$e${index},${USAGE}`,
        )
        .join(" "),
      missing.map((_, index) => `$s${index}:DateTime!,$e${index}:DateTime!`).join(","),
      Object.fromEntries(
        missing.flatMap((day, index) => [
          [`s${index}`, iso(Date.parse(day))],
          [`e${index}`, iso(Date.parse(day) + DAY)],
        ]),
      ),
    );
    const read = missing.map((day, index) => {
      const lines = answers
        .flatMap((answer) => answer[`d${index}`] ?? [])
        .map((line): UsageLine => ({ day, usd: usdOf(line), ...line.tags }));
      if (now >= Date.parse(day) + DAY + 2 * HOUR) settled.set(day, lines);
      return lines;
    });
    return [
      ...days.flatMap((day) => (missing.includes(day) ? [] : (settled.get(day) ?? []))),
      ...read.flat(),
    ];
  });
  const bill = yield* keep(readBill(), 2 * MINUTE);

  const readActivity = Effect.fn("SolvaServers.readRailwayActivity")(function* () {
    const since = (yield* Clock.currentTimeMillis) - DAY;
    const known = yield* servers.read(5 * MINUTE);
    if (known.value === null) return yield* failed(known.failure ?? "unreadable");
    const entries: LogEntry[] = [];
    let asked = [...known.value.projects.keys()].map((project) => ({ project, after: "" }));
    while (asked.length > 0) {
      const answer: Record<string, typeof Log.Type> = yield* ask(
        decodeLog,
        `query(${asked.map((_, index) => `$p${index}:String!,$a${index}:String`).join(",")}){${asked
          .map(
            (_, index) =>
              `p${index}:deployments(first:200,after:$a${index},input:{projectId:$p${index}}){pageInfo{hasNextPage endCursor} edges{node{id status createdAt statusUpdatedAt serviceId environmentId meta}}}`,
          )
          .join(" ")}}`,
        Object.fromEntries(
          asked.flatMap(({ project, after }, index) => [
            [`p${index}`, project],
            ...(after === "" ? [] : [[`a${index}`, after]]),
          ]),
        ),
      );
      asked = asked.flatMap(({ project }, index) => {
        const page = answer[`p${index}`];
        if (page === undefined) return [];
        const recent = nodes(page).filter(({ createdAt }) => Date.parse(createdAt) >= since);
        entries.push(...recent);
        const { hasNextPage, endCursor } = page.pageInfo;
        return hasNextPage && endCursor !== null && recent.length === page.edges.length
          ? [{ project, after: endCursor }]
          : [];
      });
    }
    return entries;
  });
  const activity = yield* keep(readActivity());

  const readDetail = Effect.fnUntraced(function* (server: RailwayServer) {
    const now = yield* Clock.currentTimeMillis;
    const { environmentId: env, serviceId: svc } = server;
    const [http, disk] = yield* Effect.all(
      [
        svc !== null && server.web
          ? optional(ask(decodeHttp, HTTP, { env, svc, s: iso(now - DAY), e: iso(now) }))
          : Effect.succeed(null),
        svc !== null && server.storage !== null
          ? optional(ask(decodeMetrics, DISK, { env, svc, s: iso(now - 7 * DAY) }))
          : Effect.succeed(null),
      ],
      { concurrency: "unbounded" },
    );
    const count = (from: number, to: number) =>
      (http?.httpMetricsGroupedByStatus ?? [])
        .filter(({ statusCode }) => statusCode >= from && statusCode < to)
        .flatMap(({ samples }) => samples)
        .reduce((sum, { value }) => sum + Math.round(value), 0);
    const slowest = (http?.httpDurationMetrics.samples ?? []).flatMap(({ p95 }) => p95 ?? []);
    const cpu = seriesOf("CPU_USAGE", server);
    const memory = seriesOf("MEMORY_USAGE_GB", server);
    const used = disk?.metrics[0]?.values ?? [];
    const step = 6 * HOUR;
    const start = (used[0]?.ts ?? 0) * SECOND;
    return {
      cpu: cpu && toSeries(cpu),
      memory: memory && toSeries(memory),
      storage:
        used.length === 0
          ? null
          : toSeries(
              {
                start,
                values: Array.from(
                  { length: ((used.at(-1)?.ts ?? 0) * SECOND - start) / step + 1 },
                  (_, index) =>
                    used.find(({ ts }) => ts * SECOND === start + index * step)?.value ?? null,
                ),
              },
              step,
            ),
      http: http && {
        requests: count(0, 1000),
        clientErrors: count(400, 500),
        serverErrors: count(500, 600),
        p95Ms: slowest.length === 0 ? null : Math.max(...slowest),
      },
      monthUsd: monthUsd(server),
    };
  });

  const reader: HostReader = {
    host: "railway",
    servers,
    detail: (id) => {
      const server = servers.last().value?.servers.find((candidate) => candidate.id === id);
      return server === undefined ? Effect.succeed(null) : readDetail(server);
    },
    costs: Effect.fn("SolvaServers.railwayCosts")(function* () {
      const [lines, known] = yield* Effect.all([bill.read(15 * MINUTE), servers.read(5 * MINUTE)], {
        concurrency: "unbounded",
      });
      const days = costDays(yield* Clock.currentTimeMillis);
      if (known.value === null) return { ...lines, value: null, failure: known.failure };
      const { servers: all, projects } = known.value;
      return mapReading(lines, (value) => costRows(value, all, projects, days));
    }),
    activity: Effect.fn("SolvaServers.railwayActivity")(function* (fresh) {
      const entries = yield* activity.read(fresh ? 0 : MINUTE);
      const known = servers.last().value?.servers ?? [];
      const since = (yield* Clock.currentTimeMillis) - DAY;
      return mapReading(entries, (value) => {
        const events = value.flatMap((entry) => deploymentEvent(entry, known));
        const crashes = new Set(
          events.flatMap(({ kind, serverId }) => (kind === "crashed" ? (serverId ?? []) : [])),
        );
        return [
          ...events,
          ...known
            .filter(({ id }) => !crashes.has(id))
            .flatMap((server) => oldDeploymentCrash(server, since)),
        ];
      });
    }),
  };
  return reader;
});

const monthUsd = ({ cost }: RailwayServer) => cost && round(cost.usd * 30);

const costRows = (
  lines: ReadonlyArray<UsageLine>,
  servers: ReadonlyArray<RailwayServer>,
  projects: ReadonlyMap<string, string>,
  days: ReadonlyArray<string>,
) => {
  const byService = Map.groupBy(servers, ({ serviceId }) => serviceId);
  const billed = Map.groupBy(
    lines,
    ({ serviceId, projectId }) =>
      (serviceId !== null && byService.get(serviceId)?.[0]) || (projectId ?? ""),
  );
  return [...billed].map(([owner, own]): CostRow => {
    const server = typeof owner === "string" ? null : owner;
    const project = typeof owner === "string" ? projects.get(owner) : undefined;
    return {
      serverId: server && byService.get(server.serviceId)?.length === 1 ? server.id : null,
      host: "railway",
      name: server?.name ?? (project === undefined ? "deleted" : `${project} (deleted)`),
      dailyUsd: dailyUsd(days, own),
      estimated: false,
      monthUsd: server && monthUsd(server),
    };
  });
};

const DELIVERY = new Map<string, SolvaServerEvent["kind"]>([
  ["SUCCESS", "delivered"],
  ["REMOVED", "delivered"],
  ["REMOVING", "delivered"],
  ["SLEEPING", "delivered"],
  ["FAILED", "deliveryFailed"],
  ["CRASHED", "crashed"],
  ...[...UNDER_WAY].map((status) => [status, "delivering"] as const),
]);

const deploymentEvent = (
  { status, createdAt, statusUpdatedAt, serviceId, environmentId, meta }: LogEntry,
  servers: ReadonlyArray<RailwayServer>,
): SolvaServerEvent[] => {
  const kind = DELIVERY.get(status);
  const at = isoOf(kind === "crashed" ? (statusUpdatedAt ?? createdAt) : createdAt);
  if (kind === undefined || at === null) return [];
  const server = servers.find(({ id }) => id === `railway/${environmentId}/${serviceId}`);
  return [
    {
      at,
      kind,
      host: "railway",
      serverId: server?.id ?? null,
      server: server?.name ?? "deleted",
      commit: meta?.commitHash ?? null,
      detail: null,
      endedAt: null,
    },
  ];
};

/** A crash of a deployment too old for the log, which starts with those of the last 24 hours. */
const oldDeploymentCrash = (server: RailwayServer, since: number): SolvaServerEvent[] =>
  server.state !== "down" || server.since === null || Date.parse(server.since) < since
    ? []
    : [
        {
          at: server.since,
          kind: "crashed",
          host: "railway",
          serverId: server.id,
          server: server.name,
          commit: null,
          detail: null,
          endedAt: null,
        },
      ];
