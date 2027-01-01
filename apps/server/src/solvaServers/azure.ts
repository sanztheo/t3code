import type { SolvaServerEvent } from "@t3tools/contracts/solvaServers";
import * as Cache from "effect/Cache";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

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
  type HostReader,
  type HostServer,
  HOUR,
  iso,
  isoOf,
  keep,
  lastRun,
  mapReading,
  MINUTE,
  optional,
  quarterHours,
  quartersOn,
  round,
  scaled,
  SECOND,
  seriesStart,
  toSeries,
  valueAt,
} from "./host.ts";

const MANAGEMENT = "https://management.azure.com";
const METRICS = "https://metrics.monitor.azure.com";
const PRICES = "https://prices.azure.com/api/retail/prices";
const COMPUTE = "api-version=2024-07-01";
const ALERTS = "providers/Microsoft.AlertsManagement/alerts?api-version=2019-05-05-preview";
/** A month as Azure's own calculator counts it. */
const MONTH_HOURS = 720;

const Token = Schema.Struct({
  accessToken: Schema.String,
  expires_on: Schema.Finite,
  subscription: Schema.String,
});
const pageOf = <S extends Schema.Constraint>(item: S) =>
  Schema.Struct({
    value: Schema.Array(item),
    nextLink: Schema.optionalKey(Schema.NullOr(Schema.String)),
  });
const Disk = Schema.Struct({
  name: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** Azure leaves it out while the machine is off. */
  diskSizeGB: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  managedDisk: Schema.optionalKey(Schema.Struct({ id: Schema.optionalKey(Schema.String) })),
});
const Machine = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  location: Schema.String,
  properties: Schema.Struct({
    vmId: Schema.String,
    timeCreated: Schema.optionalKey(Schema.String),
    hardwareProfile: Schema.Struct({ vmSize: Schema.String }),
    storageProfile: Schema.optionalKey(
      Schema.Struct({
        osDisk: Schema.optionalKey(Disk),
        dataDisks: Schema.optionalKey(Schema.Array(Disk)),
      }),
    ),
  }),
});
type Machine = typeof Machine.Type;
const Status = Schema.Struct({
  id: Schema.String,
  properties: Schema.Struct({
    vmId: Schema.String,
    instanceView: Schema.optionalKey(
      Schema.Struct({
        statuses: Schema.optionalKey(
          Schema.Array(
            Schema.Struct({ code: Schema.String, time: Schema.optionalKey(Schema.String) }),
          ),
        ),
      }),
    ),
  }),
});
const Alert = Schema.Struct({
  properties: Schema.Struct({
    essentials: Schema.Struct({
      alertRule: Schema.String,
      targetResource: Schema.optionalKey(Schema.String),
      description: Schema.optionalKey(Schema.NullOr(Schema.String)),
      severity: Schema.String,
      startDateTime: Schema.String,
      monitorConditionResolvedDateTime: Schema.optionalKey(Schema.String),
    }),
  }),
});
type Alert = (typeof Alert.Type)["properties"]["essentials"];
const RunCommand = Schema.Struct({
  id: Schema.String,
  properties: Schema.Struct({
    provisioningState: Schema.optionalKey(Schema.String),
    parameters: Schema.optionalKey(
      Schema.Array(Schema.Struct({ value: Schema.optionalKey(Schema.String) })),
    ),
    instanceView: Schema.optionalKey(Schema.Struct({ endTime: Schema.optionalKey(Schema.String) })),
  }),
});
const Batch = Schema.Struct({
  values: Schema.Array(
    Schema.Struct({
      resourceid: Schema.String,
      value: Schema.Array(
        Schema.Struct({
          name: Schema.Struct({ value: Schema.String }),
          timeseries: Schema.Array(
            Schema.Struct({
              data: Schema.Array(
                Schema.Struct({
                  timeStamp: Schema.String,
                  average: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
                }),
              ),
            }),
          ),
        }),
      ),
    }),
  ),
});
const Size = Schema.Struct({
  name: Schema.String,
  numberOfCores: Schema.Finite,
  memoryInMB: Schema.Finite,
});
const PriceList = Schema.Struct({
  Items: Schema.Array(
    Schema.Struct({
      armSkuName: Schema.String,
      skuName: Schema.String,
      productName: Schema.String,
      retailPrice: Schema.Finite,
      currencyCode: Schema.String,
      unitOfMeasure: Schema.String,
    }),
  ),
});
const Bill = Schema.Struct({
  properties: Schema.Struct({
    nextLink: Schema.optionalKey(Schema.NullOr(Schema.String)),
    columns: Schema.Array(Schema.Struct({ name: Schema.String })),
    rows: Schema.Array(Schema.Array(Schema.Unknown)),
  }),
});
const Resource = Schema.Struct({ id: Schema.String });
const NamedResource = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  type: Schema.String,
  location: Schema.String,
});
const Balance = Schema.Struct({
  properties: Schema.Struct({
    balanceSummary: Schema.Struct({
      estimatedBalance: Schema.Struct({ currency: Schema.String, value: Schema.Finite }),
    }),
  }),
});
const LogEntry = Schema.Struct({
  correlationId: Schema.String,
  eventTimestamp: Schema.String,
  operationName: Schema.Struct({ value: Schema.String }),
  status: Schema.Struct({ value: Schema.String }),
  resourceId: Schema.String,
});
type LogEntry = typeof LogEntry.Type;

const decoder = <S extends Schema.Constraint & { readonly DecodingServices: never }>(schema: S) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(schema));
const decodeToken = decoder(Token);
const decodeMachines = decoder(pageOf(Machine));
const decodeStatuses = decoder(pageOf(Status));
const decodeAlerts = decoder(pageOf(Alert));
const decodeRunCommands = decoder(pageOf(RunCommand));
const decodeRunCommand = decoder(RunCommand);
const decodeBatch = decoder(Batch);
const decodeSizes = decoder(pageOf(Size));
const decodePrices = decoder(PriceList);
const decodeBill = decoder(Bill);
const decodeResources = decoder(pageOf(Resource));
const decodeNamedResources = decoder(pageOf(NamedResource));
const decodeBalance = decoder(Balance);
const decodeLog = decoder(pageOf(LogEntry));

type Decode<A> = (text: string) => Effect.Effect<A, Schema.SchemaError>;

interface AzureServer extends HostServer {
  readonly created: number | null;
  readonly diskIds: ReadonlyArray<string>;
  readonly hourUsd: number | null;
  readonly cpuSeries: DaySeries | null;
  readonly memorySeries: DaySeries | null;
}

const POWER = new Map<string, HostServer["state"]>([
  ["running", "running"],
  ["starting", "starting"],
  ["stopping", "stopping"],
  ["deallocating", "stopping"],
  ["stopped", "asleep"],
  ["deallocated", "asleep"],
]);

/** What Azure says of a machine's power, such as `running`; null when it says nothing. */
const powerOf = ({ properties }: typeof Status.Type) =>
  properties.instanceView?.statuses
    ?.find(({ code }) => code.startsWith("PowerState/"))
    ?.code.slice("PowerState/".length) ?? null;
const sizeOf = ({ properties }: Machine) => properties.hardwareProfile.vmSize.toLowerCase();

/** Parts of a machine, its network and its alerts, which would only repeat the servers. */
const PART_OF_A_SERVER =
  /^microsoft\.(?:compute|network|insights|managedidentity|web\/serverfarms)(?:\/|$)/;

const lastSegment = (id: string) => id.slice(id.lastIndexOf("/") + 1);

/** The longest server name that stands whole in `text`: `api-1` is in `api-1-disk`, not `api-10`. */
const namedIn = <S extends { readonly name: string }>(text: string, servers: ReadonlyArray<S>) => {
  const lower = text.toLowerCase();
  return servers
    .filter(({ name }) => {
      const at = lower.indexOf(name.toLowerCase());
      if (at === -1) return false;
      const around = [lower[at - 1] ?? "-", lower[at + name.length] ?? "-"];
      return around.every((character) => !/[a-z0-9]/.test(character));
    })
    .toSorted((left, right) => right.name.length - left.name.length)[0];
};

const alertTarget = <S extends { readonly id: string; readonly name: string }>(
  { alertRule, targetResource }: Alert,
  servers: ReadonlyArray<S>,
) =>
  namedIn(lastSegment(alertRule), servers) ??
  servers.find(({ id }) => targetResource !== undefined && serverId(targetResource) === id);

const firstSentence = (text: string | null | undefined) =>
  text
    ?.split(/(?<=[.!?])\s/)[0]
    ?.trim()
    .slice(0, 300) || null;

const machineOf =
  /\/resourcegroups\/([^/]+)\/providers\/microsoft\.compute\/virtualmachines\/([^/]+)/i;
/** The same for every address Azure gives a machine, whose case changes from one API to the next. */
const serverId = (resourceId: string) => {
  const found = machineOf.exec(resourceId);
  return found === null ? null : `azure/${found[1]}/${found[2]}`.toLowerCase();
};

const deliveredCommit = (command: typeof RunCommand.Type) =>
  command.properties.parameters?.find(({ value = "" }) => /^[0-9a-f]{40}$/i.test(value))?.value;

export const make = Effect.gen(function* () {
  const http = yield* HttpClient.HttpClient;
  const processes = yield* ProcessRunner.ProcessRunner;

  const tokens = yield* Cache.makeWith(
    Effect.fn("SolvaServers.azureToken")(function* (audience: string) {
      const { code, stdout, stderr } = yield* processes
        .run({
          command: "az",
          args: ["account", "get-access-token", "--resource", audience, "-o", "json"],
          timeout: "20 seconds",
        })
        .pipe(
          Effect.catchTags({ ProcessSpawnError: () => Effect.fail(failed("cliMissing")) }),
          Effect.mapError((error) =>
            error._tag === "HostReadError" ? error : failed("unreachable"),
          ),
        );
      if (code !== 0) {
        const offline = /connection|timed out|getaddrinfo|name resolution/i.test(stderr);
        return yield* failed(offline ? "unreachable" : "signedOut");
      }
      const token = yield* decodeToken(stdout).pipe(Effect.mapError(() => failed("unreadable")));
      const left = token.expires_on * SECOND - (yield* Clock.currentTimeMillis);
      return { ...token, keptFor: Math.max(0, left - 5 * MINUTE) };
    }),
    {
      capacity: 2,
      timeToLive: (exit) => Duration.millis(Exit.isSuccess(exit) ? exit.value.keptFor : 0),
    },
  );

  const send = Effect.fnUntraced(function* (request: HttpClientRequest.HttpClientRequest) {
    const { status, text } = yield* http.execute(request).pipe(
      Effect.flatMap((response) =>
        Effect.map(response.text, (body) => ({ status: response.status, text: body })),
      ),
      // Azure never redirects these, and following one could hand the token to another host.
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
      Effect.mapError(() => failed("unreachable")),
    );
    if (status === 200) return text;
    if (status === 401 || status === 403) return yield* failed("signedOut");
    if (status === 429) return yield* failed("limited");
    return yield* failed(status >= 500 ? "unreachable" : "unreadable");
  });

  const call = Effect.fnUntraced(function* <A>(
    decode: Decode<A>,
    request: HttpClientRequest.HttpClientRequest,
    audience = MANAGEMENT,
  ) {
    const { accessToken } = yield* Cache.get(tokens, audience);
    const text = yield* send(HttpClientRequest.bearerToken(request, accessToken)).pipe(
      Effect.tapError(({ reason }) =>
        reason === "signedOut" ? Cache.invalidate(tokens, audience) : Effect.void,
      ),
    );
    return yield* decode(text).pipe(Effect.mapError(() => failed("unreadable")));
  });

  const pages = Effect.fnUntraced(function* <A>(
    decode: Decode<{ readonly value: ReadonlyArray<A>; readonly nextLink?: string | null }>,
    first: string,
  ) {
    const all: A[] = [];
    let url: string | null = first;
    while (url !== null) {
      if (!url.startsWith(`${MANAGEMENT}/`)) return yield* failed("unreadable");
      const page: { readonly value: ReadonlyArray<A>; readonly nextLink?: string | null } =
        yield* call(decode, HttpClientRequest.get(url));
      all.push(...page.value);
      url = page.nextLink || null;
    }
    return all;
  });

  const subscription = Effect.map(
    Cache.get(tokens, MANAGEMENT),
    (token) => `${MANAGEMENT}/subscriptions/${token.subscription}`,
  );

  const sizes = yield* Cache.makeWith(
    (region: string) =>
      Effect.gen(function* () {
        const found = yield* pages(
          decodeSizes,
          `${yield* subscription}/providers/Microsoft.Compute/locations/${region}/vmSizes?${COMPUTE}`,
        );
        return new Map(
          found.map((size) => [
            size.name.toLowerCase(),
            { cores: size.numberOfCores, memoryGb: size.memoryInMB / 1024 },
          ]),
        );
      }),
    { capacity: 20, timeToLive: (exit) => (Exit.isSuccess(exit) ? "24 hours" : 0) },
  );

  /**
   * Dollars an hour, by size. The key is a region and its sizes: the price list answers one
   * question in a third of a second, and several at once one after the other, in seconds.
   */
  const prices = yield* Cache.makeWith(
    (key: string) =>
      Effect.gen(function* () {
        const [region, ...names] = key.split("/");
        const text = yield* send(
          HttpClientRequest.get(PRICES).pipe(
            HttpClientRequest.setUrlParams({
              $filter: `serviceName eq 'Virtual Machines' and armRegionName eq '${region}' and priceType eq 'Consumption' and (${names.map((name) => `armSkuName eq '${name}'`).join(" or ")})`,
            }),
          ),
        );
        const { Items } = yield* decodePrices(text).pipe(
          Effect.mapError(() => failed("unreadable")),
        );
        return new Map(
          Items.filter(
            (item) =>
              item.currencyCode === "USD" &&
              item.unitOfMeasure === "1 Hour" &&
              !/Spot|Low Priority/.test(item.skuName) &&
              !item.productName.includes("Windows"),
          ).map((item) => [item.armSkuName.toLowerCase(), item.retailPrice]),
        );
      }),
    { capacity: 20, timeToLive: (exit) => (Exit.isSuccess(exit) ? "24 hours" : 0) },
  );

  const readMetrics = Effect.fnUntraced(function* (machines: ReadonlyArray<Machine>, now: number) {
    const { subscription: id } = yield* Cache.get(tokens, METRICS);
    const regions = Map.groupBy(machines, ({ location }) => location.toLowerCase());
    const batches = [...regions].flatMap(([region, members]) =>
      Array.from({ length: Math.ceil(members.length / 50) }, (_, index) => ({
        region,
        resourceids: members.slice(index * 50, (index + 1) * 50).map((machine) => machine.id),
      })),
    );
    const answers = yield* Effect.forEach(
      batches,
      ({ region, resourceids }) =>
        call(
          decodeBatch,
          HttpClientRequest.post(
            `https://${region}.metrics.monitor.azure.com/subscriptions/${id}/metrics:getBatch`,
          ).pipe(
            HttpClientRequest.setUrlParams({
              "api-version": "2024-02-01",
              metricnamespace: "Microsoft.Compute/virtualMachines",
              metricnames: "Percentage CPU,Available Memory Percentage",
              interval: "PT15M",
              aggregation: "average",
              starttime: iso(seriesStart(now)),
              endtime: iso(now),
            }),
            HttpClientRequest.bodyJsonUnsafe({ resourceids }),
          ),
          METRICS,
        ),
      { concurrency: "unbounded" },
    );
    return new Map(
      answers
        .flatMap(({ values }) => values)
        .map(({ resourceid, value }) => {
          const percent = (metric: string) =>
            quarterHours(
              value
                .filter(({ name }) => name.value === metric)
                .flatMap(({ timeseries }) => timeseries.flatMap(({ data }) => data))
                .map(({ timeStamp, average }) => ({ at: Date.parse(timeStamp), value: average })),
              now,
            );
          return [
            serverId(resourceid),
            {
              cpu: percent("Percentage CPU"),
              freeMemory: percent("Available Memory Percentage"),
            },
          ];
        }),
    );
  });

  const deliveredAt = yield* Cache.makeWith(
    // Its parameters change with each delivery, so a key never names two of them.
    (key: string) =>
      call(
        decodeRunCommand,
        HttpClientRequest.get(`${MANAGEMENT}${key.split("?")[0]}`).pipe(
          HttpClientRequest.setUrlParams({
            "api-version": "2024-07-01",
            $expand: "instanceView",
          }),
        ),
      ).pipe(Effect.map(({ properties }) => isoOf(properties.instanceView?.endTime))),
    { capacity: 200, timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.infinity : 0) },
  );

  /** What runs on a machine, by `vmId`, for when a later delivery is under way or failed. */
  const versions = new Map<string, NonNullable<HostServer["version"]>>();

  const readDelivery = Effect.fnUntraced(function* (machine: typeof Status.Type) {
    const { vmId } = machine.properties;
    const commands = yield* pages(
      decodeRunCommands,
      `${MANAGEMENT}${machine.id}/runCommands?${COMPUTE}`,
    );
    const deliveries = commands.filter((command) => deliveredCommit(command) !== undefined);
    const stateOf = ({ properties }: typeof RunCommand.Type) => properties.provisioningState;
    const done = deliveries.find((command) => stateOf(command) === "Succeeded");
    const commit = done && deliveredCommit(done);
    if (done !== undefined && commit !== undefined) {
      const parameters = done.properties.parameters?.map(({ value }) => value).join("&");
      versions.set(vmId, {
        commit,
        deliveredAt: yield* optional(Cache.get(deliveredAt, `${done.id}?${parameters}`)),
      });
    }
    return {
      version: versions.get(vmId) ?? null,
      updating: deliveries.some((command) => !/^(Succeeded|Failed)$/.test(stateOf(command) ?? "")),
      failed: deliveries.some((command) => stateOf(command) === "Failed"),
    };
  });

  let metrics: Effect.Success<ReturnType<typeof readMetrics>> = new Map();

  const readMachines = Effect.fnUntraced(function* (list: string, now: number) {
    const machines = yield* pages(decodeMachines, list);
    const regions = Map.groupBy(machines, ({ location }) => location.toLowerCase());
    const [measured, catalogue] = yield* Effect.all(
      [
        optional(readMetrics(machines, now)),
        Effect.forEach(
          regions,
          ([region, members]) => {
            const names = new Set(
              members.map(({ properties }) => properties.hardwareProfile.vmSize),
            );
            return Effect.all(
              {
                region: Effect.succeed(region),
                sizes: optional(Cache.get(sizes, region)),
                prices: optional(Cache.get(prices, [region, ...[...names].sort()].join("/"))),
              },
              { concurrency: "unbounded" },
            );
          },
          { concurrency: "unbounded" },
        ),
      ],
      { concurrency: "unbounded" },
    );
    metrics = measured ?? metrics;
    return { machines, regions: new Map(catalogue.map((entry) => [entry.region, entry])) };
  });

  const readStatuses = Effect.fnUntraced(function* (list: string) {
    const statuses = yield* pages(decodeStatuses, `${list}&statusOnly=true`);
    const entries = yield* Effect.forEach(
      statuses,
      (status) =>
        Effect.gen(function* () {
          const power = powerOf(status);
          const delivery = power === "running" ? yield* optional(readDelivery(status)) : null;
          const provisioned = status.properties.instanceView?.statuses?.find(({ code }) =>
            code.startsWith("ProvisioningState/"),
          );
          return [
            serverId(status.id),
            { power, delivery, changedAt: isoOf(provisioned?.time) },
          ] as const;
        }),
      { concurrency: "unbounded" },
    );
    return new Map(entries);
  });

  const readServers = Effect.fn("SolvaServers.readAzure")(function* () {
    // Both tokens at once: each costs a start of `az`.
    const [root] = yield* Effect.all([subscription, optional(Cache.get(tokens, METRICS))], {
      concurrency: "unbounded",
    });
    const now = yield* Clock.currentTimeMillis;
    const list = `${root}/providers/Microsoft.Compute/virtualMachines?${COMPUTE}`;
    const [found, statuses, alerts] = yield* Effect.all(
      [
        readMachines(list, now),
        readStatuses(list),
        // An alert that fires for days leaves the list of the last day, and must still show.
        pages(decodeAlerts, `${root}/${ALERTS}&timeRange=30d&monitorCondition=Fired`),
      ],
      { concurrency: "unbounded" },
    );

    const named = found.machines.flatMap((machine) => {
      const id = serverId(machine.id);
      return id === null ? [] : [{ id, name: machine.name, machine }];
    });
    const alarms = new Map(
      alerts.flatMap(({ properties: { essentials } }) => {
        const target = /^Sev[01]$/.test(essentials.severity) && alertTarget(essentials, named);
        return target ? [[target.id, essentials] as const] : [];
      }),
    );
    return named.map(({ id, name, machine }): AzureServer => {
      const region = found.regions.get(machine.location.toLowerCase());
      const size = region?.sizes?.get(sizeOf(machine));
      const measured = metrics.get(id);
      const hourUsd = region?.prices?.get(sizeOf(machine)) ?? null;
      const { power, delivery, changedAt } = statuses.get(id) ?? {
        power: null,
        delivery: null,
        changedAt: null,
      };
      const cpuSeries =
        size && measured ? scaled(measured.cpu, (used) => (used / 100) * size.cores) : null;
      const memorySeries =
        size && measured
          ? scaled(measured.freeMemory, (free) => ((100 - free) / 100) * size.memoryGb)
          : null;
      const createdIso = isoOf(machine.properties.timeCreated);
      const created = createdIso === null ? null : Date.parse(createdIso);
      const powered = POWER.get(power ?? "") ?? "unknown";
      const state = powered === "running" && delivery?.updating ? "updating" : powered;
      const alarm = alarms.get(id);
      const run = measured ? lastRun(measured.cpu) : null;
      const current = (series: DaySeries | null) => {
        const latest = series && lastRun(series);
        return !latest || state === "asleep" || now - latest.endedAt >= 30 * MINUTE
          ? null
          : round(valueAt(series, latest.endedAt - 1) ?? 0);
      };
      const since = () => {
        if (alarm !== undefined) return isoOf(alarm.startDateTime);
        if (state === "asleep") return run && iso(Math.min(now, run.endedAt));
        if (state !== "running") return changedAt;
        if (run?.startedAt) return iso(Math.max(run.startedAt, created ?? 0));
        return created !== null && created >= seriesStart(now) ? iso(created) : null;
      };
      const group = machineOf.exec(machine.id)?.[1] ?? "";
      const { osDisk, dataDisks = [] } = machine.properties.storageProfile ?? {};
      return {
        id,
        host: "azure",
        name,
        // Azure shouts the group in a machine's address, whatever its real case.
        place: group === group.toUpperCase() ? group.toLowerCase() : group,
        region: machine.location.toLowerCase(),
        state: alarm === undefined ? state : "down",
        stateDetail: alarm ? firstSentence(alarm.description) : state === "unknown" ? power : null,
        since: since(),
        deliveryFailed: delivery?.failed ?? false,
        cores: size?.cores ?? null,
        memoryGb: size?.memoryGb ?? null,
        cpu: current(cpuSeries),
        memory: current(memorySeries),
        cpuDay: cpuSeries ? halfHours(cpuSeries, now) : [],
        version: delivery?.version ?? null,
        engine: null,
        storage: null,
        cost:
          hourUsd === null || !measured
            ? null
            : { usd: round((quartersOn(measured.cpu).length / 4) * hourUsd), estimated: true },
        runs: true,
        created,
        disks: [{ ...osDisk, name: "/" }, ...dataDisks].flatMap(({ name, diskSizeGB }) =>
          name && diskSizeGB ? [{ name, usedGb: null, totalGb: diskSizeGB }] : [],
        ),
        diskIds: [osDisk, ...dataDisks].flatMap(
          (disk) => disk?.managedDisk?.id?.toLowerCase() ?? [],
        ),
        hourUsd,
        cpuSeries,
        memorySeries,
      };
    });
  });

  const readOthers = Effect.fn("SolvaServers.readAzureOthers")(function* () {
    const found = yield* pages(
      decodeNamedResources,
      `${yield* subscription}/resources?api-version=2021-04-01`,
    );
    return found
      .map(({ id, name, type, location }) => ({
        id: id.toLowerCase(),
        name,
        type: type.toLowerCase(),
        place: /\/resourcegroups\/([^/]+)/i.exec(id)?.[1]?.toLowerCase() ?? "",
        region: location,
      }))
      .filter(({ type }) => !PART_OF_A_SERVER.test(type))
      .toSorted(
        (left, right) => left.type.localeCompare(right.type) || left.name.localeCompare(right.name),
      );
  });

  const readBill = Effect.fn("SolvaServers.readAzureBill")(function* () {
    const days = costDays(yield* Clock.currentTimeMillis);
    const body = {
      type: "ActualCost",
      timeframe: "Custom",
      timePeriod: { from: `${days[0]}T00:00:00Z`, to: `${days.at(-1)}T23:59:59Z` },
      dataset: {
        granularity: "Daily",
        aggregation: { usd: { name: "CostUSD", function: "Sum" } },
        grouping: ["ResourceId", "ResourceType"].map((name) => ({ type: "Dimension", name })),
      },
    };
    const lines: Array<BillLine> = [];
    let url: string | null =
      `${yield* subscription}/providers/Microsoft.CostManagement/query?api-version=2023-11-01`;
    while (url !== null) {
      if (!url.startsWith(`${MANAGEMENT}/`)) return yield* failed("unreadable");
      const { properties }: typeof Bill.Type = yield* call(
        decodeBill,
        HttpClientRequest.post(url).pipe(
          // Without a name of its own a caller shares the strictest limit.
          HttpClientRequest.setHeader("ClientType", "T3Code"),
          HttpClientRequest.bodyJsonUnsafe(body),
        ),
      );
      const names = properties.columns.map(({ name }) => name);
      const [usd, day, id, type] = ["CostUSD", "UsageDate", "ResourceId", "ResourceType"].map(
        (name) => names.indexOf(name),
      );
      if ([usd, day, id, type].includes(-1)) return yield* failed("unreadable");
      for (const row of properties.rows) {
        lines.push({
          model: /^microsoft\.cognitiveservices\/accounts$/i.test(String(row[type!])),
          usd: Number(row[usd!]),
          day: String(row[day!]).replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3"),
          resourceId: String(row[id!]).toLowerCase(),
        });
      }
      url = properties.nextLink || null;
    }
    return lines;
  });

  const readCredits = Effect.fn("SolvaServers.readAzureCredits")(function* () {
    const billing = "api-version=2024-04-01";
    const accounts = yield* pages(
      decodeResources,
      `${MANAGEMENT}/providers/Microsoft.Billing/billingAccounts?${billing}`,
    );
    const profiles = yield* Effect.forEach(accounts, ({ id }) =>
      pages(decodeResources, `${MANAGEMENT}${id}/billingProfiles?${billing}`),
    );
    const balances = yield* Effect.forEach(profiles.flat(), ({ id }) =>
      call(
        decodeBalance,
        HttpClientRequest.get(
          `${MANAGEMENT}${id}/providers/Microsoft.Consumption/credits/balanceSummary?api-version=2024-08-01`,
        ),
      ),
    );
    const left = balances
      .map(({ properties }) => properties.balanceSummary.estimatedBalance)
      .filter(({ currency }) => currency === "USD");
    if (left.length === 0) return yield* failed("unreadable");
    return left.reduce((sum, { value }) => sum + value, 0);
  });

  const readActivity = Effect.fn("SolvaServers.readAzureActivity")(function* () {
    const root = yield* subscription;
    const now = yield* Clock.currentTimeMillis;
    const log = (from: number, to: number, status: string) => {
      const filter = `eventTimestamp ge '${iso(from)}' and eventTimestamp le '${iso(to)}' and resourceProvider eq 'Microsoft.Compute' and status eq '${status}'`;
      return pages(
        decodeLog,
        `${root}/providers/Microsoft.Insights/eventtypes/management/values?api-version=2015-04-01&$filter=${encodeURIComponent(filter)}&$select=eventTimestamp,operationName,status,resourceId,correlationId`,
      );
    };
    // The log answers page after page: six windows at once take one sixth of the wait.
    const window = DAY / 6;
    const [entries, alerts] = yield* Effect.all(
      [
        Effect.all(
          [
            ...Array.from({ length: 6 }, (_, index) =>
              log(now - (index + 1) * window, now - index * window, "Succeeded"),
            ),
            log(now - DAY, now, "Failed"),
          ],
          { concurrency: "unbounded" },
        ),
        pages(decodeAlerts, `${root}/${ALERTS}&timeRange=1d`),
      ],
      { concurrency: "unbounded" },
    );
    return { log: entries.flat(), alerts: alerts.map(({ properties }) => properties.essentials) };
  });

  const servers = yield* keep(readServers());
  const others = yield* keep(readOthers());
  const bill = yield* keep(readBill());
  const credits = yield* keep(readCredits());
  const activity = yield* keep(readActivity());

  const reader: HostReader = {
    host: "azure",
    servers: {
      read: (maxAge, staleAge) =>
        Effect.map(servers.read(maxAge, staleAge), (reading) => mapReading(reading, listed)),
      last: () => mapReading(servers.last(), listed),
    },
    detail: (id) =>
      Effect.sync(() => {
        const server = servers.last().value?.find((candidate) => candidate.id === id);
        if (server === undefined) return null;
        return {
          cpu: server.cpuSeries && toSeries(server.cpuSeries),
          memory: server.memorySeries && toSeries(server.memorySeries),
          storage: null,
          http: null,
          monthUsd: monthUsd(server),
        };
      }),
    costs: Effect.fn("SolvaServers.azureCosts")(function* (fresh) {
      const [lines, known] = yield* Effect.all(
        [bill.read(fresh ? 15 * MINUTE : 4 * HOUR), servers.read(5 * MINUTE)],
        { concurrency: "unbounded" },
      );
      const days = costDays(yield* Clock.currentTimeMillis);
      if (known.value === null) return { ...lines, value: null, failure: known.failure };
      const machines = known.value;
      return mapReading(lines, (value) =>
        costRows(
          value.filter(({ model }) => !model),
          machines,
          days,
        ),
      );
    }),
    activity: Effect.fn("SolvaServers.azureActivity")(function* (fresh) {
      const [entries, known] = yield* Effect.all(
        [activity.read(fresh ? 0 : MINUTE), servers.read(5 * MINUTE)],
        { concurrency: "unbounded" },
      );
      if (known.value === null) return { ...entries, value: null, failure: known.failure };
      const machines = known.value;
      return mapReading(entries, ({ log, alerts }) => [
        ...machineEvents(log, machines),
        ...alerts.map((alert) => alertEvent(alert, machines)),
      ]);
    }),
  };
  return {
    reader,
    others: (fresh: boolean) =>
      Effect.map(
        optional(others.read(fresh ? 0 : 5 * MINUTE, HOUR)),
        (reading) => reading?.value ?? null,
      ),
    credits: (fresh: boolean) =>
      Effect.map(
        optional(credits.read(fresh ? 15 * MINUTE : 4 * HOUR)),
        (reading) => reading?.value ?? null,
      ),
    /** What the AI models cost each day, from the bill that `costs` reads for the servers. */
    models: Effect.fn("SolvaServers.azureModels")(function* (fresh: boolean) {
      const { value } = yield* bill.read(fresh ? 15 * MINUTE : 4 * HOUR);
      const days = costDays(yield* Clock.currentTimeMillis);
      return value === null
        ? null
        : dailyUsd(
            days,
            value.filter(({ model }) => model),
          );
    }),
  };
});

const listed = (servers: ReadonlyArray<AzureServer>) => ({ servers, spending: null });

const monthUsd = ({ hourUsd }: AzureServer) =>
  hourUsd === null ? null : round(hourUsd * MONTH_HOURS);

interface BillLine extends CostLine {
  readonly resourceId: string;
  /** An AI model's, which no server owns. */
  readonly model: boolean;
}

const costRows = (
  lines: ReadonlyArray<BillLine>,
  servers: ReadonlyArray<AzureServer>,
  days: ReadonlyArray<string>,
): ReadonlyArray<CostRow> => {
  const billed = Map.groupBy(lines, ({ resourceId }) => {
    const id = serverId(resourceId);
    return (
      servers.find((server) => server.id === id || server.diskIds.includes(resourceId)) ??
      namedIn(lastSegment(resourceId), servers) ??
      (lastSegment(resourceId) || "Azure")
    );
  });
  const gone = [...billed].flatMap(([owner, own]): CostRow[] =>
    typeof owner === "string"
      ? [
          {
            serverId: null,
            host: "azure",
            name: owner,
            dailyUsd: dailyUsd(days, own),
            estimated: false,
          },
        ]
      : [],
  );
  const known = servers.flatMap((server): CostRow[] => {
    const own = billed.get(server);
    const { hourUsd, cpuSeries } = server;
    if (own === undefined && (hourUsd === null || cpuSeries === null)) return [];
    const bill = dailyUsd(days, own ?? []);
    const hours = dailyUsd(
      days,
      hourUsd === null || cpuSeries === null
        ? []
        : quartersOn(cpuSeries).map((at) => ({ day: iso(at).slice(0, 10), usd: hourUsd / 4 })),
    );
    // Azure bills hours late, a part of a day at a time: until it has, the hours on say more.
    const daily = bill.map((usd, index) => Math.max(usd, hours[index] ?? 0));
    return [
      {
        serverId: server.id,
        host: "azure",
        name: server.name,
        dailyUsd: daily,
        estimated: own === undefined || daily.some((usd, index) => usd !== bill[index]),
      },
    ];
  });
  return [...known, ...gone];
};

const alertEvent = (alert: Alert, servers: ReadonlyArray<AzureServer>): SolvaServerEvent => {
  const server = alertTarget(alert, servers);
  return {
    at: isoOf(alert.startDateTime) ?? alert.startDateTime,
    kind: "alert",
    host: "azure",
    serverId: server?.id ?? null,
    server: server?.name ?? lastSegment(alert.alertRule),
    commit: null,
    detail: firstSentence(alert.description),
    endedAt: isoOf(alert.monitorConditionResolvedDateTime),
  };
};

const machineEvents = (log: ReadonlyArray<LogEntry>, servers: ReadonlyArray<AzureServer>) => {
  const once = new Map(
    log.map((entry) => [
      `${entry.correlationId}/${entry.operationName.value}/${entry.resourceId}`.toLowerCase(),
      { ...entry, at: Date.parse(entry.eventTimestamp) },
    ]),
  );
  const byMachine = Map.groupBy(once.values(), ({ resourceId }) => serverId(resourceId));
  return [...byMachine].flatMap(([id, entries]) =>
    id === null
      ? []
      : eventsOf(
          id,
          entries.toSorted((left, right) => left.at - right.at),
          servers.find((server) => server.id === id),
        ),
  );
};

/** One machine's log, oldest first, without the calls that changed nothing. */
const eventsOf = (
  id: string,
  entries: ReadonlyArray<LogEntry & { readonly at: number }>,
  server: AzureServer | undefined,
) => {
  const events: SolvaServerEvent[] = [];
  let exists: boolean | null = null;
  let on: boolean | null = null;
  for (const { at, operationName, status, resourceId } of entries) {
    const add = (kind: SolvaServerEvent["kind"]) =>
      events.push({
        at: iso(at),
        kind,
        host: "azure",
        serverId: server?.id ?? null,
        server: server?.name ?? machineOf.exec(resourceId)?.[2] ?? lastSegment(id),
        commit: null,
        detail: null,
        endedAt: null,
      });
    const operation = operationName.value
      .toLowerCase()
      .replace("microsoft.compute/virtualmachines/", "");
    if (status.value === "Failed") {
      if (operation === "runcommands/write") add("deliveryFailed");
      continue;
    }
    if (on === null && server?.cpuSeries) {
      on = valueAt(server.cpuSeries, at - 15 * MINUTE) !== null;
    }
    switch (operation) {
      case "write": {
        // Azure logs every change to a machine as a `write`; only the first one creates it.
        const creates =
          server === undefined || (server.created !== null && at < server.created + 10 * MINUTE);
        if (creates && exists !== true) {
          add("created");
          on = true;
        }
        exists = true;
        break;
      }
      case "delete":
        if (exists !== false) add("deleted");
        exists = false;
        on = false;
        break;
      case "start/action":
        if (on !== true) add("started");
        on = true;
        break;
      case "deallocate/action":
      case "poweroff/action":
        if (on !== false) add("stopped");
        on = false;
        break;
      case "restart/action":
        add("restarted");
        on = true;
        break;
      case "runcommands/write":
        add("delivered");
        break;
    }
  }
  const last = events.findLastIndex(({ kind }) => kind === "delivered");
  return events.map((event, index) =>
    index === last ? { ...event, commit: server?.version?.commit ?? null } : event,
  );
};
