import * as Schema from "effect/Schema";

/** Days in every `daily` list: one value per UTC day, oldest first, the last one today. */
export const SOLVA_USAGE_DAYS = 30;

const Day = Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/));
const Daily = Schema.Array(Schema.Finite).check(
  Schema.isMinLength(SOLVA_USAGE_DAYS),
  Schema.isMaxLength(SOLVA_USAGE_DAYS),
);

const SolvaUsageBalance = Schema.Struct({
  amount: Schema.Finite,
  unit: Schema.Literals(["usd", "credits"]),
  /** Worked out by Solva rather than read from the provider. */
  computed: Schema.Boolean,
  /** Spent per day in the balance's unit, tax included; 0 when nothing is. */
  perDay: Schema.Finite,
  /** Share of tax already inside `perDay`. */
  taxRate: Schema.Finite,
  /** The day a credit or grant expires. */
  endsOn: Schema.NullOr(Day),
});
export type SolvaUsageBalance = typeof SolvaUsageBalance.Type;

const SolvaUsageCost = Schema.Struct({
  currency: Schema.Literals(["usd", "chf"]),
  paidBy: Schema.Literals(["balance", "grant"]),
  daily: Daily,
});

const SolvaUsageActivity = Schema.Struct({
  unit: Schema.Literals(["tokens", "hours", "minutes", "credits"]),
  daily: Daily,
  events: Schema.Array(
    Schema.Struct({ unit: Schema.Literals(["requests", "calls", "sms"]), daily: Daily }),
  ),
});
export type SolvaUsageActivity = typeof SolvaUsageActivity.Type;

export const SolvaUsageProvider = Schema.Struct({
  /** Free text, so Solva can add a provider without a new version of T3 Code. */
  id: Schema.String,
  name: Schema.String,
  /** The last successful read; null when there was none. */
  readAt: Schema.NullOr(Schema.String),
  /** The last read failed, so the figures date from `readAt`. */
  failed: Schema.Boolean,
  balance: Schema.NullOr(SolvaUsageBalance),
  cost: Schema.NullOr(SolvaUsageCost),
  usage: Schema.NullOr(SolvaUsageActivity),
});
export type SolvaUsageProvider = typeof SolvaUsageProvider.Type;

export const SolvaUsageReport = Schema.Struct({
  version: Schema.Literal(1),
  readAt: Schema.String,
  days: Schema.Array(Day).check(
    Schema.isMinLength(SOLVA_USAGE_DAYS),
    Schema.isMaxLength(SOLVA_USAGE_DAYS),
  ),
  providers: Schema.Array(SolvaUsageProvider),
});
export type SolvaUsageReport = typeof SolvaUsageReport.Type;

export const SolvaUsageReadInput = Schema.Struct({
  /** Ask Solva for figures newer than the ones it keeps. */
  fresh: Schema.optionalKey(Schema.Boolean),
});
export type SolvaUsageReadInput = typeof SolvaUsageReadInput.Type;

export class SolvaUsageError extends Schema.TaggedError<SolvaUsageError>()("SolvaUsageError", {
  reason: Schema.Literals([
    "linkMissing",
    "linkInvalid",
    "tokenRefused",
    "unreachable",
    "unreadable",
  ]),
  /** The HTTP status Solva answered with, when it answered with one. */
  status: Schema.optionalKey(Schema.Int),
}) {
  override get message(): string {
    return `Could not read Solva usage (${this.reason}${this.status === undefined ? "" : `, HTTP ${this.status}`}).`;
  }
}

const LOCAL_HOSTS: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * The route and token of a `https://host/path#token` link, or null when it is not one. The
 * fragment never goes in a URL. Plain HTTP would show the token, so only this machine may use it.
 */
export function parseSolvaUsageLink(
  link: string,
): { readonly url: string; readonly token: string } | null {
  // React Native's URL has no `canParse`.
  try {
    const url = new URL(link.trim());
    const token = url.hash.slice(1);
    const secure =
      url.protocol === "https:" || (url.protocol === "http:" && LOCAL_HOSTS.has(url.hostname));
    if (!secure || url.username !== "" || url.password !== "" || token === "") return null;
    url.hash = "";
    return { url: url.href, token };
  } catch {
    return null;
  }
}
