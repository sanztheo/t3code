import type {
  SolvaHostReading,
  SolvaServer,
  SolvaServerCosts,
  SolvaServerEvent,
  SolvaServersReport,
} from "@t3tools/contracts/solvaServers";
import {
  SolvaUsageError,
  type SolvaUsageProvider,
  type SolvaUsageReport,
} from "@t3tools/contracts/solvaUsage";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { SolvaServersWindow, type SolvaServersReads } from "./SolvaServersPage";

const READ_AT = "2026-03-10T21:12:00.000Z";
const NOT_READ = { data: null, failed: false };

const server = (name: string, values: Partial<SolvaServer> = {}): SolvaServer => ({
  id: name,
  host: "railway",
  name,
  place: "Acme/production",
  region: "Netherlands",
  group: "Shop",
  role: null,
  runs: true,
  takesCalls: false,
  state: "running",
  stateDetail: null,
  since: "2026-03-10T09:00:00.000Z",
  deliveryFailed: false,
  cores: null,
  memoryGb: null,
  cpu: 0.2,
  memory: 0.5,
  cpuDay: Array.from({ length: 48 }, () => 0.2),
  version: null,
  engine: null,
  storage: null,
  cost: { usd: 0.4, estimated: false },
  ...values,
});

const makeReport = (railway: Partial<SolvaHostReading> = {}): SolvaServersReport => ({
  hosts: [
    { host: "azure", readAt: READ_AT, failure: null },
    { host: "railway", readAt: READ_AT, failure: null, ...railway },
  ],
  groups: [
    { name: "Voice", collapsed: false },
    { name: "Shop", collapsed: false },
  ],
  servers: [
    server("voice-1", {
      host: "azure",
      group: "Voice",
      role: "Voice agent",
      takesCalls: true,
      calls: 2,
      cores: 8,
      memoryGb: 32,
      cpu: 6.8,
      memory: 16,
      cost: { usd: 1.2, estimated: true },
    }),
    server("shop-api", { version: { commit: "abc1234def", deliveredAt: null } }),
    server("shop-db", {
      engine: "PostgreSQL 17",
      storage: { usedGb: 85, totalGb: 100, backups: { count: 0, lastAt: null } },
    }),
    server("stray-1", { group: null, state: "down", stateDetail: "Exited with code 1" }),
  ],
  spending: null,
  activeCalls: 2,
});

const DAYS = Array.from({ length: 30 }, (_, index) =>
  new Date(Date.UTC(2026, 1, 9 + index)).toISOString().slice(0, 10),
);

const provider = (
  name: string,
  dailyUsd: number,
  balance: Partial<NonNullable<SolvaUsageProvider["balance"]>> | null,
  values: Partial<SolvaUsageProvider> = {},
): SolvaUsageProvider => ({
  id: name.toLowerCase(),
  name,
  readAt: READ_AT,
  failed: false,
  balance:
    balance === null
      ? null
      : {
          amount: 100,
          unit: "usd",
          computed: false,
          perDay: 1,
          taxRate: 0,
          endsOn: null,
          ...balance,
        },
  cost: { currency: "usd", paidBy: "balance", daily: DAYS.map(() => dailyUsd) },
  usage: { unit: "hours", daily: DAYS.map(() => 2), events: [] },
  ...values,
});

const USAGE: SolvaUsageReport = {
  version: 1,
  readAt: READ_AT,
  days: DAYS,
  providers: [
    provider("OpenAI", 1, null),
    provider(
      "Deepgram",
      0.5,
      { amount: 180 },
      { failed: true, readAt: "2026-03-08T08:00:00.000Z" },
    ),
    provider("Twilio", 0.25, { amount: 20, perDay: 0.5 }),
  ],
};

const COSTS: SolvaServerCosts = {
  hosts: [{ host: "railway", readAt: READ_AT, failure: null }],
  days: DAYS.slice(-7),
  rows: [
    {
      serverId: "shop-api",
      host: "railway",
      name: "shop-api",
      dailyUsd: DAYS.slice(-7).map(() => 2),
      estimated: false,
    },
  ],
  azureCreditsUsd: null,
  azureModelsDailyUsd: null,
};

const show = (report: SolvaServersReport, reads: Partial<SolvaServersReads> = {}) => (
  <SolvaServersWindow
    reads={{
      report: { data: report, failed: false },
      detail: NOT_READ,
      costs: NOT_READ,
      activity: NOT_READ,
      usage: { data: USAGE, failure: null },
      ...reads,
    }}
    onRefresh={async () => {}}
  />
);

const rowNames = (table: string) =>
  page
    .getByRole("table", { name: table })
    .getByRole("rowheader")
    .elements()
    .map((cell) => cell.querySelector("button")?.textContent);

const openTab = (name: string) =>
  page.getByRole("group", { name: "View" }).getByRole("button", { name }).click();

it("lists the servers by group, opens one from anywhere on its row, and comes back", async () => {
  await using screen = await render(
    show(makeReport(), {
      detail: {
        data: {
          cpu: { startAt: "2026-03-09T21:00:00.000Z", stepSeconds: 1800, values: [1, null, 4] },
          memory: null,
          storage: null,
          http: null,
          monthUsd: 300,
        },
        failed: false,
      },
      activity: {
        data: {
          hosts: [],
          events: ["voice-1", "shop-api"].map((name): SolvaServerEvent => ({
            at: READ_AT,
            kind: "delivered",
            host: "azure",
            serverId: name,
            server: name,
            commit: name === "voice-1" ? "1111111aaa" : "2222222bbb",
            detail: null,
            endedAt: null,
          })),
        },
        failed: false,
      },
    }),
    { router: "/solva-server" },
  );
  await expect.element(page.getByText("1 server down")).toBeVisible();
  expect(rowNames("Shop")).toEqual(["shop-api", "shop-db"]);
  expect(rowNames("Other servers")).toEqual(["stray-1"]);
  const voice = page.getByRole("table", { name: "Voice" }).getByRole("row", { name: /voice-1/ });
  await expect.element(voice).toMatchTextContent(/2 calls.*Voice agent.*Busy.*85%/);

  await voice.getByText(/1\.20/).click();
  expect(screen.router!.state.location.search).toEqual({ server: "voice-1" });
  await expect.element(page.getByRole("heading", { name: "voice-1" })).toBeVisible();
  await expect.element(page.getByRole("img", { name: "Processor, 24 hours" })).toBeVisible();
  // Its own events only.
  await expect.element(page.getByText("Version 1111111 in service")).toBeVisible();
  await expect.element(page.getByText("Version 2222222 in service")).not.toBeInTheDocument();

  screen.router!.history.back();
  await expect.element(page.getByText("1 server down")).toBeVisible();
});

it("keeps the last figures of a host that does not answer, and says so", async () => {
  await using _screen = await render(show(makeReport({ failure: "unreachable" })), {
    router: "/solva-server",
  });
  await expect.element(page.getByText(/^Railway has not answered since/)).toBeVisible();
  // What Railway last said of stray-1 is not an outage seen now.
  await expect.element(page.getByText("No outage on Azure")).toBeVisible();
  const row = page.getByRole("row", { name: /shop-api/ });
  await expect.element(row).toMatchTextContent(/Not read.*abc1234/);
});

it("shows a machine whose disk is almost full, and what else Azure holds", async () => {
  const report = makeReport();
  await using _screen = await render(
    show({
      ...report,
      servers: [
        ...report.servers,
        server("bench", {
          host: "azure",
          group: null,
          disks: [
            { name: "/", usedGb: 6, totalGb: 60 },
            { name: "/data", usedGb: 250, totalGb: 256 },
          ],
        }),
      ],
      others: [
        {
          id: "vault",
          name: "shop-secrets",
          type: "microsoft.keyvault/vaults",
          place: "shop",
          region: "northeurope",
        },
      ],
    }),
    { router: "/solva-server" },
  );
  await expect.element(page.getByText(/The disk of bench is almost full/)).toBeVisible();
  await expect
    .element(page.getByRole("table", { name: "Other servers" }).getByRole("row", { name: /bench/ }))
    .toMatchTextContent(/Disk almost full.*98% of 256 GB/);
  await page.getByRole("button", { name: "Also on Azure" }).click();
  await expect
    .element(page.getByRole("row", { name: /shop-secrets/ }))
    .toMatchTextContent(/Secrets vault/);

  await openTab("Storage");
  expect(rowNames("Server disks")).toEqual(["bench", "bench"]);
  await expect
    .element(page.getByRole("table", { name: "Server disks" }).getByRole("row").nth(1))
    .toMatchTextContent(/\/data.*250 GB of 256 GB.*98%/);
  expect(rowNames("Databases")).toEqual(["shop-db"]);
});

it("shows how full each database is, and that one has no backup", async () => {
  await using screen = await render(show(makeReport()), { router: "/solva-server" });
  await openTab("Storage");
  expect(screen.router!.state.location.search).toEqual({ view: "databases" });
  expect(rowNames("Databases")).toEqual(["shop-db"]);
  const row = page.getByRole("row", { name: /shop-db/ });
  await expect.element(row).toMatchTextContent(/85 GB of 100 GB.*85%.*None/);
});

it("puts the first provider to run out on top, and opens its curve", async () => {
  await using screen = await render(show(makeReport()), { router: "/solva-server" });
  await expect.element(page.getByText("First to run out")).toBeVisible();
  await page.getByRole("button", { name: "Twilio" }).click();
  expect(screen.router!.state.location.search).toEqual({ view: "providers" });
  await expect.element(page.getByText("Twilio runs out in 40 days")).toBeVisible();
  expect(rowNames("Providers")).toEqual(["Twilio", "Deepgram", "OpenAI"]);
  await expect.element(page.getByRole("img", { name: "Usage per day" })).toBeVisible();
  // A failed read keeps the last figures, with their date.
  await expect
    .element(page.getByRole("row", { name: /Deepgram/ }))
    .toMatchTextContent(/180\.00.*Not read since Mar 8/);
});

it("adds the servers and the providers up in one cost", async () => {
  await using _screen = await render(
    show(makeReport(), { costs: { data: COSTS, failed: false } }),
    {
      router: "/solva-server?view=costs",
    },
  );
  // Seven days of shop-api at 2, OpenAI at 1, Deepgram at 0.50 and Twilio at 0.25.
  await expect.element(page.getByText("$26.25")).toBeVisible();
  expect(rowNames("Highest cost first")).toEqual(["shop-api", "OpenAI", "Deepgram", "Twilio"]);
  await expect.element(page.getByText(/may be too low: Deepgram/)).toBeVisible();

  const credits = page.getByRole("button", { name: "Credits and grants" });
  await credits.click();
  await openTab("Servers");
  await openTab("Costs");
  await expect.element(credits).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Your money" }).click();

  // Not the first of the list, which opens by itself.
  await page.getByRole("button", { name: "OpenAI" }).click();
  await expect
    .element(page.getByRole("button", { name: "OpenAI" }))
    .toHaveAttribute("aria-expanded", "true");
});

it("sends a refused Solva link to Settings, and keeps the servers", async () => {
  const usage = { data: null, failure: new SolvaUsageError({ reason: "tokenRefused" }) };
  await using screen = await render(show(makeReport(), { usage }), { router: "/solva-server" });
  await expect.element(page.getByText("1 server down")).toBeVisible();
  await openTab("Providers");
  await expect.element(page.getByText("Solva refused the link")).toBeVisible();
  await page.getByRole("button", { name: "Open Settings" }).click();
  expect(screen.router!.state.location.href).toBe("/settings/providers#solva-usage");
});
