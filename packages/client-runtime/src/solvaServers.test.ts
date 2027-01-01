import type {
  SolvaServer,
  SolvaServerEvent,
  SolvaServersReport,
} from "@t3tools/contracts/solvaServers";
import { describe, expect, it } from "vite-plus/test";

import {
  solvaActivityLines,
  solvaCostSummary,
  solvaDatabases,
  solvaServerGroups,
  solvaServerRows,
  solvaServersOverview,
  solvaSpendingLimit,
  solvaStorageUse,
} from "./solvaServers.ts";

const READ_AT = "2026-03-10T21:12:00.000Z";

const server = (id: string, values: Partial<SolvaServer> = {}): SolvaServer => ({
  id,
  host: "azure",
  name: id,
  place: "acme",
  region: null,
  group: null,
  role: null,
  runs: true,
  takesCalls: false,
  state: "running",
  stateDetail: null,
  since: null,
  deliveryFailed: false,
  cores: 8,
  memoryGb: 32,
  cpu: 1,
  memory: 4,
  cpuDay: [],
  version: null,
  engine: null,
  storage: null,
  cost: null,
  ...values,
});

const report = (
  servers: readonly SolvaServer[],
  values: Partial<SolvaServersReport> = {},
): SolvaServersReport => ({
  hosts: [
    { host: "azure", readAt: READ_AT, failure: null },
    { host: "railway", readAt: READ_AT, failure: null },
  ],
  groups: [],
  servers,
  spending: null,
  activeCalls: null,
  ...values,
});

describe("solvaServerRows", () => {
  it("calls a server busy from its size alone, since its processor last rose", () => {
    const rows = solvaServerRows(
      report([
        server("busy-1", { cpu: 6, cpuDay: [7, null, 0.4, 3.2, 5, 6] }),
        server("full-1", { memory: 29 }),
        // Its host bills what is used: a high figure is not a share of anything.
        server("usage-1", { host: "railway", cores: null, memoryGb: null, cpu: 12, memory: 60 }),
        server("asleep-1", { state: "asleep", cpu: 8 }),
      ]),
    );
    expect(rows.map((row) => row.status)).toEqual(["busy", "busy", "running", "asleep"]);
    // The half hour under way began at 21:00, and the two before it were already above 40%.
    expect(rows[0]?.load).toEqual({ by: "cpu", share: 0.75, since: "2026-03-10T20:00:00.000Z" });
    expect(rows[1]?.load).toEqual({ by: "memory", share: 29 / 32, since: null });
    expect(solvaServersOverview(rows).attention?.server.id).toBe("full-1");
  });

  it("keeps the servers of a host that failed, without a word on their state", () => {
    const rows = solvaServerRows(
      report([server("web-1", { host: "railway", state: "down" }), server("voice-1")], {
        hosts: [
          { host: "azure", readAt: READ_AT, failure: null },
          { host: "railway", readAt: READ_AT, failure: "unreachable" },
        ],
      }),
    );
    expect(rows.map((row) => row.status)).toEqual(["unread", "running"]);
    expect(solvaServersOverview(rows)).toMatchObject({ down: [], on: 1, attention: null });
  });
});

it("groups in the report's order, puts outages first and gathers the servers it cannot place", () => {
  const groups = solvaServerGroups(
    solvaServerRows(
      report([
        server("stray-1", { group: "Removed" }),
        server("shop-api", { group: "Shop", cost: { usd: 1, estimated: false } }),
        server("shop-web", {
          group: "Shop",
          host: "railway",
          state: "down",
          cost: { usd: 0.5, estimated: true },
        }),
        server("voice-1", { group: "Voice" }),
        server("stray-2"),
      ]),
    ),
    [
      { name: "Voice", collapsed: true },
      { name: "Empty", collapsed: false },
      { name: "Shop", collapsed: false },
    ],
  );
  expect(groups.map((group) => [group.name, group.rows.map((row) => row.server.id)])).toEqual([
    ["Voice", ["voice-1"]],
    ["Shop", ["shop-web", "shop-api"]],
    [null, ["stray-1", "stray-2"]],
  ]);
  expect(groups[1]).toMatchObject({
    hosts: [
      { host: "azure", count: 1 },
      { host: "railway", count: 1 },
    ],
    cost: { usd: 1.5, estimated: true },
  });
});

it("warns of the spending limit only when it falls before the period ends", () => {
  const spending = {
    spentUsd: 30,
    limitUsd: 50,
    perDayUsd: 4,
    periodStart: "2026-03-01T00:00:00.000Z",
    periodEnd: "2026-03-20T00:00:00.000Z",
  };
  expect(solvaSpendingLimit(spending, "2026-03-10T00:00:00.000Z")).toEqual({
    limitUsd: 50,
    leftUsd: 20,
    daysLeft: 5,
    stopsAt: "2026-03-15T00:00:00.000Z",
    fill: 0.5,
  });
  expect(
    solvaSpendingLimit({ ...spending, perDayUsd: 1 }, "2026-03-10T00:00:00.000Z"),
  ).toMatchObject({ daysLeft: 20, stopsAt: null, fill: 1 });
  expect(solvaSpendingLimit({ ...spending, limitUsd: null }, READ_AT)).toBeNull();
});

it("warns of a machine whose disk is almost full, and lists every disk of the machines", () => {
  const rows = solvaServerRows(
    report([
      server("bench", {
        // Busy too, but a full disk stops it first.
        cpu: 8,
        disks: [
          { name: "/", usedGb: 6, totalGb: 60 },
          { name: "/data", usedGb: 250, totalGb: 256 },
        ],
      }),
      server("voice-1", { disks: [{ name: "/", usedGb: null, totalGb: 64 }] }),
      server("shop-db", {
        engine: "PostgreSQL 17",
        storage: { usedGb: 50, totalGb: 100, backups: null },
      }),
    ]),
  );
  expect(rows.map(({ status, disk }) => [status, disk?.name])).toEqual([
    ["full", "/data"],
    ["running", undefined],
    ["running", null],
  ]);
  const overview = solvaServersOverview(rows);
  expect(overview.full.map(({ server: { id } }) => id)).toEqual(["bench"]);
  expect(overview.on).toBe(3);
  const { rows: databases, disks, fullest, storage } = solvaDatabases(rows);
  expect(databases.map((row) => row.server.id)).toEqual(["shop-db"]);
  expect(disks.map(({ row, disk }) => `${row.server.id} ${disk.name}`)).toEqual([
    "bench /data",
    "bench /",
    "voice-1 /",
  ]);
  expect(fullest).toMatchObject({ row: { server: { id: "bench" } }, disk: { name: "/data" } });
  expect(storage).toEqual({ usedGb: 306, totalGb: 416 });
});

it("adds up the disks, finds the fullest and tells a disk without a server", () => {
  const disk = (usedGb: number, totalGb: number) => ({
    usedGb,
    totalGb,
    backups: null,
  });
  const rows = solvaServerRows(
    report([
      server("shop-api"),
      server("shop-db", { engine: "PostgreSQL 17", storage: disk(40, 100) }),
      server("cache", { engine: "Redis 8" }),
      server("old-data", { runs: false, state: "asleep", cpu: null, storage: disk(9, 10) }),
      server("paused-db", { state: "asleep", cpu: null, storage: disk(1, 100) }),
    ]),
  );
  const databases = solvaDatabases(rows);
  expect(databases.rows.map((row) => [row.server.id, row.status])).toEqual([
    ["shop-db", "running"],
    ["cache", "running"],
    ["old-data", "disk"],
    ["paused-db", "asleep"],
  ]);
  expect(databases).toMatchObject({ databases: 2, storage: { usedGb: 50, totalGb: 210 } });
  expect(databases.fullest?.row.server.id).toBe("old-data");
  expect([79, 80, 90].map((used) => solvaStorageUse(disk(used, 100)).level)).toEqual([
    "ok",
    "high",
    "full",
  ]);
});

it("puts one version delivered to several servers on one line, and a later delivery on another", () => {
  const event = (
    time: string,
    name: string,
    values: Partial<SolvaServerEvent> = {},
  ): SolvaServerEvent => ({
    at: `2026-03-10T${time}:00.000Z`,
    kind: "delivered",
    host: "azure",
    serverId: name,
    server: name,
    commit: "abc1234",
    detail: null,
    endedAt: null,
    ...values,
  });
  const lines = solvaActivityLines([
    event("21:10", "voice-1"),
    event("21:08", "shop-api", { commit: "def5678" }),
    event("21:06", "voice-2"),
    event("21:05", "voice-1", { kind: "deliveryFailed" }),
    event("21:02", "voice-3"),
    event("20:40", "voice-1"),
    event("20:39", "voice-2", { commit: null }),
    event("20:38", "voice-3", { commit: null }),
  ]);
  expect(lines.map((line) => [line.type, line.servers.map((entry) => entry.name)])).toEqual([
    ["delivery", ["voice-1", "voice-2", "voice-3"]],
    ["delivery", ["shop-api"]],
    ["alert", ["voice-1"]],
    ["delivery", ["voice-1"]],
    ["delivery", ["voice-2"]],
    ["delivery", ["voice-3"]],
  ]);
});

it("adds servers and providers up by who pays, without counting Azure's servers twice", () => {
  const days = Array.from(
    { length: 7 },
    (_, index) => `2026-03-${String(4 + index).padStart(2, "0")}`,
  );
  const week = (value: number) => days.map(() => value);
  const row = (name: string, host: "azure" | "railway", usd: number, serverId: string | null) => ({
    serverId,
    host,
    name,
    dailyUsd: week(usd),
    estimated: host === "azure",
  });
  const costs = {
    hosts: [],
    days,
    rows: [
      row("voice-1", "azure", 5, "voice-1"),
      row("shop-api", "railway", 2, "shop-api"),
      row("old-api", "railway", 1, null),
      row("cron", "railway", 0.001, "cron"),
    ],
    azureCreditsUsd: 1000,
    azureModelsDailyUsd: week(3),
  };
  const provider = (
    id: string,
    currency: "usd" | "chf",
    paidBy: "balance" | "grant",
    usd: number,
    failed = false,
  ) => ({
    id,
    name: id,
    readAt: null,
    failed,
    balance: null,
    usage: null,
    // Its last day is one day after the servers' last one.
    cost: {
      currency,
      paidBy,
      daily: Array.from({ length: 30 }, (_, index) => (index === 29 ? 900 : usd)),
    },
  });
  const usage = {
    version: 1 as const,
    readAt: READ_AT,
    days: Array.from({ length: 30 }, (_, index) =>
      index < 19 ? `2026-02-${index + 10}` : `2026-03-${`${index - 18}`.padStart(2, "0")}`,
    ),
    providers: [
      provider("speech", "usd", "balance", 4, true),
      provider("swiss", "chf", "balance", 10),
      // The whole bill of Azure: its servers and its models.
      provider("azure", "usd", "grant", 8),
      provider("voices", "usd", "grant", 1),
    ],
  };

  const paid = solvaCostSummary(costs, usage, "paid");
  expect(paid.rows.map(({ name, weekUsd, monthUsd }) => [name, weekUsd, monthUsd])).toEqual([
    ["speech", 28, 120],
    ["shop-api", 14, 60],
    ["old-api", 7, null],
  ]);
  expect(paid).toMatchObject({
    providersUsd: 28,
    others: { count: 1 },
    francs: [{ name: "swiss", weekChf: 70 }],
    unread: ["speech"],
  });
  expect(paid.serversUsd).toBeCloseTo(21.007);

  const credits = solvaCostSummary(costs, usage, "credits");
  expect(credits).toMatchObject({ serversUsd: 35, providersUsd: 28, unread: [] });
  expect(credits.days[0]).toEqual({ day: "2026-03-04", serversUsd: 5, providersUsd: 4 });
  expect(solvaCostSummary({ ...costs, azureModelsDailyUsd: null }, null, "credits")).toMatchObject({
    serversUsd: 35,
    providersUsd: 0,
    unread: ["Azure"],
  });
});
