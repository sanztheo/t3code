import {
  SOLVA_SERVER_COST_DAYS,
  SOLVA_SERVER_CPU_POINTS,
  type SolvaHost,
  SolvaHostFailure,
  type SolvaSeries,
  type SolvaServer,
  type SolvaServerCosts,
  type SolvaServerDetail,
  type SolvaServerEvent,
  type SolvaServersReport,
} from "@t3tools/contracts/solvaServers";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
const QUARTER = 15 * MINUTE;

/**
 * Has no cause on purpose: what `az`, `railway` and their APIs answer can hold a token, and
 * clients show only the reason.
 */
export class HostReadError extends Schema.TaggedError<HostReadError>()("HostReadError", {
  reason: SolvaHostFailure,
}) {
  override get message(): string {
    return `Could not read the host (${this.reason}).`;
  }
}
export const failed = (reason: SolvaHostFailure) => new HostReadError({ reason });

/** A server as its host tells it, before this computer's list names it. */
export type HostServer = Omit<SolvaServer, "group" | "role" | "takesCalls" | "calls">;

interface HostServers {
  readonly servers: ReadonlyArray<HostServer>;
  readonly spending: SolvaServersReport["spending"];
}

export type CostRow = SolvaServerCosts["rows"][number];

export interface HostReader {
  readonly host: SolvaHost;
  readonly servers: Kept<HostServers>;
  /** Null for an id that is not in the last servers read. */
  readonly detail: (id: string) => Effect.Effect<SolvaServerDetail | null>;
  readonly costs: (fresh: boolean) => Effect.Effect<Reading<ReadonlyArray<CostRow>>>;
  readonly activity: (fresh: boolean) => Effect.Effect<Reading<ReadonlyArray<SolvaServerEvent>>>;
}

/** The last successful read, and why a later one failed. */
export interface Reading<A> {
  readonly value: A | null;
  readonly readAt: number | null;
  readonly failure: SolvaHostFailure | null;
}

export const mapReading = <A, B>(reading: Reading<A>, map: (value: A) => B): Reading<B> => ({
  ...reading,
  value: reading.value === null ? null : map(reading.value),
});

interface Kept<A> {
  /**
   * Reads again when the last try is older than `maxAge`. Answers with the old value meanwhile
   * when it is younger than `staleAge`, and waits otherwise.
   */
  readonly read: (maxAge: number, staleAge?: number) => Effect.Effect<Reading<A>>;
  readonly last: () => Reading<A>;
}

/** Runs one read at a time, shared by everyone who asks, and outlives whoever asked first. */
export const keep = Effect.fnUntraced(function* <A>(
  read: Effect.Effect<A, HostReadError>,
  retryAfter = 20 * SECOND,
) {
  const scope = yield* Effect.scope;
  let reading: Reading<A> = { value: null, readAt: null, failure: null };
  let triedAt = Number.NEGATIVE_INFINITY;
  let running: Deferred.Deferred<void> | null = null;

  const start = Effect.suspend(() => {
    if (running !== null) return Effect.succeed(running);
    const done = Deferred.makeUnsafe<void>();
    running = done;
    return Effect.interruptible(read).pipe(
      Effect.timeoutOrElse({
        duration: "20 seconds",
        orElse: () => Effect.fail(failed("unreachable")),
      }),
      Effect.catchDefect(() =>
        Effect.logWarning("A read of Solva's servers broke").pipe(
          Effect.andThen(Effect.fail(failed("unreadable"))),
        ),
      ),
      Effect.result,
      Effect.flatMap((result) =>
        Effect.map(Clock.currentTimeMillis, (now) => {
          triedAt = now;
          reading =
            result._tag === "Success"
              ? { value: result.success, readAt: now, failure: null }
              : { ...reading, failure: result.failure.reason };
        }),
      ),
      Effect.ensuring(
        Effect.sync(() => {
          running = null;
          Deferred.doneUnsafe(done, Effect.void);
        }),
      ),
      Effect.forkIn(scope),
      Effect.as(done),
    );
  }).pipe(Effect.uninterruptible);

  const kept: Kept<A> = {
    read: Effect.fnUntraced(function* (maxAge, staleAge = 0) {
      const now = yield* Clock.currentTimeMillis;
      const wait = reading.failure === null ? maxAge : Math.min(maxAge, retryAfter);
      if (now - triedAt < wait) return reading;
      const done = yield* start;
      if (reading.readAt === null || now - reading.readAt >= staleAge) yield* Deferred.await(done);
      return reading;
    }),
    last: () => reading,
  };
  return kept;
});

/** A part the servers are still worth showing without. */
export const optional = <A, E, R>(part: Effect.Effect<A, E, R>) =>
  part.pipe(
    Effect.timeout("12 seconds"),
    Effect.orElseSucceed(() => null),
  );

interface Point {
  readonly at: number;
  readonly value: number | null | undefined;
}

export interface DaySeries {
  readonly start: number;
  readonly values: ReadonlyArray<number | null>;
}

export const round = (value: number) => Math.round(value * 10_000) / 10_000;

/** The half hour `SOLVA_SERVER_CPU_POINTS` ends with is under way. */
export const seriesStart = (now: number) =>
  (Math.floor(now / (2 * QUARTER)) - (SOLVA_SERVER_CPU_POINTS - 1)) * 2 * QUARTER;

/** Averages points by quarter hour, from `seriesStart` to the one under way. */
export const quarterHours = (points: Iterable<Point>, now: number): DaySeries => {
  const start = seriesStart(now);
  const slots = Array.from({ length: Math.floor((now - start) / QUARTER) + 1 }, () => ({
    sum: 0,
    count: 0,
  }));
  for (const { at, value } of points) {
    const slot = slots[Math.floor((at - start) / QUARTER)];
    if (slot === undefined || value === null || value === undefined) continue;
    slot.sum += value;
    slot.count += 1;
  }
  return { start, values: slots.map(({ sum, count }) => (count === 0 ? null : sum / count)) };
};

export const scaled = (series: DaySeries, scale: (value: number) => number): DaySeries => ({
  start: series.start,
  values: series.values.map((value) => (value === null ? null : scale(value))),
});

export const valueAt = (series: DaySeries, at: number) =>
  series.values[Math.floor((at - series.start) / QUARTER)] ?? null;

/** The quarter hours that hold a value, by their start: those the server was on. */
export const quartersOn = (series: DaySeries) =>
  series.values.flatMap((value, index) => (value === null ? [] : [series.start + index * QUARTER]));

/** When the last unbroken run of values began and ended; null for a series that holds none. */
export const lastRun = (series: DaySeries) => {
  const end = series.values.findLastIndex((value) => value !== null);
  if (end === -1) return null;
  const gap = series.values.slice(0, end).lastIndexOf(null);
  return {
    /** Null when it goes back further than the series. */
    startedAt: gap === -1 ? null : series.start + (gap + 1) * QUARTER,
    endedAt: series.start + (end + 1) * QUARTER,
  };
};

export const halfHours = (series: DaySeries, now: number) => {
  const start = seriesStart(now);
  return Array.from({ length: SOLVA_SERVER_CPU_POINTS }, (_, index) => {
    const at = start + index * 2 * QUARTER;
    const known = [valueAt(series, at), valueAt(series, at + QUARTER)].filter(
      (value) => value !== null,
    );
    return known.length === 0
      ? null
      : round(known.reduce((sum, value) => sum + value, 0) / known.length);
  });
};

export const toSeries = ({ start, values }: DaySeries, step = QUARTER): SolvaSeries => ({
  startAt: iso(start),
  stepSeconds: step / SECOND,
  values: values.map((value) => (value === null ? null : round(value))),
});

export const iso = (at: number) => DateTime.formatIso(DateTime.makeUnsafe(at));
/** Hosts write the same instant in several ways, and clients compare them as text. */
export const isoOf = (instant: string | null | undefined) => {
  const at = Date.parse(instant ?? "");
  return Number.isNaN(at) ? null : iso(at);
};

/** The UTC days of a cost report, oldest first. */
export const costDays = (now: number) =>
  Array.from({ length: SOLVA_SERVER_COST_DAYS }, (_, index) =>
    iso(now - (SOLVA_SERVER_COST_DAYS - 1 - index) * DAY).slice(0, 10),
  );

export interface CostLine {
  readonly day: string;
  readonly usd: number;
}

export const dailyUsd = (days: ReadonlyArray<string>, lines: ReadonlyArray<CostLine>) =>
  days.map((day) =>
    round(lines.reduce((sum, line) => (line.day === day ? sum + line.usd : sum), 0)),
  );
