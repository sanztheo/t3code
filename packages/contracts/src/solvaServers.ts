import * as Schema from "effect/Schema";

/** Days in every `dailyUsd` list: one value per UTC day, oldest first, the last one today. */
export const SOLVA_SERVER_COST_DAYS = 7;
/** Half hours in `cpuDay`, oldest first, the last one under way. */
export const SOLVA_SERVER_CPU_POINTS = 48;
/** The most events one activity report holds. */
export const SOLVA_SERVER_EVENTS = 1000;

/** ISO 8601, UTC. */
const Instant = Schema.String;
const Day = Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/));
/** `null` is a gap: the server was off, or its host kept nothing. Never a zero. */
const Points = Schema.Array(Schema.NullOr(Schema.Finite)).check(Schema.isMaxLength(400));

export const SolvaHost = Schema.Literals(["azure", "railway"]);
export type SolvaHost = typeof SolvaHost.Type;

export const SolvaHostFailure = Schema.Literals([
  /** `az` or `railway` is not installed on this computer. */
  "cliMissing",
  /** It is installed but signed out, or its account may not read this. */
  "signedOut",
  "limited",
  "unreachable",
  "unreadable",
]);
export type SolvaHostFailure = typeof SolvaHostFailure.Type;

export const SolvaServerState = Schema.Literals([
  "running",
  /** A new version is being delivered. */
  "updating",
  "starting",
  "stopping",
  /** Off, and nothing says it should be on. */
  "asleep",
  /** Runs at set times, and waits for the next one. */
  "scheduled",
  "down",
  /** A state this version does not know; `stateDetail` has the host's word for it. */
  "unknown",
]);
export type SolvaServerState = typeof SolvaServerState.Type;

const SolvaStorage = Schema.Struct({
  usedGb: Schema.Finite,
  totalGb: Schema.Finite,
  /** Those the host itself keeps; null when they could not be read. */
  backups: Schema.NullOr(Schema.Struct({ count: Schema.Int, lastAt: Schema.NullOr(Instant) })),
});
export type SolvaStorage = typeof SolvaStorage.Type;

const SolvaDisk = Schema.Struct({
  /** Where the machine mounts it, or the host's name for it when the machine was not read. */
  name: Schema.String,
  /** Null when only its size is known. */
  usedGb: Schema.NullOr(Schema.Finite),
  totalGb: Schema.Finite,
});
export type SolvaDisk = typeof SolvaDisk.Type;

export const SolvaServer = Schema.Struct({
  /** Unique across hosts. */
  id: Schema.String,
  host: SolvaHost,
  name: Schema.String,
  /** The Azure resource group, or the Railway project and environment. */
  place: Schema.String,
  region: Schema.NullOr(Schema.String),
  /** One of the report's `groups`, or null when this computer's list does not name the server. */
  group: Schema.NullOr(Schema.String),
  /** What it is for, in the words of this computer's list. */
  role: Schema.NullOr(Schema.String),
  /** False for a disk that no server uses. */
  runs: Schema.Boolean,
  /** Phone calls can land on it. */
  takesCalls: Schema.Boolean,
  /** Phone calls under way on it; absent when nothing counts them. */
  calls: Schema.optionalKey(Schema.Int),
  state: SolvaServerState,
  /** Why it is down or unknown, in the host's words. */
  stateDetail: Schema.NullOr(Schema.String),
  /** When it entered this state; null when that is further back than the host tells. */
  since: Schema.NullOr(Instant),
  /** Its last delivery failed; the version before still runs. */
  deliveryFailed: Schema.Boolean,
  /** Its size; null on a host that bills what is used rather than a size. */
  cores: Schema.NullOr(Schema.Finite),
  memoryGb: Schema.NullOr(Schema.Finite),
  /** In use now, in cores and in gigabytes. */
  cpu: Schema.NullOr(Schema.Finite),
  memory: Schema.NullOr(Schema.Finite),
  /** Cores in use over the last 24 hours. */
  cpuDay: Points,
  version: Schema.NullOr(
    Schema.Struct({ commit: Schema.String, deliveredAt: Schema.NullOr(Instant) }),
  ),
  /** The database it runs, such as "PostgreSQL 17". */
  engine: Schema.NullOr(Schema.String),
  /** Null when it has no disk of its own, or when the host cannot say how full it is. */
  storage: Schema.NullOr(SolvaStorage),
  /** A machine's own disks; absent on a host that rents none. */
  disks: Schema.optionalKey(Schema.Array(SolvaDisk)),
  /** Over the last 24 hours. `estimated` is hours on at the public price, not a bill. */
  cost: Schema.NullOr(Schema.Struct({ usd: Schema.Finite, estimated: Schema.Boolean })),
});
export type SolvaServer = typeof SolvaServer.Type;

const SolvaHostReading = Schema.Struct({
  host: SolvaHost,
  /** The last successful read, which `servers` dates from; null when there was none. */
  readAt: Schema.NullOr(Instant),
  /** Why the last read failed; null when it did not. */
  failure: Schema.NullOr(SolvaHostFailure),
});
export type SolvaHostReading = typeof SolvaHostReading.Type;

/** What the host has billed since the period began. It stops every server at `limitUsd`. */
const SolvaSpending = Schema.Struct({
  spentUsd: Schema.Finite,
  limitUsd: Schema.NullOr(Schema.Finite),
  perDayUsd: Schema.Finite,
  periodStart: Instant,
  periodEnd: Instant,
});
export type SolvaSpending = typeof SolvaSpending.Type;

export const SolvaServersReport = Schema.Struct({
  hosts: Schema.Array(SolvaHostReading),
  /** In display order. */
  groups: Schema.Array(Schema.Struct({ name: Schema.String, collapsed: Schema.Boolean })),
  servers: Schema.Array(SolvaServer),
  /** What Azure holds beside its machines and their parts: registries, vaults, AI accounts. */
  others: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        name: Schema.String,
        /** Azure's word for it, in lower case, such as `microsoft.keyvault/vaults`. */
        type: Schema.String,
        place: Schema.String,
        region: Schema.String,
      }),
    ),
  ),
  /** Railway's; null until it was read. */
  spending: Schema.NullOr(SolvaSpending),
  /** Phone calls under way; null when this computer cannot count them. */
  activeCalls: Schema.NullOr(Schema.Int),
});
export type SolvaServersReport = typeof SolvaServersReport.Type;

export const SolvaServersReadInput = Schema.Struct({
  /** Read the hosts again instead of answering with a reading seconds old. */
  fresh: Schema.optionalKey(Schema.Boolean),
});
export type SolvaServersReadInput = typeof SolvaServersReadInput.Type;

const Series = Schema.Struct({
  startAt: Instant,
  stepSeconds: Schema.Int,
  values: Points,
});
export type SolvaSeries = typeof Series.Type;

export const SolvaServerDetailInput = Schema.Struct({ id: Schema.String });
export type SolvaServerDetailInput = typeof SolvaServerDetailInput.Type;

export const SolvaServerDetail = Schema.Struct({
  /** Cores, over the last 24 hours. */
  cpu: Schema.NullOr(Series),
  /** Gigabytes, over the last 24 hours. */
  memory: Schema.NullOr(Series),
  /** Gigabytes used on its disk, over the last 7 days. */
  storage: Schema.NullOr(Series),
  /** Web requests over the last 24 hours; null for a server that takes none. */
  http: Schema.NullOr(
    Schema.Struct({
      requests: Schema.Int,
      clientErrors: Schema.Int,
      serverErrors: Schema.Int,
      /** The slowest hour's 95th percentile. */
      p95Ms: Schema.NullOr(Schema.Finite),
    }),
  ),
  /** What it would cost left on for 30 days; null when that is not known. */
  monthUsd: Schema.NullOr(Schema.Finite),
});
export type SolvaServerDetail = typeof SolvaServerDetail.Type;

const DailyUsd = Schema.Array(Schema.Finite).check(
  Schema.isMinLength(SOLVA_SERVER_COST_DAYS),
  Schema.isMaxLength(SOLVA_SERVER_COST_DAYS),
);

export const SolvaServerCosts = Schema.Struct({
  hosts: Schema.Array(SolvaHostReading),
  days: Schema.Array(Day).check(
    Schema.isMinLength(SOLVA_SERVER_COST_DAYS),
    Schema.isMaxLength(SOLVA_SERVER_COST_DAYS),
  ),
  rows: Schema.Array(
    Schema.Struct({
      /** Null for a server that is gone, and for what belongs to none. */
      serverId: Schema.NullOr(Schema.String),
      host: SolvaHost,
      name: Schema.String,
      dailyUsd: DailyUsd,
      /** Its host has billed nothing yet: hours on at the public price. */
      estimated: Schema.Boolean,
    }),
  ),
  /** Prepaid credits that pay for Azure; null when they could not be read. */
  azureCreditsUsd: Schema.NullOr(Schema.Finite),
  /**
   * AI models on Azure, in no row; null when the bill could not be read. Solva usage gives Azure's
   * whole bill, servers included, so adding that to the rows would count the servers twice.
   */
  azureModelsDailyUsd: Schema.NullOr(DailyUsd),
});
export type SolvaServerCosts = typeof SolvaServerCosts.Type;

export const SolvaServerEvent = Schema.Struct({
  at: Instant,
  kind: Schema.Literals([
    "delivering",
    "delivered",
    "deliveryFailed",
    "crashed",
    "alert",
    "created",
    "deleted",
    "started",
    "stopped",
    "restarted",
  ]),
  host: SolvaHost,
  /** Null when the server is gone. */
  serverId: Schema.NullOr(Schema.String),
  server: Schema.String,
  commit: Schema.NullOr(Schema.String),
  /** An alert's text, in the words of whoever wrote it. */
  detail: Schema.NullOr(Schema.String),
  /** When an alert cleared; null while it still fires, and for every other kind. */
  endedAt: Schema.NullOr(Instant),
});
export type SolvaServerEvent = typeof SolvaServerEvent.Type;

export const SolvaServerActivity = Schema.Struct({
  hosts: Schema.Array(SolvaHostReading),
  /** The last 24 hours, newest first. */
  events: Schema.Array(SolvaServerEvent).check(Schema.isMaxLength(SOLVA_SERVER_EVENTS)),
});
export type SolvaServerActivity = typeof SolvaServerActivity.Type;

export class SolvaServersError extends Schema.TaggedError<SolvaServersError>()(
  "SolvaServersError",
  {
    /** Only a detail can fail: the other reads say what went wrong per host. */
    reason: Schema.Literals(["serverGone", "unreachable"]),
  },
) {
  override get message(): string {
    return `Could not read the server (${this.reason}).`;
  }
}
