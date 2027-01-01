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
import * as Schema from "effect/Schema";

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
/** Under a minute, so that the page's own refresh every minute always counts again. */
const COUNTED_FOR = 45 * SECOND;

const CallCount = Schema.fromJsonString(Schema.Int);
const DisksByServer = Schema.fromJsonString(
  Schema.Record(
    Schema.String,
    Schema.Array(
      Schema.Struct({ name: Schema.String, usedGb: Schema.Finite, totalGb: Schema.Finite }),
    ),
  ),
);
const CallsByServer = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Int));

const hostReading = <A>({ host }: HostReader, { readAt, failure }: Reading<A>) => ({
  host,
  readAt: readAt === null ? null : iso(readAt),
  failure,
});

const named = (
  server: HostServer,
  catalogue: Catalogue.Catalogue,
  callsByServer: typeof CallsByServer.Type | null,
  disksByServer: typeof DisksByServer.Type | null,
) => {
  const line = Catalogue.lineOf(catalogue, server);
  const calls = callsByServer?.[server.name];
  const disks = disksByServer?.[server.name];
  return {
    ...server,
    ...(disks === undefined ? {} : { disks }),
    ...(calls === undefined ? {} : { calls }),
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

  /** What a command of this computer's list prints, as long as it is recent. */
  const counter = Effect.fnUntraced(function* <A>(output: Schema.Codec<A, string>) {
    let line: ReadonlyArray<string> = [];
    const kept = yield* keep(
      Effect.gen(function* () {
        const [command = "", ...args] = line;
        const { code, stdout } = yield* processes.run({ command, args, timeout: "15 seconds" });
        return code === 0 ? yield* Schema.decodeEffect(output)(stdout) : null;
      }).pipe(Effect.orElseSucceed(() => null)),
    );
    return {
      start: (command: ReadonlyArray<string> = []) => {
        line = command;
        return line.length === 0
          ? Effect.void
          : Effect.forkChild(kept.read(COUNTED_FOR), { startImmediately: true });
      },
      /** Waits for the first figures, but never long enough to hold the servers back. */
      wait: Effect.suspend(() =>
        line.length === 0
          ? Effect.void
          : kept.read(COUNTED_FOR, 5 * MINUTE).pipe(Effect.timeoutOption("6 seconds")),
      ),
      recent: (now: number, maxAge = 2 * MINUTE) => {
        const { value, readAt } = kept.last();
        return line.length > 0 && readAt !== null && now - readAt < maxAge ? value : null;
      },
    };
  });
  const calls = yield* counter(CallCount);
  const callsByServer = yield* counter(CallsByServer);
  const disksByServer = yield* counter(DisksByServer);

  const read = Effect.fn("SolvaServers.read")(function* ({ fresh }: SolvaServersReadInput) {
    const catalogue = yield* readCatalogue();
    yield* calls.start(catalogue.activeCalls?.command);
    yield* callsByServer.start(catalogue.activeCalls?.byServer);
    yield* disksByServer.start(catalogue.disks?.command);
    const [readings, others] = yield* Effect.all(
      [
        Effect.forEach(
          hosts,
          (host) =>
            host.servers
              .read(fresh ? 0 : KEPT_FOR)
              .pipe(Effect.map((reading) => ({ host, reading }))),
          { concurrency: "unbounded" },
        ),
        azure.others(fresh ?? false),
        disksByServer.wait,
      ],
      { concurrency: "unbounded" },
    );
    const now = yield* Clock.currentTimeMillis;
    return {
      hosts: readings.map(({ host, reading }) => hostReading(host, reading)),
      groups: (catalogue.groups ?? []).map(({ name, collapsed = false }) => ({ name, collapsed })),
      servers: readings
        .flatMap(({ reading }) => reading.value?.servers ?? [])
        .map((server) =>
          named(
            server,
            catalogue,
            callsByServer.recent(now),
            disksByServer.recent(now, 5 * MINUTE),
          ),
        )
        .toSorted(
          (left, right) =>
            left.rank - right.rank ||
            left.place.localeCompare(right.place) ||
            left.name.localeCompare(right.name, undefined, { numeric: true }),
        ),
      ...(others === null ? {} : { others }),
      spending: readings.flatMap(({ reading }) => reading.value?.spending ?? [])[0] ?? null,
      activeCalls: calls.recent(now),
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
    const [readings, azureCreditsUsd, azureModelsDailyUsd] = yield* Effect.all(
      [
        Effect.forEach(
          hosts,
          (host) => host.costs(fresh).pipe(Effect.map((reading) => ({ host, reading }))),
          { concurrency: "unbounded" },
        ),
        azure.credits(fresh),
        azure.models(fresh),
      ],
      { concurrency: "unbounded" },
    );
    return {
      hosts: readings.map(({ host, reading }) => hostReading(host, reading)),
      days: costDays(yield* Clock.currentTimeMillis),
      rows: readings.flatMap(({ reading }) => reading.value ?? []),
      azureCreditsUsd,
      azureModelsDailyUsd,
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
