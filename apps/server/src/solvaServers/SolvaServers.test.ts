import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import { iso } from "./host.ts";
import * as SolvaServers from "./SolvaServers.ts";

const TOKEN = "token-of-this-test";
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const NOW = Date.parse("2026-03-10T12:00:00Z");
const ago = (minutes: number) => iso(NOW - minutes * 60_000);

const machineId = (name: string) =>
  `/subscriptions/sub/resourceGroups/acme/providers/Microsoft.Compute/virtualMachines/${name}`;
const quarters = (values: ReadonlyArray<number | null>) =>
  values.map((average, index) => ({
    timeStamp: ago((values.length - index) * 15),
    ...(average === null ? {} : { average }),
  }));

/** What Azure and Railway hold; each test changes only what it is about. */
const makeWorld = () => ({
  azureStatus: 200,
  railwaySignedOut: false,
  machines: [{ name: "voice-1", power: "running", cpu: quarters([50, 50, 50, 50]) }],
  alerts: [] as unknown[],
  runCommands: [] as unknown[],
  log: [] as unknown[],
  bill: [] as unknown[],
  services: [] as unknown[],
  deployments: [] as unknown[],
  volumes: [] as unknown[],
  calls: "",
  disks: "{}",
  resources: [] as unknown[],
  urls: [] as string[],
});
type World = ReturnType<typeof makeWorld>;

const azureAnswer = (world: World, url: URL) => {
  const path = url.pathname;
  if (path.endsWith("/metrics:getBatch")) {
    return {
      values: world.machines.map(({ name, cpu }) => ({
        resourceid: machineId(name),
        value: ["Percentage CPU", "Available Memory Percentage"].map((metric) => ({
          name: { value: metric },
          timeseries: [{ data: cpu }],
        })),
      })),
    };
  }
  if (path.endsWith("/runCommands")) return { value: world.runCommands };
  if (path.includes("/runCommands/")) {
    return {
      ...(world.runCommands[0] as object),
      properties: { instanceView: { endTime: ago(5) } },
    };
  }
  if (path.endsWith("/vmSizes")) {
    return { value: [{ name: "Standard_D8", numberOfCores: 8, memoryInMB: 32_768 }] };
  }
  if (path.endsWith("/virtualMachines")) {
    return {
      value: world.machines.map(({ name, power }) => ({
        id: machineId(name),
        name,
        location: "northeurope",
        properties: {
          vmId: name,
          timeCreated: "2026-01-01T00:00:00Z",
          hardwareProfile: { vmSize: "Standard_D8" },
          storageProfile: {
            osDisk: { name: `${name}_OsDisk`, diskSizeGB: 64 },
            dataDisks: [{ name: `${name}-data`, diskSizeGB: 256 }],
          },
          instanceView: { statuses: [{ code: `PowerState/${power}` }] },
        },
      })),
    };
  }
  if (path.endsWith("/resources")) return { value: world.resources };
  if (path.endsWith("/alerts")) return { value: world.alerts };
  if (path.endsWith("/management/values")) {
    return { value: url.search.includes("Failed") ? [] : world.log };
  }
  if (path.endsWith("/Microsoft.CostManagement/query")) {
    const columns = ["CostUSD", "UsageDate", "ResourceId", "ResourceType"];
    return { properties: { columns: columns.map((name) => ({ name })), rows: world.bill } };
  }
  if (path.endsWith("/retail/prices")) {
    return {
      Items: [
        {
          armSkuName: "Standard_D8",
          skuName: "D8",
          productName: "D Series",
          retailPrice: 0.5,
          currencyCode: "USD",
          unitOfMeasure: "1 Hour",
        },
      ],
    };
  }
  return { value: [] };
};

const list = (nodes: ReadonlyArray<unknown>) => ({ edges: nodes.map((node) => ({ node })) });

const railwayAnswer = (world: World, query: string) => {
  if (query.includes("workspaces")) return { me: { workspaces: [{ id: "w" }] } };
  if (query.includes("BackupList")) {
    return { b0: [{ createdAt: ago(600) }, { createdAt: ago(60) }] };
  }
  if (query.includes("usage(")) return { day: [] };
  if (query.includes("metrics(")) return { metrics: [] };
  if (query.includes("deployments(")) {
    return {
      p0: { pageInfo: { hasNextPage: false, endCursor: null }, ...list(world.deployments) },
    };
  }
  return {
    workspace: {
      customer: {
        currentUsage: 10,
        billingPeriod: { start: ago(1000), end: ago(-1000) },
        usageLimit: { hardLimit: 25 },
      },
      projects: list([
        {
          id: "p",
          name: "Shop",
          environments: list([
            {
              id: "e",
              name: "production",
              serviceInstances: list(world.services),
              volumeInstances: list(world.volumes),
            },
          ]),
        },
      ]),
    },
  };
};

const deployment = (status: string, instance: string, commitHash?: string) => ({
  status,
  createdAt: ago(100),
  statusUpdatedAt: ago(90),
  meta: { commitHash },
  instances: [{ status: instance, region: "eu" }],
});
const service = (
  name: string,
  latest: unknown,
  active: ReadonlyArray<unknown>,
  image?: string,
) => ({
  serviceId: name,
  serviceName: name,
  cronSchedule: null,
  source: { image: image ?? null },
  domains: { serviceDomains: [], customDomains: [] },
  latestDeployment: latest,
  activeDeployments: active,
});

const ran = (stdout: string, code = 0) => ({
  stdout,
  stderr: "",
  code: ChildProcessSpawner.ExitCode(code),
  timedOut: false,
  stdoutTruncated: false,
  stderrTruncated: false,
  stdoutInvalidUtf8: false,
  stderrInvalidUtf8: false,
});

const withServers = <A, E>(
  world: World,
  test: (servers: SolvaServers.SolvaServers["Service"]) => Effect.Effect<A, E>,
  catalogue: unknown = {},
) => {
  const http = HttpClient.make((request, url) =>
    Effect.sync(() => {
      world.urls.push(url.href);
      const answer =
        world.azureStatus === 200
          ? Response.json(azureAnswer(world, url))
          : new Response(TOKEN, { status: world.azureStatus });
      return HttpClientResponse.fromWeb(request, answer);
    }),
  );
  const processes = ProcessRunner.ProcessRunner.of({
    run: ({ command, stdin = "" }) =>
      Effect.sync(() => {
        if (command === "az") {
          return ran(
            JSON.stringify({
              accessToken: TOKEN,
              expires_on: NOW / 1000 + 3600,
              subscription: "sub",
            }),
          );
        }
        if (command === "calls") return ran(world.calls);
        if (command === "disks") return ran(world.disks);
        return world.railwaySignedOut
          ? ran(`Unauthorized. Please login with railway login ${TOKEN}`, 1)
          : ran(JSON.stringify({ data: railwayAnswer(world, stdin) }));
      }),
  });
  return Effect.gen(function* () {
    yield* TestClock.setTime(NOW);
    const { baseDir } = yield* ServerConfig.ServerConfig;
    const file = (yield* Path.Path).join(baseDir, "solva-servers.json");
    yield* (yield* FileSystem.FileSystem).writeFileString(file, JSON.stringify(catalogue));
    return yield* test(yield* SolvaServers.SolvaServers);
  }).pipe(
    Effect.provide(
      SolvaServers.layer.pipe(
        Layer.provide(Layer.succeed(HttpClient.HttpClient, http)),
        Layer.provide(Layer.succeed(ProcessRunner.ProcessRunner, processes)),
        Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "solva-servers-" })),
        Layer.provideMerge(NodeServices.layer),
      ),
    ),
  );
};

it.effect("a host that fails keeps its last servers and leaves the other one alone", () => {
  const world = makeWorld();
  world.machines.push({ name: "voice-2", power: "running", cpu: [] });
  world.services = [
    service("api", deployment("SUCCESS", "RUNNING"), [deployment("SUCCESS", "RUNNING", COMMIT)]),
  ];
  return withServers(world, (servers) =>
    Effect.gen(function* () {
      const names = (report: { readonly servers: ReadonlyArray<{ readonly name: string }> }) =>
        report.servers.map(({ name }) => name);
      expect(names(yield* servers.read({}))).toEqual(["voice-1", "voice-2", "api"]);

      world.machines.pop();
      world.railwaySignedOut = true;
      yield* TestClock.adjust("1 minute");
      const signedOut = yield* servers.read({});
      expect(names(signedOut)).toEqual(["voice-1", "api"]);
      expect(signedOut.hosts).toEqual([
        { host: "azure", readAt: ago(-1), failure: null },
        { host: "railway", readAt: ago(0), failure: "signedOut" },
      ]);

      world.railwaySignedOut = false;
      world.azureStatus = 503;
      const unreachable = yield* servers.read({ fresh: true });
      expect(names(unreachable)).toEqual(["voice-1", "api"]);
      expect(unreachable.hosts.map(({ failure }) => failure)).toEqual(["unreachable", null]);
      expect(JSON.stringify([signedOut, unreachable])).not.toContain(TOKEN);
    }),
  );
});

it.effect("tells a server switched off on purpose from one that should be on", () => {
  const world = makeWorld();
  const off = { power: "deallocated", cpu: quarters([50, null, null]) };
  world.machines = [
    { name: "voice-1", ...off },
    { name: "bench", ...off },
    { name: "voice-10", power: "running", cpu: quarters([50, 50]) },
  ];
  world.alerts = [
    {
      properties: {
        essentials: {
          alertRule: "/subscriptions/sub/providers/microsoft.insights/rules/voice-10-silent",
          description: "No sign of life. Restart it.",
          severity: "Sev0",
          startDateTime: ago(20),
        },
      },
    },
  ];
  world.services = [
    service("api", deployment("FAILED", "REMOVED"), []),
    service("site", deployment("BUILDING", "CREATED"), [deployment("SUCCESS", "RUNNING")]),
    service("worker", deployment("SUCCESS", "CRASHED"), [deployment("SUCCESS", "CRASHED")]),
    service(
      "shop-db",
      deployment("SUCCESS", "RUNNING"),
      [deployment("SUCCESS", "RUNNING")],
      "ghcr.io/acme/postgres-ssl:17",
    ),
  ];
  world.volumes = [
    {
      id: "v",
      serviceId: "shop-db",
      currentSizeMB: 2100,
      sizeMB: 50_000,
      region: "eu",
      mountPath: "/data",
    },
  ];
  return withServers(
    world,
    (servers) =>
      Effect.gen(function* () {
        const report = yield* servers.read({});
        const states = report.servers.map(({ name, state, stateDetail }) => [
          name,
          state,
          stateDetail,
        ]);
        expect(states).toEqual([
          ["voice-1", "down", null],
          ["voice-10", "down", "No sign of life."],
          ["api", "down", null],
          ["bench", "asleep", null],
          ["shop-db", "running", null],
          ["site", "updating", null],
          ["worker", "down", "CRASHED"],
        ]);
        expect(report.servers.find(({ name }) => name === "shop-db")).toMatchObject({
          engine: "PostgreSQL 17",
          storage: { usedGb: 2.1, totalGb: 50, backups: { count: 2, lastAt: ago(60) } },
        });
      }),
    {
      groups: [
        {
          name: "Voice",
          alwaysOn: true,
          servers: [{ match: "voice-*" }, { match: "shop/production/API" }],
        },
      ],
    },
  );
});

it.effect("says which version runs while the next one is delivered", () => {
  const world = makeWorld();
  const delivery = (commit: string, provisioningState: string) => [
    {
      id: `${machineId("voice-1")}/runCommands/deliver`,
      properties: { provisioningState, parameters: [{ value: commit }] },
    },
  ];
  world.runCommands = delivery(COMMIT, "Succeeded");
  return withServers(world, (servers) =>
    Effect.gen(function* () {
      const running = yield* servers.read({});
      expect(running.servers[0]).toMatchObject({ state: "running", version: { commit: COMMIT } });

      world.runCommands = delivery(COMMIT.replaceAll("0", "f"), "Running");
      const updating = yield* servers.read({ fresh: true });
      expect(updating.servers[0]).toMatchObject({ state: "updating", version: { commit: COMMIT } });
    }),
  );
});

it.effect("shows the calls of each server it can count, and none when the count breaks", () => {
  const world = makeWorld();
  world.machines.push({ name: "voice-2", power: "running", cpu: [] });
  world.calls = '{"voice-1": 0}\n';
  return withServers(
    world,
    (servers) =>
      Effect.gen(function* () {
        const counts = Effect.map(servers.read({ fresh: true }), (report) =>
          report.servers.map(({ name, calls }) => [name, calls]),
        );
        expect(yield* counts).toEqual([
          ["voice-1", 0],
          ["voice-2", undefined],
        ]);

        world.calls = "signed out";
        yield* TestClock.adjust("1 minute");
        expect(yield* counts).toEqual([
          ["voice-1", undefined],
          ["voice-2", undefined],
        ]);
      }),
    { activeCalls: { command: ["other"], byServer: ["calls"] } },
  );
});

it.effect(
  "lists every disk of a machine, how full those it can read are, and the rest of Azure",
  () => {
    const world = makeWorld();
    world.machines.push({ name: "bench", power: "running", cpu: [] });
    world.disks = '{"bench": [{"name": "/data", "usedGb": 250, "totalGb": 256}]}';
    const resource = (type: string, name: string) => ({
      id: `/subscriptions/sub/resourceGroups/Acme/providers/${type}/${name}`,
      name,
      type,
      location: "northeurope",
    });
    world.resources = [
      resource("Microsoft.Compute/disks", "bench-data"),
      resource("Microsoft.Network/publicIPAddresses", "bench-ip"),
      resource("Microsoft.KeyVault/vaults", "secrets"),
      resource("Microsoft.New/things", "unheard-of"),
    ];
    return withServers(
      world,
      (servers) =>
        Effect.gen(function* () {
          const report = yield* servers.read({});
          expect(report.servers.map(({ name, disks }) => [name, disks])).toEqual([
            ["bench", [{ name: "/data", usedGb: 250, totalGb: 256 }]],
            [
              "voice-1",
              [
                { name: "/", usedGb: null, totalGb: 64 },
                { name: "voice-1-data", usedGb: null, totalGb: 256 },
              ],
            ],
          ]);
          expect(report.others?.map(({ name, type, place }) => [name, type, place])).toEqual([
            ["secrets", "microsoft.keyvault/vaults", "acme"],
            ["unheard-of", "microsoft.new/things", "acme"],
          ]);
        }),
      { disks: { command: ["disks"] } },
    );
  },
);

it.effect("refuses the detail of a server it did not list, without asking a host for it", () => {
  const world = makeWorld();
  return withServers(world, (servers) =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(servers.detail({ id: "azure/acme/intruder" }));
      expect(error.reason).toBe("serverGone");
      expect(world.urls.join()).not.toContain("intruder");
    }),
  );
});

it.effect("leaves out a start that found the machine already on", () => {
  const world = makeWorld();
  const entry = (operation: string, minutes: number) => ({
    correlationId: `${operation}-${minutes}`,
    eventTimestamp: ago(minutes),
    operationName: { value: `Microsoft.Compute/virtualMachines/${operation}/action` },
    status: { value: "Succeeded" },
    resourceId: machineId("voice-1"),
  });
  world.log = [entry("start", 10), entry("start", 20), entry("deallocate", 30), entry("start", 35)];
  return withServers(world, (servers) =>
    Effect.gen(function* () {
      const { events } = yield* servers.activity({});
      expect(events.map(({ at, kind }) => [at, kind])).toEqual([
        [ago(20), "started"],
        [ago(30), "stopped"],
      ]);
    }),
  );
});

it.effect("dates a crash from the crash, even of a version delivered days ago", () => {
  const world = makeWorld();
  const crashed = (createdAt: string, statusUpdatedAt: string) => ({
    ...deployment("CRASHED", "CRASHED"),
    createdAt,
    statusUpdatedAt,
  });
  const recent = crashed(ago(300), ago(10));
  const old = crashed(ago(5000), ago(20));
  world.services = [service("api", recent, []), service("worker", old, [])];
  world.deployments = [{ ...recent, id: "d", serviceId: "api", environmentId: "e" }];
  return withServers(world, (servers) =>
    Effect.gen(function* () {
      const { events } = yield* servers.activity({});
      expect(events.map(({ at, kind, server }) => [at, kind, server])).toEqual([
        [ago(10), "crashed", "api"],
        [ago(20), "crashed", "worker"],
      ]);
    }),
  );
});

it.effect("counts the hours that Azure has not billed yet at the public price", () => {
  const world = makeWorld();
  world.bill = [
    [3, 20260309, machineId("voice-1"), "microsoft.compute/virtualmachines"],
    [2, 20260309, "/subscriptions/s/accounts/models", "Microsoft.CognitiveServices/accounts"],
  ];
  return withServers(world, (servers) =>
    Effect.gen(function* () {
      const { rows, azureModelsDailyUsd } = yield* servers.costs({});
      expect(azureModelsDailyUsd).toEqual([0, 0, 0, 0, 0, 2, 0]);
      expect(rows).toEqual([
        expect.objectContaining({
          name: "voice-1",
          dailyUsd: [0, 0, 0, 0, 0, 3, 0.5],
          estimated: true,
        }),
      ]);
    }),
  );
});
