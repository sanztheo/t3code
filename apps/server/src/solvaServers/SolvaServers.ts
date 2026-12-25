import {
  SOLVA_SERVER_EVENTS,
  type SolvaServerActivity,
  type SolvaServerCosts,
  type SolvaServerDetail,
  type SolvaServerDetailInput,
  SolvaServersError,
  type SolvaServersReadInput,
  type SolvaServersReport,
} from "@t3tools/contracts/solvaServers";
import * as Cache from "effect/Cache";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";

import * as ProcessRunner from "../processRunner.ts";
import * as Azure from "./azure.ts";
import * as Catalogue from "./catalogue.ts";
import {
  costDays,
  type HostReader,
  type HostServer,
  iso,
  keep,
  MINUTE,
  type Reading,
  SECOND,
} from "./host.ts";
import * as Railway from "./railway.ts";

/** Reads Solva's servers from Azure and Railway with the sign-ins of this computer. */
export class SolvaServers extends Context.Service<
  SolvaServers,
  {
    readonly read: (input: SolvaServersReadInput) => Effect.Effect<SolvaServersReport>;
    readonly detail: (
      input: SolvaServerDetailInput,
    ) => Effect.Effect<SolvaServerDetail, SolvaServersError>;
    readonly costs: (input: SolvaServersReadInput) => Effect.Effect<SolvaServerCosts>;
    readonly activity: (input: SolvaServersReadInput) => Effect.Effect<SolvaServerActivity>;
  }
>()("t3/solvaServers/SolvaServers") {}

const KEPT_FOR = 20 * SECOND;

const hostReading = <A>({ host }: HostReader, { readAt, failure }: Reading<A>) => ({
  host,
  readAt: readAt === null ? null : iso(readAt),
  failure,
});

const named = (server: HostServer, catalogue: Catalogue.Catalogue) => {
  const line = Catalogue.lineOf(catalogue, server);
  return {
    ...server,
    rank: line?.rank ?? Number.MAX_SAFE_INTEGER,
    group: line?.group.name ?? null,
    role: line?.role ?? null,
    takesCalls: line?.group.takesCalls ?? false,
    state:
      server.runs && server.state === "asleep" && line?.group.alwaysOn
        ? ("down" as const)
        : server.state,
  };
};

const make = Effect.gen(function* () {
  const processes = yield* ProcessRunner.ProcessRunner;
  const readCatalogue = yield* Catalogue.make;
  const azure = yield* Azure.make;
  const railway = yield* Railway.make;
  const hosts = [azure.reader, railway];

  let countCalls: ReadonlyArray<string> = [];
  const calls = yield* keep(
    Effect.gen(function* () {
      const [command = "", ...args] = countCalls;
      const { code, stdout } = yield* processes.run({ command, args, timeout: "15 seconds" });
      const count = stdout.trim();
      if (code !== 0 || !/^\d+$/.test(count)) return null;
      return Number(count);
    }).pipe(Effect.orElseSucceed(() => null)),
  );

  const read = Effect.fn("SolvaServers.read")(function* ({ fresh }: SolvaServersReadInput) {
    const catalogue = yield* readCatalogue();
    countCalls = catalogue.activeCalls?.command ?? [];
    if (countCalls.length > 0)
      yield* Effect.forkChild(calls.read(MINUTE), { startImmediately: true });
    const readings = yield* Effect.forEach(
      hosts,
      (host) =>
        host.servers.read(fresh ? 0 : KEPT_FOR).pipe(Effect.map((reading) => ({ host, reading }))),
      { concurrency: "unbounded" },
    );
    const counted = calls.last();
    const now = yield* Clock.currentTimeMillis;
    return {
      hosts: readings.map(({ host, reading }) => hostReading(host, reading)),
      groups: (catalogue.groups ?? []).map(({ name, collapsed = false }) => ({ name, collapsed })),
      servers: readings
        .flatMap(({ reading }) => reading.value?.servers ?? [])
        .map((server) => named(server, catalogue))
        .toSorted(
          (left, right) =>
            left.rank - right.rank ||
            left.place.localeCompare(right.place) ||
            left.name.localeCompare(right.name, undefined, { numeric: true }),
        ),
      spending: readings.flatMap(({ reading }) => reading.value?.spending ?? [])[0] ?? null,
      activeCalls:
        countCalls.length > 0 && counted.readAt !== null && now - counted.readAt < 2 * MINUTE
          ? counted.value
          : null,
    };
  });

  const details = yield* Cache.makeWith(
    Effect.fnUntraced(function* (id: string) {
      const host = hosts.find((candidate) => id.startsWith(`${candidate.host}/`));
      if (host === undefined) return yield* new SolvaServersError({ reason: "serverGone" });
      const { value } =
        host.servers.last().value === null
          ? yield* host.servers.read(KEPT_FOR)
          : host.servers.last();
      if (value === null) return yield* new SolvaServersError({ reason: "unreachable" });
      const detail = yield* host.detail(id);
      return detail ?? (yield* new SolvaServersError({ reason: "serverGone" }));
    }),
    { capacity: 200, timeToLive: (exit) => (Exit.isSuccess(exit) ? "60 seconds" : 0) },
  );

  const costs = Effect.fn("SolvaServers.costs")(function* ({
    fresh = false,
  }: SolvaServersReadInput) {
    const [readings, azureCreditsUsd] = yield* Effect.all(
      [
        Effect.forEach(
          hosts,
          (host) => host.costs(fresh).pipe(Effect.map((reading) => ({ host, reading }))),
          { concurrency: "unbounded" },
        ),
        azure.credits(fresh),
      ],
      { concurrency: "unbounded" },
    );
    return {
      hosts: readings.map(({ host, reading }) => hostReading(host, reading)),
      days: costDays(yield* Clock.currentTimeMillis),
      rows: readings.flatMap(({ reading }) => reading.value ?? []),
      azureCreditsUsd,
    };
  });

  const activity = Effect.fn("SolvaServers.activity")(function* ({
    fresh = false,
  }: SolvaServersReadInput) {
    const readings = yield* Effect.forEach(
      hosts,
      (host) => host.activity(fresh).pipe(Effect.map((reading) => ({ host, reading }))),
      { concurrency: "unbounded" },
    );
    const events = readings
      .flatMap(({ reading }) => reading.value ?? [])
      .toSorted((left, right) => right.at.localeCompare(left.at));
    // One push can deliver to many servers: the oldest of those give way first, so that a busy
    // day never hides an alert or a crash.
    const extra = Math.max(0, events.length - SOLVA_SERVER_EVENTS);
    const dropped = new Set(
      extra === 0 ? [] : events.filter(({ kind }) => kind === "delivered").slice(-extra),
    );
    return {
      hosts: readings.map(({ host, reading }) => hostReading(host, reading)),
      events: events.filter((event) => !dropped.has(event)).slice(0, SOLVA_SERVER_EVENTS),
    };
  });

  return SolvaServers.of({
    read,
    detail: Effect.fn("SolvaServers.detail")(({ id }) => Cache.get(details, id)),
    costs,
    activity,
  });
});

export const layer = Layer.effect(SolvaServers, make);
