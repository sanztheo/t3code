import { SolvaUsageError, SolvaUsageReport } from "@t3tools/contracts/solvaUsage";
import * as Schema from "effect/Schema";
import type { ComponentProps } from "react";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { SolvaUsageWindow } from "./SolvaUsagePage";

// Invented figures: four active days in five.
const PATTERN = [0, 0.6, 0.8, 0, 0.7, 0.4, 0, 0.8, 0.5, 0, 0.4, 0.6, 0, 0.5, 0.7];
const daily = (scale: number) => [...PATTERN, ...PATTERN].map((value) => value * scale);
const READ_AT = "2026-12-22T21:00:00.000Z";
const read = { readAt: READ_AT, failed: false };
const balance = { unit: "usd", computed: false, taxRate: 0, endsOn: null };

const DEEPGRAM = {
  id: "deepgram",
  name: "Deepgram",
  ...read,
  balance: { ...balance, amount: 180, perDay: 0.2 },
  cost: { currency: "usd", paidBy: "balance", daily: daily(0.2) },
  usage: { unit: "hours", daily: daily(0.4), events: [{ unit: "requests", daily: daily(30) }] },
};

const AZURE = {
  id: "azure",
  name: "Azure",
  ...read,
  balance: { ...balance, amount: 5000, perDay: 10, endsOn: "2028-06-30" },
  cost: { currency: "usd", paidBy: "grant", daily: daily(22.5) },
  usage: { unit: "tokens", daily: daily(5_000_000), events: [] },
};

const decodeReport = Schema.decodeUnknownSync(SolvaUsageReport);

const makeReport = (deepgram: object = DEEPGRAM, azure: object = AZURE) =>
  decodeReport({
    version: 1,
    readAt: READ_AT,
    days: PATTERN.concat(PATTERN).map((_, index) =>
      new Date(Date.UTC(2026, 10, 23 + index)).toISOString().slice(0, 10),
    ),
    providers: [
      {
        id: "openai",
        name: "OpenAI",
        ...read,
        balance: null,
        cost: { currency: "usd", paidBy: "balance", daily: daily(2.5) },
        usage: {
          unit: "tokens",
          daily: daily(225_000),
          events: [{ unit: "requests", daily: daily(200) }],
        },
      },
      azure,
      deepgram,
      {
        id: "soniox",
        name: "Soniox",
        ...read,
        balance: { ...balance, amount: 5, perDay: 0.05 },
        cost: { currency: "usd", paidBy: "balance", daily: daily(0.125) },
        usage: { unit: "hours", daily: daily(1), events: [{ unit: "requests", daily: daily(30) }] },
      },
      {
        id: "elevenlabs",
        name: "ElevenLabs",
        ...read,
        balance: {
          ...balance,
          amount: 1_000_000,
          unit: "credits",
          perDay: 900,
          endsOn: "2027-05-01",
        },
        cost: { currency: "usd", paidBy: "grant", daily: daily(0.75) },
        usage: { unit: "credits", daily: daily(2000), events: [] },
      },
      {
        id: "suisse",
        name: "Suisse Speech",
        ...read,
        balance: { ...balance, amount: 1000, unit: "credits", computed: true, perDay: 20 },
        cost: { currency: "chf", paidBy: "balance", daily: daily(0.5) },
        usage: {
          unit: "hours",
          daily: daily(0.75),
          events: [{ unit: "requests", daily: daily(22) }],
        },
      },
      {
        id: "twilio",
        name: "Twilio",
        ...read,
        balance: { ...balance, amount: 20, perDay: 0.5, taxRate: 0.2 },
        cost: { currency: "usd", paidBy: "balance", daily: daily(1) },
        usage: {
          unit: "minutes",
          daily: daily(12.5),
          events: [
            { unit: "calls", daily: daily(5) },
            { unit: "sms", daily: daily(7) },
          ],
        },
      },
    ],
  });

const cardNames = () =>
  page
    .getByRole("dialog")
    .getByRole("heading", { level: 3 })
    .elements()
    .map((heading) => heading.lastElementChild?.textContent);

const windowViewport = () => {
  const viewport = page
    .getByRole("dialog")
    .element()
    .querySelector<HTMLElement>("[data-slot=scroll-area-viewport]");
  if (viewport === null) throw new Error("The window has no scroll area.");
  return viewport;
};

const openTab = (name: string) =>
  page.getByRole("group", { name: "View" }).getByRole("button", { name, exact: true }).click();

const resizeWindow = async (width: number, height: number): Promise<AsyncDisposable> => {
  const { innerWidth, innerHeight } = window;
  await page.viewport(width, height);
  return { [Symbol.asyncDispose]: () => page.viewport(innerWidth, innerHeight) };
};

const shown = (
  report: SolvaUsageReport,
  refreshed: ComponentProps<typeof SolvaUsageWindow>["read"] = { report, failure: null },
) => <SolvaUsageWindow read={{ report, failure: null }} onRefresh={async () => refreshed} />;

it("shows every tab whole at 1280 by 720, the first provider to run out first", async () => {
  await using _viewport = await resizeWindow(1280, 720);
  await using _screen = await render(shown(makeReport()));
  const fits = () => {
    const viewport = windowViewport();
    expect(viewport.scrollHeight).toBeLessThanOrEqual(viewport.clientHeight);
    expect(viewport.scrollWidth).toBeLessThanOrEqual(viewport.clientWidth);
  };

  await expect.element(page.getByText("40 days left")).toBeVisible();
  expect(cardNames()).toEqual([
    "Twilio",
    "Suisse Speech",
    "Soniox",
    "ElevenLabs",
    "Azure",
    "Deepgram",
    "OpenAI",
  ]);
  fits();

  await openTab("Usage");
  await expect.element(page.getByText("Usage by provider")).toBeVisible();
  expect(cardNames()).toHaveLength(7);
  fits();

  await openTab("Cost");
  await expect.element(page.getByText("In francs, not in the total")).toBeVisible();
  // Twilio 12, OpenAI 30, Soniox 1.50 and Deepgram 2.40: neither the francs nor the grants.
  await expect.element(page.getByText("$45.90")).toBeVisible();
  fits();

  await page.getByRole("button", { name: "Day", exact: true }).click();
  const days = page.getByRole("table");
  await expect.element(days.getByRole("rowheader", { name: "Nov 23" })).toBeInTheDocument();
  fits();
  const box = days.element().parentElement!;
  expect(box.scrollHeight).toBeGreaterThan(box.clientHeight);
});

it("keeps a failed provider's last figures with their date, and says when it has none", async () => {
  const failed = { ...DEEPGRAM, failed: true, readAt: "2026-12-20T08:00:00.000Z" };
  await using screen = await render(shown(makeReport(failed)));
  const card = page.getByRole("region", { name: "Deepgram" });
  await expect.element(card.getByText("$180.00")).toBeVisible();
  await expect.element(card.getByText("Not read since Dec 20")).toBeVisible();

  const unread = { failed: true, readAt: null, balance: null, cost: null, usage: null };
  await screen.rerender(shown(makeReport(DEEPGRAM, { ...AZURE, ...unread })));
  const azure = page.getByRole("region", { name: "Azure" });
  await expect.element(azure.getByText("Unknown")).toBeVisible();
  await expect.element(azure.getByText("Read failed")).toBeVisible();
  expect(cardNames()[0]).toBe("Azure");
  await openTab("Usage");
  await expect.element(azure.getByText("Read failed")).toBeVisible();
  // The others keep their totals, and the page says whose cost is missing.
  await openTab("Cost");
  await expect.element(page.getByText("$45.90")).toBeVisible();
  await expect.element(page.getByText(/may be too low: Azure/)).toBeVisible();
});

it("sends a refused link to Settings, and keeps the figures when a refresh fails", async () => {
  const refused = { report: null, failure: new SolvaUsageError({ reason: "tokenRefused" }) };
  await using screen = await render(
    <SolvaUsageWindow read={refused} onRefresh={async () => refused} />,
  );
  await expect.element(page.getByText("Solva refused the link")).toBeVisible();
  await page.getByRole("button", { name: "Open Settings" }).click();
  expect(screen.router!.state.location.href).toBe("/settings/providers#solva-usage");

  await screen.rerender(
    shown(makeReport(), {
      report: null,
      failure: new SolvaUsageError({ reason: "unreachable", status: 503 }),
    }),
  );
  await page.getByRole("button", { name: "Refresh usage" }).click();
  await expect
    .element(page.getByRole("status"))
    .toHaveTextContent(
      "Solva could not be reached. It answered with HTTP 503. Try again in a moment.",
    );
  await expect.element(page.getByText("40 days left")).toBeVisible();
});
