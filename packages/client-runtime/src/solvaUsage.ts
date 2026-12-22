import type {
  SolvaUsageBalance,
  SolvaUsageProvider,
  SolvaUsageReport,
} from "@t3tools/contracts/solvaUsage";

const DAY_MS = 86_400_000;
const FULL_BAR_DAYS = 90;
const LOW_DAYS = 21;
const SOON_DAYS = 45;
const YEAR_DAYS = 365;

const dayMs = (day: string) => Date.parse(`${day}T00:00:00Z`);

const addDays = (day: string, count: number) =>
  // oxlint-disable-next-line effecttsgo/global-date -- plain calendar arithmetic on a given UTC day
  new Date(dayMs(day) + count * DAY_MS).toISOString().slice(0, 10);

export function sumLastDays(daily: readonly number[], days = daily.length): number {
  return daily.slice(-days).reduce((total, value) => total + value, 0);
}

export interface SolvaRunway {
  /** Whole days before the balance runs out or expires; null when nothing is being used. */
  readonly daysLeft: number | null;
  /** The day it ends, or null when that is too far off to name. */
  readonly end: { readonly day: string; readonly expires: boolean } | null;
  readonly level: "low" | "soon" | "ok";
  /** 0 to 1, full at 90 days. */
  readonly fill: number;
}

export function solvaRunway(balance: SolvaUsageBalance, today: string): SolvaRunway {
  const spendable =
    balance.amount <= 0 ? 0 : balance.perDay > 0 ? balance.amount / balance.perDay : Infinity;
  const expiry =
    balance.endsOn === null
      ? Infinity
      : Math.max(0, (dayMs(balance.endsOn) - dayMs(today)) / DAY_MS);
  const daysLeft = Math.floor(Math.min(spendable, expiry));
  if (!Number.isFinite(daysLeft)) return { daysLeft: null, end: null, level: "ok", fill: 1 };
  const expires = balance.endsOn !== null && (expiry <= spendable || daysLeft > YEAR_DAYS);
  return {
    daysLeft,
    end:
      expires && balance.endsOn !== null
        ? { day: balance.endsOn, expires }
        : daysLeft <= YEAR_DAYS
          ? { day: addDays(today, daysLeft), expires: false }
          : null,
    level: daysLeft < LOW_DAYS ? "low" : daysLeft < SOON_DAYS ? "soon" : "ok",
    fill: Math.min(1, daysLeft / FULL_BAR_DAYS),
  };
}

export type SolvaBalanceCard = { readonly provider: SolvaUsageProvider } & (
  | { readonly kind: "unknown" }
  | {
      readonly kind: "balance";
      readonly balance: SolvaUsageBalance;
      readonly runway: SolvaRunway;
    }
  | { readonly kind: "spend"; readonly cost: NonNullable<SolvaUsageProvider["cost"]> }
);

/** The first to run out comes first, after those nobody could read and before those with no balance. */
export function solvaBalanceCards(
  providers: readonly SolvaUsageProvider[],
  today: string,
): readonly SolvaBalanceCard[] {
  const order = (card: SolvaBalanceCard) =>
    card.kind === "unknown"
      ? -1
      : card.kind === "spend"
        ? Number.MAX_VALUE
        : (card.runway.daysLeft ?? Number.MAX_SAFE_INTEGER);
  const cards = providers.flatMap((provider): readonly SolvaBalanceCard[] => {
    const { balance, cost } = provider;
    if (balance !== null) {
      return [{ kind: "balance", provider, balance, runway: solvaRunway(balance, today) }];
    }
    if (cost !== null) return [{ kind: "spend", provider, cost }];
    return provider.failed ? [{ kind: "unknown", provider }] : [];
  });
  return [...cards].sort((left, right) => order(left) - order(right));
}

export type SolvaCostScope = "balance" | "grant";

export interface SolvaCostRow {
  readonly provider: SolvaUsageProvider;
  /** All 30 days, whatever the period. */
  readonly daily: readonly number[];
  readonly total: number;
  readonly averageDay: number;
  /** Of the dollar total; null for francs, which are not in it. */
  readonly share: number | null;
}

export interface SolvaCost {
  readonly dollars: readonly SolvaCostRow[];
  readonly francs: readonly SolvaCostRow[];
  /** Dollars only. */
  readonly total: number;
  readonly averageDay: number;
  readonly highestDay: { readonly day: string; readonly value: number } | null;
  readonly last7Days: number;
  readonly previous7Days: number;
}

export function solvaCost(
  report: Pick<SolvaUsageReport, "days" | "providers">,
  scope: SolvaCostScope,
  period: number,
): SolvaCost {
  const rows = (currency: "usd" | "chf") => {
    const paid = report.providers.flatMap((provider) =>
      provider.cost?.currency === currency && provider.cost.paidBy === scope
        ? [
            {
              provider,
              daily: provider.cost.daily,
              total: sumLastDays(provider.cost.daily, period),
            },
          ]
        : [],
    );
    return [...paid].sort((left, right) => right.total - left.total);
  };
  const dollars = rows("usd");
  const total = dollars.reduce((sum, row) => sum + row.total, 0);
  const daily = report.days.map((_, day) =>
    dollars.reduce((sum, row) => sum + (row.daily[day] ?? 0), 0),
  );
  const shown = daily.slice(-period);
  const highest = Math.max(0, ...shown);
  return {
    dollars: dollars.map((row) => ({
      ...row,
      averageDay: row.total / period,
      share: total > 0 ? row.total / total : 0,
    })),
    francs: rows("chf").map((row) => ({ ...row, averageDay: row.total / period, share: null })),
    total,
    averageDay: total / period,
    highestDay:
      highest > 0
        ? { day: report.days.slice(-period)[shown.indexOf(highest)] ?? "", value: highest }
        : null,
    last7Days: sumLastDays(daily, 7),
    previous7Days: sumLastDays(daily.slice(0, -7), 7),
  };
}

export interface SolvaCostBin {
  readonly from: string;
  readonly to: string;
  /** One per row, in the rows' order. */
  readonly values: readonly number[];
  readonly total: number;
}

/** The period cut into days, or into weeks that start on Monday, newest first. */
export function solvaCostBins(
  days: readonly string[],
  rows: readonly SolvaCostRow[],
  period: number,
  by: "day" | "week",
): readonly SolvaCostBin[] {
  const bins: { first: number; last: number }[] = [];
  for (let index = Math.max(0, days.length - period); index < days.length; index += 1) {
    // Jan 1, 1970 was a Thursday, three days after a Monday.
    const monday = (dayMs(days[index] ?? "") / DAY_MS + 3) % 7 === 0;
    const current = bins.at(-1);
    if (by === "day" || current === undefined || monday) bins.push({ first: index, last: index });
    else current.last = index;
  }
  return [...bins].reverse().map(({ first, last }) => {
    const values = rows.map((row) => sumLastDays(row.daily.slice(first, last + 1)));
    return {
      from: days[first] ?? "",
      to: days[last] ?? "",
      values,
      total: sumLastDays(values),
    };
  });
}

export type SolvaActivityCard = { readonly provider: SolvaUsageProvider } & (
  | { readonly kind: "unknown" }
  | {
      readonly kind: "activity";
      readonly unit: NonNullable<SolvaUsageProvider["usage"]>["unit"];
      readonly daily: readonly number[];
      readonly total: number;
      readonly peak: number;
      readonly events: readonly {
        readonly unit: "requests" | "calls" | "sms";
        readonly total: number;
      }[];
    }
);

const UNIT_ORDER = ["tokens", "hours", "minutes", "credits"] as const;

/** Providers that count in the same unit sit together, the busiest first. */
export function solvaActivityCards(
  providers: readonly SolvaUsageProvider[],
  period: number,
): readonly SolvaActivityCard[] {
  const unitOrder = (card: SolvaActivityCard) =>
    card.kind === "unknown" ? UNIT_ORDER.length : UNIT_ORDER.indexOf(card.unit);
  const total = (card: SolvaActivityCard) => (card.kind === "unknown" ? 0 : card.total);
  const cards = providers.flatMap((provider): readonly SolvaActivityCard[] => {
    const { usage } = provider;
    if (usage === null) return provider.failed ? [{ kind: "unknown", provider }] : [];
    const daily = usage.daily.slice(-period);
    return [
      {
        kind: "activity",
        provider,
        unit: usage.unit,
        daily,
        total: sumLastDays(daily),
        peak: Math.max(0, ...daily),
        events: usage.events.map((event) => ({
          unit: event.unit,
          total: sumLastDays(event.daily, period),
        })),
      },
    ];
  });
  return [...cards].sort(
    (left, right) => unitOrder(left) - unitOrder(right) || total(right) - total(left),
  );
}

const numberLocale = (locale: string) => (locale === "en" ? "en-US" : locale);

export function formatSolvaMoney(value: number, currency: "usd" | "chf", locale: string): string {
  const format = (amount: number) =>
    new Intl.NumberFormat(numberLocale(locale), {
      style: "currency",
      currency: currency.toUpperCase(),
      // "$" in every language, not "$US": every dollar here is American.
      currencyDisplay: "narrowSymbol",
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(amount);
  // A cost too small to print is not zero.
  return value > 0 && value < 0.005 ? `<${format(0.01)}` : format(value);
}

/** 1,234 in full, then 12.3K, 45.6M and 7.89B. */
export function formatSolvaCount(value: number, locale: string): string {
  const format = (amount: number, digits: number) =>
    new Intl.NumberFormat(numberLocale(locale), {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }).format(amount);
  if (value >= 999_950_000) return `${format(value / 1e9, 2)}B`;
  if (value >= 999_950) return `${format(value / 1e6, 1)}M`;
  if (value >= 1e4) return `${format(value / 1e3, 1)}K`;
  return format(value, 0);
}

/** An amount of usage, with its symbol when it is a time: "12.5 h", "30 min", "45.6M". */
export function formatSolvaActivity(
  value: number,
  unit: NonNullable<SolvaUsageProvider["usage"]>["unit"],
  locale: string,
): string {
  if (unit === "hours" && value >= 1) {
    const hours = new Intl.NumberFormat(numberLocale(locale), {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    }).format(value);
    return `${hours}\u00a0h`;
  }
  if (unit === "hours") return `${formatSolvaCount(value * 60, locale)}\u00a0min`;
  if (unit === "minutes") return `${formatSolvaCount(value, locale)}\u00a0min`;
  return formatSolvaCount(value, locale);
}
