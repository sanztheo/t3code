import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";

const Catalogue = Schema.Struct({
  groups: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        name: Schema.String,
        /** A server of this group that is off is down, not asleep. */
        alwaysOn: Schema.optionalKey(Schema.Boolean),
        takesCalls: Schema.optionalKey(Schema.Boolean),
        collapsed: Schema.optionalKey(Schema.Boolean),
        servers: Schema.optionalKey(
          Schema.Array(
            Schema.Struct({ match: Schema.String, role: Schema.optionalKey(Schema.String) }),
          ),
        ),
      }),
    ),
  ),
  activeCalls: Schema.optionalKey(
    Schema.Struct({
      /** Prints how many phone calls are under way. */
      command: Schema.NonEmptyArray(Schema.String),
      /** Prints the same per server, as a JSON object of server names and counts. */
      byServer: Schema.optionalKey(Schema.NonEmptyArray(Schema.String)),
    }),
  ),
  disks: Schema.optionalKey(
    Schema.Struct({
      /** Prints how full the disks are, as a JSON object of server names and lists of disks. */
      command: Schema.NonEmptyArray(Schema.String),
    }),
  ),
});
export type Catalogue = typeof Catalogue.Type;

const decodeCatalogue = Schema.decodeUnknownEffect(Schema.fromJsonString(Catalogue));
const NOTHING_NAMED: Catalogue = {};

/** Reads `solva-servers.json`, the optional list that groups and names this computer's servers. */
export const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { baseDir } = yield* ServerConfig.ServerConfig;
  const file = path.join(baseDir, "solva-servers.json");
  let known = { changedAt: Number.NaN, catalogue: NOTHING_NAMED };

  return Effect.fn("SolvaServers.catalogue")(function* () {
    const stat = yield* fileSystem.stat(file).pipe(Effect.option);
    if (Option.isNone(stat)) return NOTHING_NAMED;
    const changedAt = Option.match(stat.value.mtime, {
      onNone: () => Number.NaN,
      onSome: (date) => date.getTime(),
    });
    if (changedAt === known.changedAt) return known.catalogue;
    const catalogue = yield* fileSystem.readFileString(file).pipe(
      Effect.flatMap(decodeCatalogue),
      Effect.catch(() =>
        Effect.logWarning("solva-servers.json cannot be read: servers stay without a group").pipe(
          Effect.as(NOTHING_NAMED),
        ),
      ),
    );
    known = { changedAt, catalogue };
    return catalogue;
  });
});

const matches = (pattern: string, text: string) =>
  new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*")}$`, "iu").test(
    text,
  );

/** The first line of the list that names the server. `rank` is its place in display order. */
export const lineOf = (
  { groups = [] }: Catalogue,
  server: { readonly name: string; readonly place: string },
) => {
  let rank = 0;
  for (const group of groups) {
    for (const { match, role = null } of group.servers ?? []) {
      if (matches(match, server.name) || matches(match, `${server.place}/${server.name}`)) {
        return { group, role, rank };
      }
      rank += 1;
    }
  }
  return null;
};
