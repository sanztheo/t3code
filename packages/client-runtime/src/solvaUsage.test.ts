import type { SolvaUsageBalance, SolvaUsageProvider } from "@t3tools/contracts/solvaUsage";
import { expect, it } from "vite-plus/test";

import {
  formatSolvaActivity,
  formatSolvaCount,
  formatSolvaMoney,
  solvaActivityCards,
  solvaBalanceCards,
  solvaCost,
  solvaCostBins,
  solvaRunway,
} from "./solvaUsage.ts";

const TODAY = "2026-12-22";
const DAYS = Array.from({ length: 30 }, (_, index) =>
  index < 8 ? `2026-11-${23 + index}` : `2026-12-${String(index - 7).padStart(2, "0")}`,
);
const flat = (value: number) => DAYS.map(() => value);

const balance = (input: Partial<SolvaUsageBalance>): SolvaUsageBalance => ({
  amount: 100,
  unit: "usd",
  computed: false,
  perDay: 1,
  taxRate: 0,
  endsOn: null,
  ...input,
});
const provider = (id: string, input: Partial<SolvaUsageProvider> = {}): SolvaUsageProvider => ({
  id,
  name: id,
  readAt: null,
  failed: false,
  balance: null,
  cost: null,
  usage: null,
  ...input,
});
const cost = (
  currency: "usd" | "chf",
  daily: readonly number[],
  paidBy: "balance" | "grant" = "balance",
) => ({ currency, paidBy, daily });

it.each([
  { amount: 20.9, perDay: 1, daysLeft: 20, level: "low", end: "2027-01-11", expires: false },
  { amount: 21, perDay: 1, daysLeft: 21, level: "soon", end: "2027-01-12", expires: false },
  { amount: 45, perDay: 1, daysLeft: 45, level: "ok", end: "2027-02-05", expires: false },
  // A grant that expires before it is spent ends on its own date.
  {
    amount: 1000,
    perDay: 1,
    endsOn: "2027-05-01",
    daysLeft: 130,
    level: "ok",
    end: "2027-05-01",
    expires: true,
  },
  { amount: -3, perDay: 1, daysLeft: 0, level: "low", end: TODAY, expires: false },
  // An empty balance is empty even when nothing was spent lately.
  { amount: 0, perDay: 0, daysLeft: 0, level: "low", end: TODAY, expires: false },
  { amount: 1000, perDay: 1, daysLeft: 1000, level: "ok", end: undefined, expires: undefined },
  { amount: 5, perDay: 0, daysLeft: null, level: "ok", end: undefined, expires: undefined },
])("counts $daysLeft days left for $amount at $perDay a day", (row) => {
  const runway = solvaRunway(
    balance({ amount: row.amount, perDay: row.perDay, endsOn: row.endsOn ?? null }),
    TODAY,
  );
  expect(runway).toMatchObject({ daysLeft: row.daysLeft, level: row.level });
  expect(runway.end?.day).toBe(row.end);
  expect(runway.end?.expires).toBe(row.expires);
});

it("puts the unread first, then the first to run out, and providers without a balance last", () => {
  const cards = solvaBalanceCards(
    [
      provider("no-balance", { cost: cost("usd", flat(1)) }),
      provider("idle", { balance: balance({ perDay: 0 }) }),
      provider("late", { balance: balance({ amount: 60 }) }),
      // Its last reading still counts after a failed one.
      provider("early", { failed: true, balance: balance({ amount: 10 }) }),
      provider("unread", { failed: true }),
      provider("nothing-to-show"),
    ],
    TODAY,
  );
  expect(cards.map((card) => card.provider.id)).toEqual([
    "unread",
    "early",
    "late",
    "idle",
    "no-balance",
  ]);
});

const report = {
  days: DAYS,
  providers: [
    provider("small", { cost: cost("usd", flat(1)) }),
    provider("big", {
      cost: cost(
        "usd",
        DAYS.map((_, index) => (index === 29 ? 60 : 1)),
      ),
    }),
    provider("swiss", { cost: cost("chf", flat(1000)) }),
    provider("grant", { cost: cost("usd", flat(500), "grant") }),
  ],
};

it("adds dollars only, and keeps grants out of what the prepaid balances paid", () => {
  const prepaid = solvaCost(report, "balance", 7);
  expect(prepaid).toMatchObject({
    total: 73,
    highestDay: { day: TODAY, value: 61 },
    last7Days: 73,
    previous7Days: 14,
  });
  expect(prepaid.dollars.map((row) => [row.provider.id, row.total])).toEqual([
    ["big", 66],
    ["small", 7],
  ]);
  expect(prepaid.francs.map((row) => [row.provider.id, row.total, row.share])).toEqual([
    ["swiss", 7000, null],
  ]);
  expect(solvaCost(report, "grant", 30).total).toBe(15_000);
});

it("cuts the period into weeks that start on Monday", () => {
  const { dollars } = solvaCost(report, "balance", 30);
  const weeks = solvaCostBins(DAYS, dollars, 30, "week");
  expect(weeks.map((week) => `${week.from} ${week.to} ${week.total}`)).toEqual([
    "2026-12-21 2026-12-22 63",
    "2026-12-14 2026-12-20 14",
    "2026-12-07 2026-12-13 14",
    "2026-11-30 2026-12-06 14",
    "2026-11-23 2026-11-29 14",
  ]);
  expect(solvaCostBins(DAYS, dollars, 7, "week").at(-1)).toMatchObject({
    from: "2026-12-16",
    to: "2026-12-20",
  });
  expect(solvaCostBins(DAYS, dollars, 7, "day")).toHaveLength(7);
});

it("groups usage by unit, the busiest first", () => {
  const usage = (unit: "tokens" | "hours" | "minutes" | "credits", value: number) => ({
    usage: {
      unit,
      daily: flat(value),
      events: [{ unit: "requests" as const, daily: flat(2) }],
    },
  });
  const cards = solvaActivityCards(
    [
      provider("credits", usage("credits", 900)),
      provider("quiet", usage("tokens", 1)),
      provider("unread", { failed: true }),
      provider("busy", usage("tokens", 5)),
      provider("audio", usage("hours", 9)),
    ],
    7,
  );
  expect(cards.map((card) => card.provider.id)).toEqual([
    "busy",
    "quiet",
    "audio",
    "credits",
    "unread",
  ]);
  expect(cards[0]).toMatchObject({
    total: 35,
    peak: 5,
    events: [{ unit: "requests", total: 14 }],
  });
});

it("prints amounts without hiding a small one or a large one's unit", () => {
  expect(formatSolvaMoney(0.001, "usd", "en")).toBe("<$0.01");
  expect(formatSolvaMoney(0, "usd", "en")).toBe("$0.00");
  expect(formatSolvaMoney(1.236, "chf", "en")).toBe("CHF\u00a01.24");
  expect(
    [1234, 12_300, 999_990, 45_600_000, 7_890_000_000].map((n) => formatSolvaCount(n, "en")),
  ).toEqual(["1,234", "12.3K", "1.0M", "45.6M", "7.89B"]);
  expect(formatSolvaActivity(12.54, "hours", "en")).toBe("12.5\u00a0h");
  expect(formatSolvaActivity(0.5, "hours", "en")).toBe("30\u00a0min");
  expect(formatSolvaActivity(90, "minutes", "en")).toBe("90\u00a0min");
});
