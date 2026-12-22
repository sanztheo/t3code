import {
  isOrchestrationV2WorkActive,
  OrchestrationV2TurnItemStatus,
} from "@t3tools/contracts/orchestrationV2";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import {
  commandIndicatesFailure,
  compactDynamicToolOutput,
  compactT3McpToolOutput,
  REMOVED_OUTPUT_NOTE,
  toolOutputImageBlocks,
} from "@t3tools/shared/toolOutput";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { OLD_OUTPUTS_EMPTIED_THROUGH } from "./orchestration-v2/ProjectionMaintenance.ts";
import { ORCHESTRATION_V2_PROJECTION_SCHEMA_VERSION } from "./orchestration-v2/ProjectionStore.ts";
import { forkParked } from "./serverActivation.ts";
import * as Settings from "./serverSettings.ts";

const DAY_MS = 86_400_000;
// Small pages bound the work between two rests, as in ProjectionMaintenance.
const PAGE_SIZE = 50;

const StoredWorkItem = Schema.Struct({
  startedAt: Schema.NullOr(Schema.String),
  completedAt: Schema.NullOr(Schema.String),
  toolName: Schema.optional(Schema.NullOr(Schema.String)),
  exitCode: Schema.optional(Schema.Number),
  outputIndicatesFailure: Schema.optional(Schema.Boolean),
  output: Schema.optional(Schema.Unknown),
});
const decodeStoredWorkItem = Schema.decodeUnknownOption(Schema.fromJsonString(StoredWorkItem));
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

interface WorkRow {
  readonly row_id: number;
  readonly type: string;
  readonly status: OrchestrationV2TurnItemStatus;
  readonly updated_at: string;
  /** Null for the item types whose content always stays. */
  readonly payload_json: string | null;
  readonly shown_in_chat: number;
}

/**
 * What replaces an old output, or undefined when it stays: the user's answers do, and so does an
 * output no longer than the note. A tool keeps its images and the ids its row is summarized from.
 */
function emptiedOutput(
  type: string,
  item: typeof StoredWorkItem.Type,
  days: number,
): { readonly output: string; readonly savedBytes: number } | undefined {
  const { output, toolName } = item;
  if (output === undefined || output === null) return undefined;
  if (toolName === "AskUserQuestion" || toolName === "ExitPlanMode") return undefined;
  if (Predicate.hasProperty(output, "answers")) return undefined;
  const age = days === 1 ? "1 day" : `${days} days`;
  let emptied: unknown;
  if (type === "command_execution") {
    emptied = `${REMOVED_OUTPUT_NOTE}: the command finished more than ${age} ago.`;
  } else {
    const note = `${REMOVED_OUTPUT_NOTE}: the call finished more than ${age} ago.`;
    const { isError, ...facts } =
      compactT3McpToolOutput(toolName, output) ?? compactDynamicToolOutput(output, toolName) ?? {};
    emptied = {
      content: [
        { type: "text", text: note },
        ...(Object.keys(facts).length === 0 ? [] : [{ type: "text", text: encodeJson(facts) }]),
        ...toolOutputImageBlocks(output),
      ],
      ...(isError === true ? { isError } : {}),
    };
  }
  const encoded = encodeJson(emptied);
  const savedBytes = Buffer.byteLength(encodeJson(output)) - Buffer.byteLength(encoded);
  return savedBytes > 0 ? { output: encoded, savedBytes } : undefined;
}

/**
 * Empties what commands and tools printed once they finished `commandOutputAfterDays` days ago.
 * Only the projection holds outputs that old: the event log is pruned after days and never
 * replayed, and search indexes messages alone.
 */
export const makeOldOutputCleanup = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const settingsService = yield* Settings.ServerSettingsService;
  let tally = { count: 0, bytes: 0 };

  // Rowids follow insertion order, so the walk needs no index and resumes where it stopped.
  const emptyPage = Effect.fnUntraced(function* (days: number) {
    const now = yield* DateTime.now;
    const cutoff = DateTime.toEpochMillis(now) - days * DAY_MS;
    const marks = yield* sql<{ readonly last_sequence: number }>`
      SELECT last_sequence FROM orchestration_v2_projection_metadata
      WHERE projection_name = ${OLD_OUTPUTS_EMPTIED_THROUGH}
    `;
    const start = marks[0]?.last_sequence ?? 0;
    const rows = yield* sql<WorkRow>`
      SELECT rowid AS row_id, type, status, updated_at,
        CASE WHEN type IN ('command_execution', 'dynamic_tool') THEN payload_json END
          AS payload_json,
        CASE WHEN type = 'dynamic_tool' THEN inline_work_output ELSE 0 END AS shown_in_chat
      FROM orchestration_v2_projection_turn_items
      WHERE rowid > ${start}
      ORDER BY rowid
      LIMIT ${PAGE_SIZE}
    `.pipe(NodeSqliteClient.readOnly);
    let through = start;
    let caughtUp = rows.length < PAGE_SIZE;
    for (const row of rows) {
      const item = Option.getOrUndefined(decodeStoredWorkItem(row.payload_json));
      if (item !== undefined) {
        const old =
          !isOrchestrationV2WorkActive(row.status) &&
          Date.parse(item.completedAt ?? row.updated_at) < cutoff;
        // Later rows are younger still, except behind work that ran for over a day: waiting on
        // that would hold back every row after it, so it keeps its output instead.
        if (!old && !(Date.parse(item.startedAt ?? row.updated_at) < cutoff - DAY_MS)) {
          caughtUp = true;
          break;
        }
        // An output the chat shows as content (a sent message, a rendered page) is not a log.
        const emptied =
          old && row.shown_in_chat === 0 ? emptiedOutput(row.type, item, days) : undefined;
        if (emptied !== undefined) {
          // A command without an exit code failed only by what it printed.
          const failed =
            row.type === "command_execution" &&
            typeof item.output === "string" &&
            commandIndicatesFailure({ ...item, output: item.output });
          // Each row commits on its own, and a row updated since it was read is left alone.
          const written = yield* sql`
            UPDATE orchestration_v2_projection_turn_items
            SET payload_json = json_set(
              payload_json, '$.output', json(${emptied.output})
              ${failed ? sql`, '$.outputIndicatesFailure', json('true')` : sql``}
            )
            WHERE rowid = ${row.row_id}
              AND status = ${row.status}
              AND updated_at = ${row.updated_at}
              AND json_valid(payload_json)
            RETURNING 1 AS emptied
          `;
          if (written.length > 0) {
            tally = { count: tally.count + 1, bytes: tally.bytes + emptied.savedBytes };
          }
        }
      }
      through = row.row_id;
    }
    if (through > start) {
      yield* sql`
        INSERT INTO orchestration_v2_projection_metadata (
          projection_name, schema_version, last_sequence, updated_at
        )
        VALUES (
          ${OLD_OUTPUTS_EMPTIED_THROUGH}, ${ORCHESTRATION_V2_PROJECTION_SCHEMA_VERSION},
          ${through}, ${DateTime.formatIso(now)}
        )
        ON CONFLICT(projection_name) DO UPDATE SET
          last_sequence = excluded.last_sequence,
          updated_at = excluded.updated_at
      `;
    }
    return caughtUp;
  });

  /** Runs until every old output is emptied, re-reading the setting before each page. */
  const run = Effect.fn("OldOutputCleanup.run")(function* (rest: Effect.Effect<void>) {
    while (true) {
      const days = (yield* settingsService.getSettings).storageCleanup.commandOutputAfterDays;
      if (days === null || (yield* emptyPage(days))) return;
      yield* rest;
    }
  });

  const start = Effect.gen(function* () {
    let sliceStarted = yield* Clock.monotonicTimeNanos;
    // At most 10% duty, so streaming agents keep the writer and the disk.
    const rest = Effect.gen(function* () {
      const elapsedMs = Number((yield* Clock.monotonicTimeNanos) - sliceStarted) / 1_000_000;
      yield* Effect.sleep(Math.max(50, elapsedMs * 9));
      sliceStarted = yield* Clock.monotonicTimeNanos;
    });
    yield* forkParked(
      Effect.sleep("2 minutes").pipe(
        Effect.andThen(
          Clock.monotonicTimeNanos.pipe(
            Effect.flatMap((now) => {
              sliceStarted = now;
              return run(rest);
            }),
            // Tracing each page would flood the server trace.
            Effect.withTracerEnabled(false),
            Effect.catchCause((cause) =>
              Effect.logWarning("Emptying old command output failed", { cause }),
            ),
            Effect.repeat(Schedule.spaced("1 hour")),
          ),
        ),
        Effect.asVoid,
      ),
    );
  });

  return {
    run,
    start,
    /** What was emptied since the last call. */
    takeTally: () => {
      const taken = tally;
      tally = { count: 0, bytes: 0 };
      return taken;
    },
  };
});
