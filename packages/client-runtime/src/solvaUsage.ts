import type {
  SolvaUsageActivity,
  SolvaUsageBalance,
  SolvaUsageProvider,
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

export interface SolvaProviderRow {
  readonly provider: SolvaUsageProvider;
  /** Null for a provider whose balance is not known. */
  readonly runway: SolvaRunway | null;
  readonly usage: {
    readonly unit: SolvaUsageActivity["unit"];
    readonly daily: readonly number[];
    readonly total: number;
    readonly peak: number;
    readonly events: readonly {
      readonly unit: SolvaUsageActivity["events"][number]["unit"];
      readonly total: number;
    }[];
  } | null;
}

/** The first to run out comes first, after those nobody could read and before those with no balance. */
export function solvaProviderRows(
  providers: readonly SolvaUsageProvider[],
  today: string,
): readonly SolvaProviderRow[] {
  const order = ({ provider, runway }: SolvaProviderRow) => {
    if (runway !== null) return runway.daysLeft ?? Number.MAX_SAFE_INTEGER;
    return provider.cost === null && provider.usage === null ? -1 : Number.MAX_VALUE;
  };
  const rows = providers
    .filter(
      ({ failed, balance, cost, usage }) =>
        failed || balance !== null || cost !== null || usage !== null,
    )
    .map((provider): SolvaProviderRow => {
      const { balance, usage } = provider;
      return {
        provider,
        runway: balance === null ? null : solvaRunway(balance, today),
        usage:
          usage === null
            ? null
            : {
                unit: usage.unit,
                daily: usage.daily,
                total: sumLastDays(usage.daily),
                peak: Math.max(0, ...usage.daily),
                events: usage.events.map(({ unit, daily }) => ({
                  unit,
                  total: sumLastDays(daily),
                })),
              },
      };
    });
  return rows.sort((left, right) => order(left) - order(right));
}

/** The provider whose balance ends first; null when none is known to end. */
export function solvaFirstToRunOut(rows: readonly SolvaProviderRow[]) {
  for (const { provider, runway } of rows) {
    if (provider.balance !== null && runway !== null && runway.daysLeft !== null) {
      return { provider, balance: provider.balance, runway };
    }
  }
  return null;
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
