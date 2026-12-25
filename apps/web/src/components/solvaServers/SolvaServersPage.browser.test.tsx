import type {
  SolvaHostReading,
  SolvaServer,
  SolvaServerEvent,
  SolvaServersReport,
} from "@t3tools/contracts/solvaServers";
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

const show = (report: SolvaServersReport, reads: Partial<SolvaServersReads> = {}) => (
  <SolvaServersWindow
    reads={{
      report: { data: report, failed: false },
      detail: NOT_READ,
      costs: NOT_READ,
      activity: NOT_READ,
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

it("shows how full each database is, and that one has no backup", async () => {
  await using screen = await render(show(makeReport()), { router: "/solva-server" });
  await page
    .getByRole("group", { name: "View" })
    .getByRole("button", { name: "Databases" })
    .click();
  expect(screen.router!.state.location.search).toEqual({ view: "databases" });
  expect(rowNames("Databases")).toEqual(["shop-db"]);
  const row = page.getByRole("row", { name: /shop-db/ });
  await expect.element(row).toMatchTextContent(/85 GB of 100 GB.*85%.*None/);
});
